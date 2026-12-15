/**
 * Helpers for values that may be a promise ([ADR-0004](https://github.com/losol/callis/blob/main/docs/adr/0004-sync-core-async-path.md)).
 *
 * One closure tree serves `evaluate()` and `evaluateAsync()`. Every closure returns a value or a
 * promise of one, and stays synchronous until a promise actually appears, so sync evaluation pays
 * one cheap check per node. Promises are detected structurally with {@link isThenable}, never with
 * `instanceof Promise`, which misses promises from another realm and custom thenables. Host
 * results are adopted as native promises at the boundary ({@link adoptResult}), so the rest of the
 * engine only ever sees native promises.
 *
 * Evaluation recurses once per level of the tree, so the compiler postpones the levels of a very
 * deep tree with {@link defer} before they exhaust the JavaScript stack. The caller then gets a
 * thenable, as if it had to wait for a host, and returns; the postponed work runs later, from the
 * bottom of the stack. In async mode that thenable is a promise, run by the event loop. A sync
 * evaluation cannot wait for that, so there it is a {@link Deferred}, which {@link settle} runs.
 * The helpers treat the two alike, and an expression of fewer levels never meets either.
 *
 * These helpers live in `runtime` rather than `compiler` because library functions (`where()`,
 * `select()`, host-backed functions) use them too, and `functions` imports `runtime` and `values`
 * but never `compiler`.
 */
import { FhirPathEvaluationError } from '../errors/fhirpath-error.ts';
import { type CancellationSignal, throwIfAborted } from './cancellation.ts';

/** A value, or a native promise of it, which in sync mode can be a {@link Deferred}. */
export type MaybePromise<T> = T | Promise<T>;

/**
 * Whether a value is a thenable: an object or function with a callable `then` property. Works for
 * native promises, promises from another realm (an iframe, `node:vm`) and custom thenables.
 *
 * @see https://promisesaplus.com/#terminology
 */
export function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T>;
export function isThenable(value: unknown): value is PromiseLike<unknown>;
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
    typeof (value as { readonly then?: unknown }).then === 'function'
  );
}

/**
 * Applies `next` to a value, or to the result of a promise. Synchronous when `value` is not a
 * thenable, so sync evaluation never creates a promise.
 *
 * It is not called `then`: a module that exports `then` is itself a thenable, and `import()` of it
 * would call that function instead of returning the module.
 *
 * @example
 * ```ts
 * andThen(target(ctx, focus, frame), (input) => navigate(input, name));
 * ```
 */
export function andThen<T, R>(
  value: T | PromiseLike<T>,
  next: (value: T) => MaybePromise<R>,
): MaybePromise<R> {
  return isThenable(value) ? adopt(value).then(next) : next(value);
}

/** A thenable to chain on: postponed work as it is, and anything else as a native promise. */
export function adopt<T>(value: PromiseLike<T>): Promise<T> {
  return isDeferred(value) ? value : Promise.resolve(value);
}

/** Whether a thenable is the engine's own postponed work, which passes for a promise here. */
function isDeferred<T>(value: T | PromiseLike<T>): value is Promise<T> {
  return value instanceof Deferred;
}

/**
 * Work of a sync evaluation, postponed until {@link settle} runs it: `next` on the result of
 * `source`, or `onError` on its error. It has the one method of a promise that the engine uses,
 * and like a promise it calls nothing before its caller has returned. Unlike a promise it does
 * nothing by itself, so it never leaves the engine.
 */
class Deferred {
  readonly source: Deferred | undefined;
  readonly next: ((value: unknown) => unknown) | undefined;
  readonly onError: ((error: unknown) => unknown) | undefined;

  constructor(
    source: Deferred | undefined,
    next: ((value: unknown) => unknown) | undefined,
    onError?: (error: unknown) => unknown,
  ) {
    this.source = source;
    this.next = next;
    this.onError = onError;
  }

  // biome-ignore lint/suspicious/noThenProperty: a thenable, so that the helpers treat it as one.
  then(next?: (value: unknown) => unknown, onError?: (error: unknown) => unknown): Deferred {
    return new Deferred(this, next, onError);
  }
}

/**
 * Postpones work until the stack is empty again: in async mode as a promise, and in sync mode for
 * the {@link settle} that the evaluation ends with.
 */
export function defer<T>(work: () => MaybePromise<T>, isAsync: boolean): MaybePromise<T> {
  return isAsync
    ? Promise.resolve().then(work)
    : (new Deferred(undefined, work) as unknown as Promise<T>);
}

