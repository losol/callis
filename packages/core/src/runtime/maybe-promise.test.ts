import { describe, expect, it } from 'vitest';
import { FhirPathEvaluationError } from '../errors/fhirpath-error.ts';
import {
  adopt,
  adoptResult,
  andThen,
  defer,
  isThenable,
  type MaybePromise,
  mapConcurrent,
  mapSequential,
  requireSync,
  runSteps,
  settle as settlePostponed,
} from './maybe-promise.ts';

// https://github.com/losol/callis/blob/main/docs/adr/0004-sync-core-async-path.md
function thenable<T>(value: T): PromiseLike<T> {
  return {
    // biome-ignore lint/suspicious/noThenProperty: the test needs a custom thenable.
    then: (onFulfilled, onRejected) => Promise.resolve(value).then(onFulfilled, onRejected),
  };
}

describe('isThenable', () => {
  // biome-ignore lint/suspicious/noThenProperty: the test needs a function that is a thenable.
  const callable = Object.assign(() => undefined, { then: () => undefined });

  it.each<[string, unknown]>([
    ['a native promise', Promise.resolve(1)],
    ['a custom thenable', thenable(1)],
    ['a function with a then method', callable],
  ])('is true for %s', (_label, value) => {
    expect(isThenable(value)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['an array', [1]],
    ['an object without then', { value: 1 }],
    // biome-ignore lint/suspicious/noThenProperty: the test needs a then that is not callable.
    ['an object whose then is not callable', { then: 1 }],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'then'],
  ])('is false for %s', (_label, value) => {
    expect(isThenable(value)).toBe(false);
  });
});

describe('andThen', () => {
  it('calls the continuation synchronously for a value', () => {
    let called = false;
    const result = andThen(1, (value) => {
      called = true;
      return value + 1;
    });
    expect(called).toBe(true);
    expect(result).toBe(2);
  });

  it('waits for a promise or a thenable', async () => {
    await expect(andThen(Promise.resolve(1), (value) => value + 1)).resolves.toBe(2);
    await expect(andThen(thenable(1), (value) => value + 1)).resolves.toBe(2);
  });
});