/**
 * Does the postponed work of a sync evaluation and returns its result, or throws its error; a
 * value or a promise is returned as it is. The work that waits for a result is kept in an array,
 * so however deep it goes, it takes no more of the JavaScript stack than one step does.
 */
export function settle<T>(value: MaybePromise<T>): MaybePromise<T> {
  const waiting: Deferred[] = [];
  let current: unknown = value;
  let failed = false;
  for (;;) {
    while (current instanceof Deferred) {
      waiting.push(current);
      current = current.source;
    }
    const step = waiting.pop();
    if (step === undefined) {
      break;
    }
    // `current` is the result of the step's source, or its error when `failed`.
    const handle = failed ? step.onError : step.next;
    if (handle !== undefined) {
      try {
        current = handle(current);
        failed = false;
      } catch (error) {
        current = error;
        failed = true;
      }
    }
  }
  if (failed) {
    throw current;
  }
  return current as T;
}

/**
 * Runs steps that `yield` each value they need and continue with it once it has arrived: what
 * `await` is in an async function, but synchronous until a thenable appears, and in sync mode
 * also for postponed work. For loops whose next round depends on the result of the one before.
 */
export function runSteps<T, R>(
  steps: Generator<MaybePromise<T>, R, T>,
  from: IteratorResult<MaybePromise<T>, R> = steps.next(),
): MaybePromise<R> {
  let step = from;
  while (step.done !== true) {
    const value = step.value;
    if (isDeferred(value)) {
      return value.then((result) => runSteps(steps, steps.next(result)));
    }
    if (isThenable(value)) {
      return finishSteps(steps, value);
    }
    step = steps.next(value);
  }
  return step.value;
}

async function finishSteps<T, R>(
  steps: Generator<MaybePromise<T>, R, T>,
  pending: PromiseLike<T>,
): Promise<R> {
  let step = steps.next(await pending);
  while (step.done !== true) {
    step = steps.next(await step.value);
  }
  return step.value;
}

/**
 * Called with each result of a map as it arrives, before the map starts another call. An error it
 * throws fails the map like an error of the call itself, so no further call starts: the results of
 * `select()` can so be counted against `limits.maxCollectionSize` while they are made, instead of
 * after every item is projected.
 */
export type AcceptResult<R> = (result: R) => void;

/**
 * Calls `fn` for each item in order and collects the results. It stays synchronous until a call
 * returns a promise; from then on it waits for each result before starting the next call, so the
 * calls never overlap and run in input order. `accept` sees each result before the next call.
 *
 * Lambda functions (`where()`, `select()`, …) use this to evaluate their criteria per item, and the
 * compiler uses it for function arguments.
 */
export function mapSequential<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => MaybePromise<R>,
  accept?: AcceptResult<R>,
): MaybePromise<R[]> {
  const results: R[] = [];
  let index = 0;
  for (const item of items) {
    const result = fn(item, index);
    if (isThenable(result)) {
      return runSteps(
        finishSequential(result, results, items.slice(index + 1), index + 1, fn, accept),
      );
    }
    accept?.(result);
    results.push(result);
    index++;
  }
  return results;
}

/**
 * Calls `fn` for each item and collects the results in input order, running the calls that return
 * a promise at the same time, at most `concurrency` of them at once. It stays synchronous until a
 * call returns a promise, as {@link mapSequential} does. From then on, a new call starts whenever
 * fewer than `concurrency` results are pending, in input order; a call that returns a value counts
 * as finished at once. `accept` sees each result as it arrives, in the order they finish. The
 * first error, thrown or rejected by a call or thrown by `accept`, fails the result as soon as it
 * is seen, without starting more calls; the calls already running are left to finish on their
 * own, and their outcomes are observed and ignored, so a later rejection is never unhandled.
 *
 * Host-backed functions use this for the items of one collection, such as the references of
 * `entry.resource.subject.resolve()`, whose hook calls are independent of each other
 * ([T0021: sync and async](https://github.com/losol/callis/blob/main/docs/tasks/T0021-hooks-async.md#sync-and-async)).
 *
 * @param concurrency - The most calls that may be pending at once; at least 1, or
 *   `Number.POSITIVE_INFINITY` for no limit.
 */
export function mapConcurrent<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => MaybePromise<R>,
  concurrency: number,
  accept?: AcceptResult<R>,
): MaybePromise<R[]> {
  const results: R[] = [];
  let index = 0;
  for (const item of items) {
    const result = fn(item, index);
    if (isThenable(result)) {
      return finishConcurrent(items, fn, results, index, result, concurrency, accept);
    }
    accept?.(result);
    results.push(result);
    index++;
  }
  return results;
}