describe('mapSequential', () => {
  it('stays synchronous while every call is', () => {
    expect(mapSequential([1, 2, 3], (item, index) => item * 10 + index)).toEqual([10, 21, 32]);
  });

  it('switches to async when a call returns a promise, and keeps the order', async () => {
    const result = mapSequential([1, 2, 3], (item) =>
      item === 2 ? Promise.resolve(item * 10) : item * 10,
    );
    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toEqual([10, 20, 30]);
  });

  it('starts each call after the previous one is done', async () => {
    const log: string[] = [];
    await mapSequential([1, 2], async (item) => {
      log.push(`start ${item}`);
      await Promise.resolve();
      log.push(`end ${item}`);
      return item;
    });
    expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('gives an empty array for no items', () => {
    expect(mapSequential([], () => 1)).toEqual([]);
  });

  // The results of select() are counted against limits.maxCollectionSize as they arrive.
  it('shows each result to accept before the next call, and stops when it throws', async () => {
    for (const isAsync of [false, true]) {
      const calls: number[] = [];
      const seen: number[] = [];
      const run = () =>
        mapSequential(
          [1, 2, 3, 4],
          (item) => {
            calls.push(item);
            return isAsync ? Promise.resolve(item) : item;
          },
          (result) => {
            seen.push(result);
            if (result === 2) throw new Error('enough');
          },
        );
      if (isAsync) {
        await expect(run()).rejects.toThrow('enough');
      } else {
        expect(run).toThrow('enough');
      }
      expect(calls).toEqual([1, 2]);
      expect(seen).toEqual([1, 2]);
    }
  });
});

/** Lets the pending continuations of a concurrent map run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn++) {
    await Promise.resolve();
  }
}

describe('mapConcurrent', () => {
  it('stays synchronous while every call is', () => {
    expect(mapConcurrent([1, 2, 3], (item, index) => item * 10 + index, 2)).toEqual([10, 21, 32]);
  });

  it('switches to async when a call returns a promise, and keeps the order', async () => {
    const result = mapConcurrent(
      [1, 2, 3],
      (item) => (item === 2 ? Promise.resolve(item * 10) : item * 10),
      2,
    );
    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toEqual([10, 20, 30]);
  });

  it('starts at most concurrency calls at once, and the next when one finishes', async () => {
    const release: (() => void)[] = [];
    const started: number[] = [];
    const pending = mapConcurrent(
      [1, 2, 3, 4, 5],
      (item) => {
        started.push(item);
        return new Promise<number>((resolve) => release.push(() => resolve(item)));
      },
      2,
    );
    expect(started).toEqual([1, 2]);
    release[0]?.();
    await settle();
    expect(started).toEqual([1, 2, 3]);
    release[2]?.();
    await settle();
    expect(started).toEqual([1, 2, 3, 4]);
    release[1]?.();
    release[3]?.();
    await settle();
    expect(started).toEqual([1, 2, 3, 4, 5]);
    release[4]?.();
    await expect(pending).resolves.toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps the input order when later calls finish first', async () => {
    const release: (() => void)[] = [];
    const pending = mapConcurrent(
      ['a', 'b', 'c'],
      (item) => new Promise<string>((resolve) => release.push(() => resolve(item))),
      Number.POSITIVE_INFINITY,
    );
    expect(release).toHaveLength(3);
    release[2]?.();
    release[0]?.();
    release[1]?.();
    await expect(pending).resolves.toEqual(['a', 'b', 'c']);
  });

  it('fails with the first error without starting more calls, and ignores the rest', async () => {
    const release: (() => void)[] = [];
    const started: number[] = [];
    const pending = mapConcurrent(
      [1, 2, 3, 4],
      (item) => {
        started.push(item);
        return new Promise<number>((resolve, reject) =>
          release.push(item === 2 ? () => reject(new Error('two')) : () => resolve(item)),
        );
      },
      2,
    );
    release[1]?.();
    await expect(pending).rejects.toThrow('two');
    expect(started).toEqual([1, 2]);
    // The first call finishes later; its result is ignored and nothing is unhandled.
    release[0]?.();
    await settle();
  });

  it('fails with an error a later call throws synchronously', async () => {
    const pending = mapConcurrent(
      [1, 2],
      (item) => {
        if (item === 2) {
          throw new Error('sync');
        }
        return Promise.resolve(item);
      },
      2,
    );
    await expect(pending).rejects.toThrow('sync');
  });

  it('gives an empty array for no items', () => {
    expect(mapConcurrent([], () => 1, 1)).toEqual([]);
  });

  // The results of resolve() are counted against limits.maxCollectionSize as they arrive.
  it('stops before the next call when accept throws for a synchronous result', async () => {
    const calls: number[] = [];
    const refuse = (result: number): void => {
      if (result === 2) throw new Error('enough');
    };
    const call = (item: number): number => {
      calls.push(item);
      return item;
    };
    expect(() => mapConcurrent([1, 2, 3], call, 2, refuse)).toThrow('enough');
    expect(calls).toEqual([1, 2]);
    calls.length = 0;
    // A synchronous result after the map has turned asynchronous.
    const pending = mapConcurrent(
      [1, 2, 3],
      (item) => (item === 1 ? Promise.resolve(call(item)) : call(item)),
      2,
      refuse,
    );
    await expect(pending).rejects.toThrow('enough');
    expect(calls).toEqual([1, 2]);
  });

  it('starts no more calls once accept throws, and observes the calls already running', async () => {
    const release: ((fail: boolean) => void)[] = [];
    const started: number[] = [];
    const seen: number[] = [];
    const pending = mapConcurrent(
      [1, 2, 3, 4, 5],
      (item) => {
        started.push(item);
        return new Promise<number>((resolve, reject) =>
          release.push((fail) => (fail ? reject(new Error('late')) : resolve(item))),
        );
      },
      2,
      (result) => {
        seen.push(result);
        throw new Error('enough');
      },
    );
    expect(started).toEqual([1, 2]);
    release[0]?.(false);
    await expect(pending).rejects.toThrow('enough');
    expect(started).toEqual([1, 2]);
    expect(seen).toEqual([1]);
    // The call still running fails later; that rejection is observed, so it is not unhandled.
    release[1]?.(true);
    await settle();
    expect(seen).toEqual([1]);
  });
});

describe('the sync guard', () => {
  it('passes values through', () => {
    expect(requireSync(1)).toBe(1);
    expect(adoptResult(1, false)).toBe(1);
    expect(adoptResult(1, true)).toBe(1);
  });

  it('raises eval/async-in-sync for a thenable in sync mode', () => {
    for (const value of [Promise.resolve(1), thenable(1)]) {
      expect(() => requireSync(value)).toThrow(FhirPathEvaluationError);
      expect(() => adoptResult(value, false)).toThrow(
        expect.objectContaining({ code: 'eval/async-in-sync' }),
      );
    }
  });

  it('adopts a custom thenable as a native promise in async mode', async () => {
    const adopted = adoptResult(thenable(1), true);
    expect(adopted).toBeInstanceOf(Promise);
    await expect(adopted).resolves.toBe(1);
  });

  // docs/tasks/T0021-hooks-async.md#sync-and-async: the signal is read once the result arrived.
  it('rejects with eval/aborted when the signal was aborted while the result was awaited', async () => {
    const signal = { aborted: false, reason: 'stop' };
    const adopted = adoptResult(Promise.resolve(1), true, signal);
    signal.aborted = true;
    await expect(adopted).rejects.toMatchObject({ code: 'eval/aborted', cause: 'stop' });
  });

  it('passes a result through a signal that is not aborted, and never awaits a value', async () => {
    await expect(adoptResult(thenable(1), true, { aborted: false })).resolves.toBe(1);
    expect(adoptResult(1, true, { aborted: true })).toBe(1);
    expect(adoptResult(1, false, { aborted: true })).toBe(1);
  });

  it('observes a rejected promise it refuses, so the rejection is not unhandled', async () => {
    expect(() => requireSync(Promise.reject(new Error('late')))).toThrow(FhirPathEvaluationError);
    // Vitest fails the run on an unhandled rejection; give it a chance to surface.
    await Promise.resolve();
    await Promise.resolve();
  });
});

// Deep expressions postpone their levels instead of exhausting the call stack (#244).
describe('postponed work', () => {
  it('runs nothing before it is settled, and then gives the result', () => {
    let runs = 0;
    const postponed = andThen(
      defer(() => {
        runs++;
        return 1;
      }, false),
      (value) => value + 1,
    );
    expect(isThenable(postponed)).toBe(true);
    expect(runs).toBe(0);
    expect(settlePostponed(postponed)).toBe(2);
    expect(runs).toBe(1);
  });

  it('is a native promise in async mode', async () => {
    const postponed = defer(() => 1, true);
    expect(postponed).toBeInstanceOf(Promise);
    await expect(andThen(postponed, (value) => value + 1)).resolves.toBe(2);
  });

  it('settles a value or a promise as it is', () => {
    const promise = Promise.resolve(1);
    expect(settlePostponed(1)).toBe(1);
    expect(settlePostponed(promise)).toBe(promise);
  });

  it('throws the error of the work, and skips the steps that wait for its result', () => {
    const error = new Error('failed');
    let skipped = true;
    const postponed = andThen(
      defer(() => {
        throw error;
      }, false),
      () => {
        skipped = false;
        return 1;
      },
    );
    expect(() => settlePostponed(postponed)).toThrow(error);
    expect(skipped).toBe(true);
  });

  it('passes an error to the next handler, which can recover or fail again', () => {
    const failing = (): PromiseLike<number> => {
      const postponed = defer<number>(() => {
        throw new Error('first');
      }, false);
      if (!isThenable(postponed)) {
        throw new Error('Expected postponed work');
      }
      return postponed;
    };
    expect(settlePostponed(adopt(failing()).then(undefined, () => 2))).toBe(2);
    const again = adopt(failing()).then(undefined, () => {
      throw new Error('second');
    });
    expect(() => settlePostponed(again)).toThrow('second');
  });

  it.each([false, true])('settles work nested 100,000 deep (async: %s)', async (isAsync) => {
    const count = (depth: number): MaybePromise<number> =>
      depth === 0
        ? 0
        : andThen(
            defer(() => count(depth - 1), isAsync),
            (value) => value + 1,
          );
    const result = settlePostponed(count(100_000));
    expect(isAsync ? await result : result).toBe(100_000);
  });

  it('lets a sync map wait for each postponed result before the next call', () => {
    const calls: number[] = [];
    const result = mapSequential([1, 2, 3], (item) =>
      defer(() => {
        calls.push(item);
        return item * 10;
      }, false),
    );
    expect(calls).toEqual([]);
    expect(settlePostponed(result)).toEqual([10, 20, 30]);
    expect(calls).toEqual([1, 2, 3]);
  });

  it('passes through the sync guard, which only refuses a host thenable', () => {
    const postponed = defer(() => 1, false);
    expect(adoptResult(postponed, false)).toBe(postponed);
  });
});

describe('runSteps', () => {
  function* doubled(
    values: readonly MaybePromise<number>[],
  ): Generator<MaybePromise<number>, number[], number> {
    const results: number[] = [];
    for (const value of values) {
      results.push((yield value) * 2);
    }
    return results;
  }

  it('stays synchronous while every step is', () => {
    expect(runSteps(doubled([1, 2]))).toEqual([2, 4]);
  });

  it('waits for a promise, and then for the rest', async () => {
    const result = runSteps(doubled([1, Promise.resolve(2), 3, Promise.resolve(4)]));
    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toEqual([2, 4, 6, 8]);
  });

  it('waits for postponed work in sync mode without a promise', () => {
    const result = runSteps(doubled([1, defer(() => 2, false), 3, defer(() => 4, false)]));
    expect(result).not.toBeInstanceOf(Promise);
    expect(settlePostponed(result)).toEqual([2, 4, 6, 8]);
  });

  it('fails with the error of a step', async () => {
    const error = new Error('failed');
    const failing = () =>
      defer(() => {
        throw error;
      }, false);
    expect(() => settlePostponed(runSteps(doubled([1, failing()])))).toThrow(error);
    await expect(runSteps(doubled([1, Promise.reject(error)]))).rejects.toThrow(error);
  });
});