async function finishConcurrent<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => MaybePromise<R>,
  results: R[],
  start: number,
  first: PromiseLike<R>,
  concurrency: number,
  accept: AcceptResult<R> | undefined,
): Promise<R[]> {
  const pending = new Set<Promise<void>>();
  let failure: { readonly error: unknown } | undefined;
  const settle = (index: number, value: R): void => {
    try {
      accept?.(value);
      results[index] = value;
    } catch (error) {
      failure ??= { error };
    }
  };
  const track = (index: number, result: PromiseLike<R>): void => {
    const settled: Promise<void> = Promise.resolve(result).then(
      (value) => {
        settle(index, value);
        pending.delete(settled);
      },
      (error: unknown) => {
        failure ??= { error };
        pending.delete(settled);
      },
    );
    pending.add(settled);
  };
  track(start, first);
  let index = start + 1;
  for (const item of items.slice(index)) {
    if (pending.size >= concurrency) {
      await Promise.race(pending);
    }
    if (failure !== undefined) {
      break;
    }
    const result = fn(item, index);
    if (isThenable(result)) {
      track(index, result);
    } else {
      settle(index, result);
      if (failure !== undefined) {
        break;
      }
    }
    index++;
  }
  while (failure === undefined && pending.size > 0) {
    await Promise.race(pending);
  }
  if (failure !== undefined) {
    throw failure.error;
  }
  return results;
}

function* finishSequential<T, R>(
  pending: MaybePromise<R>,
  results: R[],
  rest: readonly T[],
  start: number,
  fn: (item: T, index: number) => MaybePromise<R>,
  accept: AcceptResult<R> | undefined,
): Generator<MaybePromise<R>, R[], R> {
  const first = yield pending;
  accept?.(first);
  results.push(first);
  let index = start;
  for (const item of rest) {
    const result = yield fn(item, index);
    accept?.(result);
    results.push(result);
    index++;
  }
  return results;
}

/**
 * The sync guard at a host boundary: the result of a host hook or of a function added with
 * `registry.extend()` ([T0021: sync and async](https://github.com/losol/callis/blob/main/docs/tasks/T0021-hooks-async.md#sync-and-async)).
 *
 * - A value that is not a thenable is returned as it is, and so is the engine's own postponed
 *   work ({@link defer}), which the function waits for when it evaluates an argument.
 * - In async mode a thenable is adopted with `Promise.resolve()`, so a cross-realm promise or a
 *   custom thenable becomes a native promise. With a `signal`, the signal is read again once the
 *   result has arrived, because that wait is where an abort can first be observed, and an aborted
 *   signal rejects the result with `eval/aborted`.
 * - In sync mode a thenable raises `eval/async-in-sync`. The thenable is still observed, so a
 *   rejection it settles with later is not reported as unhandled; the evaluation has already
 *   failed.
 *
 * @param isAsync - Whether this is an `evaluateAsync()` evaluation.
 * @param signal - The evaluation's cancellation signal, if the host gave one.
 * @throws {@link FhirPathEvaluationError} `eval/async-in-sync` for a thenable in sync mode.
 */
export function adoptResult<T>(
  value: T | PromiseLike<T>,
  isAsync: boolean,
  signal?: CancellationSignal,
): MaybePromise<T> {
  if (!isThenable(value) || isDeferred(value)) {
    return value;
  }
  if (!isAsync) {
    return requireSync(value);
  }
  const adopted = Promise.resolve(value);
  return signal === undefined ? adopted : adopted.then((result) => checkedResult(result, signal));
}

function checkedResult<T>(result: T, signal: CancellationSignal): T {
  throwIfAborted(signal);
  return result;
}

/**
 * The sync guard on its own: the value itself, or `eval/async-in-sync` for a thenable. The
 * thenable is observed, so a rejection it settles with later is not reported as unhandled.
 *
 * @throws {@link FhirPathEvaluationError} `eval/async-in-sync` for a thenable.
 */
export function requireSync<T>(value: T | PromiseLike<T>): T {
  if (!isThenable(value)) {
    return value;
  }
  Promise.resolve(value).then(undefined, ignore);
  throw new FhirPathEvaluationError(
    'eval/async-in-sync',
    'Expected a synchronous result, but found a promise; use evaluateAsync() for asynchronous hooks and functions',
  );
}

function ignore(): void {}
