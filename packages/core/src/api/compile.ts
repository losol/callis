/**
 * The internal compile and evaluate API ([T0008](https://github.com/losol/callis/blob/main/docs/tasks/T0008-compiler-evaluator.md)).
 * The conformance runner's adapter uses it. T0025 builds the public API on it, with option
 * validation, the compile cache and the final output adapters
 * ([T0025: public API sketch](https://github.com/losol/callis/blob/main/docs/tasks/T0025-public-api-release.md#public-api-sketch)).
 */
import { analyzeExpression } from '../analysis/analyzer.ts';
import { compileExpression } from '../compiler/compile.ts';
import type { Diagnostic } from '../errors/diagnostic.ts';
import type { SemanticErrorCode } from '../errors/error-codes.ts';
import {
  FhirPathEvaluationError,
  FhirPathSemanticError,
  FhirPathSyntaxError,
} from '../errors/fhirpath-error.ts';
import { fhirEquivalence } from '../fhir/equivalence.ts';
import { createFhirEnvironment, isEnvironmentVariable } from '../fhir/variables.ts';
import { createRegistry, type FunctionRegistry } from '../functions/registry.ts';
import type { ModelProvider, ModelTypeInfo } from '../model/model-provider.ts';
import type { ExpressionNode } from '../parser/ast.ts';
import { parse } from '../parser/parser.ts';
import { type CancellationSignal, throwIfAborted } from '../runtime/cancellation.ts';
import { type EvalContext, type Evaluator, rootFrame, type TraceSink } from '../runtime/context.ts';
import { bindHooks, type EvaluationHooks } from '../runtime/hooks.ts';
import type { Limits } from '../runtime/limits.ts';
import { adoptResult, andThen, type MaybePromise, requireSync } from '../runtime/maybe-promise.ts';
import { toInputCollection } from '../runtime/navigation.ts';
import { createVariables } from '../runtime/variables.ts';
import {
  type NowSnapshot,
  resolveTimezoneOffset,
  takeNowSnapshot,
} from '../values/datetime/now.ts';
import { minimalUnitSystem, type UnitSystem } from '../values/quantity/unit-system.ts';
import { type OutputOptions, toOutput } from './output.ts';

export type { EvaluationHooks, TraceEvent } from '../runtime/hooks.ts';

/**
 * Compatibility relaxations of the spec's rules
 * ([ADR-0012](https://github.com/losol/callis/blob/main/docs/adr/0012-evaluation-defaults.md)).
 * Everything is off by default.
 */
export interface LenientOptions {
  /**
   * Accept a choice element written with its type suffix, as in `Observation.valueQuantity`,
   * which other engines allow. The spec's form is `Observation.value.ofType(Quantity)`.
   */
  readonly choiceSuffix?: boolean;
}

/** Options that apply when an expression is compiled. */
export interface CompileOptions {
  /**
   * The model for type specifiers and type-directed navigation: choice elements, FHIR primitives
   * with their extensions, inheritance. Without one, plain JSON is navigated by its keys.
   */
  readonly model?: ModelProvider;
  /** The unit system for quantities; the minimal built-in one by default. */
  readonly units?: UnitSystem;
  /** The functions calls resolve to; the standard library and the FHIR functions by default. */
  readonly functions?: FunctionRegistry;
  /**
   * The type of the input, by its name in the model (`'Patient'`), or the types it may have
   * (`['Period', 'Timing']`), for model-aware analysis: an element the type does not have, a
   * leading type name that does not match, and in strict mode an element that may repeat where
   * one item is expected, are then reported when the expression is compiled
   * ([T0024](https://github.com/losol/callis/blob/main/docs/tasks/T0024-static-analysis.md)).
   * Needs `model`. Without it the input's type is unknown, and analysis checks what the
   * expression itself makes known, such as the elements of `Patient.name` after a leading
   * `Patient`.
   *
   * Evaluation uses it too, so the two agree ([#224](https://github.com/losol/callis/issues/224)):
   * with one type name, an input that does not name its own type (an object without an own
   * `resourceType` that `ModelProvider.getRootType()` does not recognize, or a JSON primitive) is
   * evaluated as a value of that type, as `toInputCollection()` describes. An input that names
   * its own type keeps it, even when that conflicts with `inputType`; analysis never sees the input,
   * so nothing reports the conflict. With several types the input stays untyped. A node or value
   * class passed as the input keeps its own type.
   */
  readonly inputType?: string | readonly string[];
  /**
   * Strict evaluation ([N1 §11](https://hl7.org/fhirpath/N1/#type-safety-and-strict-evaluation)):
   * analysis also reports, as errors, a value that may repeat where an operator or function takes
   * a single item, a value that is not a Boolean where one is expected, equality between a single
   * item and a collection, and `first()`, `last()`, `tail()`, `skip()`, `take()` or the indexer
   * on `children()` or `descendants()`, whose order is undefined
   * ([N1 §3.1](https://hl7.org/fhirpath/N1/#collections)). Off by default. It changes what
   * compiles, never what an expression evaluates to.
   */
  readonly strict?: boolean;
  /** Compatibility relaxations; none by default. */
  readonly lenient?: LenientOptions;
  /**
   * The names, without `%`, of the variables that the evaluations will supply. With them,
   * analysis reports a `%name` that is neither one of them nor an environment variable
   * (`%context`, `%ucum`, the FHIR variables and constants) as `semantic/undefined-variable`
   * when the expression is compiled. Without them, a variable is checked when it is evaluated,
   * and an undefined one raises `eval/undefined-variable`.
   */
  readonly knownVariables?: readonly string[];
}

/** What {@link analyze} found. */
export interface AnalysisResult {
  /**
   * The problems, in source order. Errors are what {@link compile} throws; warnings
   * (`semantic/unknown-type`, `semantic/fraction-ignored`) leave the expression valid. A syntax
   * error is a diagnostic here, with its `syntax/…` code.
   */
  readonly diagnostics: readonly Diagnostic[];
}

/** Options for one evaluation. */
export interface EvaluateOptions extends OutputOptions {
  /**
   * User variables, by name without the `%`: JSON values, nodes, value classes or arrays.
   * `context` and `ucum` cannot be redefined. A variable named like a FHIR variable (`resource`,
   * `sct`, …) hides it; the `resource` and `rootResource` options are the way to set those two.
   */
  readonly variables?: Readonly<Record<string, unknown>>;
  /**
   * The value of `%resource`, the resource the input is part of
   * ([R5 §2.1.9.1.4](https://hl7.org/fhir/R5/fhirpath.html#variables)), converted like a variable;
   * `null` and `[]` make it empty. By default it is the input when it is a resource, or for an
   * input node, the nearest resource it was navigated from; otherwise the input itself.
   */
  readonly resource?: unknown;
  /**
   * The value of `%rootResource`, the resource that contains `%resource`, converted like a
   * variable; `null` and `[]` make it empty. By default it is the container of `%resource` when
   * that is a contained resource, and otherwise `%resource` itself.
   */
  readonly rootResource?: unknown;
  /**
   * Functions the host supplies: `resolve`, `terminology`, `conformsTo`, `htmlChecks`, `regex`
   * and `trace` ([T0021: host hooks](https://github.com/losol/callis/blob/main/docs/tasks/T0021-hooks-async.md#host-hooks));
   * none by default. In `evaluate()` every hook must answer synchronously; a promise raises
   * `eval/async-in-sync`. `evaluateAsync()` accepts a promise, or any other thenable, from any
   * hook but `regex`.
   */
  readonly hooks?: EvaluationHooks;
  /**
   * Stops the evaluation: an aborted signal raises `eval/aborted`, with the signal's `reason` as
   * the error's `cause`. Any `AbortSignal` fits. It is read when the evaluation starts, before
   * each hook call, after each host result the evaluation waited for and before each item that
   * `repeat()` projects, and every hook receives it in its context. In `evaluate()`, an abort can
   * only come from code that the evaluation itself calls, a hook or a host function; the checks
   * before each hook call and each `repeat()` item see it.
   */
  readonly signal?: CancellationSignal;
  /**
   * In `evaluateAsync()`, the most hook calls a host-backed function such as `resolve()` starts
   * at once for the items of one collection: at least 1, or `Number.POSITIVE_INFINITY` for no
   * limit; 8 by default. The results keep the order of the items. Lambda functions evaluate their
   * items one after another whatever the limit.
   */
  readonly concurrency?: number;
  /** The current time for `now()`, `today()` and `timeOfDay()`; the clock by default. */
  readonly now?: Date | (() => Date);
  /**
   * Minutes east of UTC assumed for date/time values without an offset, or `'local'` for the
   * host's offset; 0 (UTC) by default ([ADR-0012](https://github.com/losol/callis/blob/main/docs/adr/0012-evaluation-defaults.md)).
   */
  readonly timezoneOffset?: number | 'local';
  /** Bounds on the work of the evaluation; see {@link EvaluationLimits} for the defaults. */
  readonly limits?: EvaluationLimits;
}

/**
 * Bounds on the work of one evaluation
 * ([architecture: security and robustness](https://github.com/losol/callis/blob/main/docs/architecture.md#security-and-robustness)).
 * Exceeding one raises `eval/limit-exceeded`, in `evaluate()` and `evaluateAsync()` alike. Each
 * is a positive integer; a limit left out has its default.
 */
export interface EvaluationLimits {
  /**
   * The most items one `repeat()` call may produce; 5,000 by default. `repeat()` ends on data,
   * but a projection that makes new values, such as `'x'.repeat($this & 'x')`, would not end
   * without it.
   */
  readonly maxRepeatItems?: number;
  /**
   * The most items any collection that the evaluation builds may have; 1,000,000 by default. It
   * bounds the memory of collections that multiply, as navigation and `select()` do over a
   * JavaScript object graph that shares objects, and of data that never ends: `descendants()` on
   * an object graph with a cycle ([#186](https://github.com/losol/callis/issues/186)). It is
   * checked where a collection grows: a navigation step, `children()`, `descendants()`,
   * `repeat()`, `select()`, `trace()` with a projection, `resolve()`, `|`, `union()`,
   * `combine()` and `toChars()`, as the items arrive, so the rest is never made. The input and
   * the variables are the host's data and are not counted, but what the evaluation builds from
   * them is.
   */
  readonly maxCollectionSize?: number;
  /**
   * The most UTF-16 code units (JavaScript's `length`) any String that the evaluation builds may
   * have; 10,000,000 by default. A String is one item however long it is, and a short expression
   * can double or triple one at each step ([#238](https://github.com/losol/callis/issues/238)). It
   * is checked where a String can become longer than what it is built from, before it is built:
   * `&`, `+`, `replace()`, `replaceMatches()`, `upper()`, `lower()` and `toString()`. The Strings of
   * the input, the variables, the expression and the hooks' answers are not counted, but what the
   * evaluation builds from them is. It bounds each String, not all of them together. A limit
   * beyond the longest string of the JavaScript engine, about 536 million code units in V8, does
   * not protect from the engine's own `RangeError`.
   */
  readonly maxStringLength?: number;
}

/** The default {@link EvaluationLimits}. */
export const DEFAULT_LIMITS: Limits = Object.freeze({
  // repeat() compares each new item with every earlier one, so a tree of this size already takes
  // seconds; a projection that makes new values stops within a fraction of a second.
  maxRepeatItems: 5_000,
  // The HL7 R4 and R5 suites all pass with a limit of 100, and descendants() of a JSON document
  // reaches a million items at about 50 MB. A runaway stops there after about 0.2 s and 220 MB;
  // ten million would take about 2.4 GB, more than a browser tab can count on
  // (docs/tasks/T0038b-public-async-hooks-limits.md#the-maxcollectionsize-default).
  maxCollectionSize: 1_000_000,
  // A FHIR string has at most 1,048,576 characters, and the HL7 R4 and R5 suites all pass with a
  // limit of 30. A runaway stops there within a second or two and 0.5 GB; 100 million would take up
  // to half a minute and 1.8 GB
  // (docs/tasks/T0038b-public-async-hooks-limits.md#the-maxstringlength-default).
  maxStringLength: 10_000_000,
});

/** A compiled expression. It holds no evaluation state, so it can be evaluated concurrently. */
export interface CompiledExpression {
  /** The expression text. */
  readonly expression: string;
  /** The parsed expression. */
  readonly ast: ExpressionNode;
  /**
   * Evaluates the expression synchronously.
   *
   * @throws {@link FhirPathEvaluationError} `eval/async-in-sync` when a hook or function returns
   *   a promise; use {@link CompiledExpression.evaluateAsync} for those.
   */
  evaluate(input: unknown, options?: EvaluateOptions): unknown[];
  /** Evaluates the expression, allowing hooks and functions that return promises. */
  evaluateAsync(input: unknown, options?: EvaluateOptions): Promise<unknown[]>;
}

const DEFAULT_REGISTRY: FunctionRegistry = createRegistry();

/**
 * Analyzes an expression without compiling it, for tooling: every problem that {@link compile}
 * would throw, plus the warnings, as diagnostics. It throws only for invalid options.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for `inputType` without a
 *   model.
 */
export function analyze(expression: string, options: CompileOptions = {}): AnalysisResult {
  checkInputType(options);
  let ast: ExpressionNode;
  try {
    ast = parse(expression);
  } catch (error) {
    if (error instanceof FhirPathSyntaxError) {
      return { diagnostics: [syntaxDiagnostic(error)] };
    }
    throw error;
  }
  return analyzeTree(ast, expression, options);
}

/** A syntax error as the diagnostic that {@link analyze} gives for it. */
export function syntaxDiagnostic(error: FhirPathSyntaxError): Diagnostic {
  return {
    severity: 'error',
    code: error.code,
    message: error.message,
    ...(error.span === undefined ? {} : { span: error.span }),
  };
}

/**
 * Analyzes a parsed expression like {@link analyze}, for the public API's syntax trees; `ast` and
 * `expression` are as for {@link compileTree}.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for `inputType` without a
 *   model.
 */
export function analyzeTree(
  ast: ExpressionNode,
  expression: string,
  options: CompileOptions = {},
): AnalysisResult {
  checkInputType(options);
  return { diagnostics: analyzeAst(ast, expression, options) };
}

/**
 * Compiles an expression once, for any number of evaluations. Static analysis runs first, with
 * the model, the input type and the strict option
 * ([T0024](https://github.com/losol/callis/blob/main/docs/tasks/T0024-static-analysis.md)).
 *
 * @throws {@link FhirPathSyntaxError} for invalid syntax.
 * @throws {@link FhirPathSemanticError} for what analysis reports as an error, with every
 *   diagnostic attached: an unknown function, a wrong number of arguments, a type argument that
 *   is not a type name, an element the input type does not have, operands of a type the operator
 *   never accepts, and in strict mode the unsafe uses of N1 §11. Unknown types and invalid
 *   literal values are not compile errors; they raise when evaluated.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for `inputType` without a
 *   model.
 */
export function compile(expression: string, options: CompileOptions = {}): CompiledExpression {
  checkInputType(options);
  return compileTree(parse(expression), expression, options);
}

/**
 * Compiles a parsed expression like {@link compile}, for the public API's syntax trees. `ast`
 * must be a tree the parser made, or one checked like it (`openTree()`); `expression` is the text
 * its spans refer to, empty when it is unknown.
 *
 * @throws {@link FhirPathSemanticError} for what analysis reports as an error.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for `inputType` without a
 *   model.
 */
export function compileTree(
  ast: ExpressionNode,
  expression: string,
  options: CompileOptions = {},
): CompiledExpression {
  checkInputType(options);
  const diagnostics = analyzeAst(ast, expression, options);
  const error = diagnostics.find(isSemanticError);
  if (error !== undefined) {
    throw new FhirPathSemanticError(error.code, error.message, {
      ...(error.span === undefined ? {} : { span: error.span }),
      expression,
      diagnostics,
    });
  }
  return build(ast, expression, options);
}

/**
 * Compiles without static analysis: only the parser and the compiler's own checks run, and what
 * analysis would have reported is found at evaluation, if at all. For tools that compare the
 * analysis with the evaluation, such as the conformance runner's soundness test; not public API.
 *
 * @throws {@link FhirPathSyntaxError} when the expression does not parse.
 * @throws {@link FhirPathSemanticError} for what the compiler itself rejects.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for `inputType` without a model.
 */
export function compileUnchecked(
  expression: string,
  options: CompileOptions = {},
): CompiledExpression {
  checkInputType(options);
  return build(parse(expression), expression, options);
}

function build(
  ast: ExpressionNode,
  expression: string,
  options: CompileOptions,
): CompiledExpression {
  const model = options.model;
  const units = options.units ?? minimalUnitSystem;
  const root = compileExpression(ast, {
    registry: options.functions ?? DEFAULT_REGISTRY,
    model,
    expression,
  });
  const environment: Environment = {
    root,
    model,
    inputType: declaredInputType(options.inputType, model),
    units,
    lenientChoiceSuffix: options.lenient?.choiceSuffix === true,
  };
  return Object.freeze({
    expression,
    ast,
    evaluate(input: unknown, evaluateOptions: EvaluateOptions = {}): unknown[] {
      return requireSync(run(environment, input, evaluateOptions, false));
    },
    async evaluateAsync(input: unknown, evaluateOptions: EvaluateOptions = {}): Promise<unknown[]> {
      return run(environment, input, evaluateOptions, true);
    },
  });
}

/** Compiles and evaluates an expression synchronously. */
export function evaluate(
  input: unknown,
  expression: string,
  options: CompileOptions & EvaluateOptions = {},
): unknown[] {
  return compile(expression, options).evaluate(input, options);
}

/** Compiles and evaluates an expression, allowing async hooks and functions. */
export function evaluateAsync(
  input: unknown,
  expression: string,
  options: CompileOptions & EvaluateOptions = {},
): Promise<unknown[]> {
  // Compile errors become rejections, like evaluation errors.
  return Promise.resolve().then(() => compile(expression, options).evaluateAsync(input, options));
}

/** Runs the analyzer with the compile options. */
function analyzeAst(
  ast: ExpressionNode,
  expression: string,
  options: CompileOptions,
): readonly Diagnostic[] {
  return analyzeExpression(ast, {
    expression,
    registry: options.functions ?? DEFAULT_REGISTRY,
    model: options.model,
    inputType: options.inputType,
    strict: options.strict === true,
    lenientChoiceSuffix: options.lenient?.choiceSuffix === true,
    isDefinedVariable: definedVariables(options.knownVariables),
  }).diagnostics;
}

/**
 * Whether a variable is defined, when the host names its variables: one of them, or a variable
 * that every evaluation defines. Undefined without the names, so analysis does not check.
 */
function definedVariables(
  names: readonly string[] | undefined,
): ((name: string) => boolean) | undefined {
  if (names === undefined) {
    return undefined;
  }
  const known = new Set(names);
  return (name) => known.has(name) || isEnvironmentVariable(name);
}

/** An error that stops compilation. Analysis reports errors with semantic codes only. */
function isSemanticError(
  diagnostic: Diagnostic,
): diagnostic is Diagnostic & { readonly code: SemanticErrorCode } {
  return diagnostic.severity === 'error' && diagnostic.code.startsWith('semantic/');
}

/**
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for `inputType` without a model.
 */
function checkInputType(options: CompileOptions): void {
  if (options.inputType !== undefined && options.model === undefined) {
    throw new FhirPathEvaluationError(
      'eval/invalid-argument',
      'The inputType option needs a model',
    );
  }
}

/**
 * The type evaluation gives an input that does not name its own type: the one type that
 * `inputType` names, so evaluation agrees with the analysis that assumed it
 * ([#224](https://github.com/losol/callis/issues/224)). With several types, or a name the model
 * does not define (which analysis reports), the input stays untyped; without a model there are no
 * model types.
 */
function declaredInputType(
  inputType: string | readonly string[] | undefined,
  model: ModelProvider | undefined,
): ModelTypeInfo | undefined {
  if (inputType === undefined || model === undefined) {
    return undefined;
  }
  // Analysis reads a repeated name as one type, and so does evaluation.
  const names = typeof inputType === 'string' ? [inputType] : [...new Set(inputType)];
  const name = names[0];
  return names.length === 1 && name !== undefined ? model.getType(name) : undefined;
}

interface Environment {
  readonly root: Evaluator;
  readonly model: ModelProvider | undefined;
  /** The type of an input that does not name its own type, from `inputType`. */
  readonly inputType: ModelTypeInfo | undefined;
  readonly units: UnitSystem;
  readonly lenientChoiceSuffix: boolean;
}

function run(
  environment: Environment,
  input: unknown,
  options: EvaluateOptions,
  isAsync: boolean,
): MaybePromise<unknown[]> {
  const ctx = createContext(environment, input, options, isAsync);
  return andThen(environment.root(ctx, ctx.context, rootFrame(ctx.context)), (items) =>
    toOutput(items, options),
  );
}

/** The `concurrency` option by default. */
const DEFAULT_CONCURRENCY = 8;

function createContext(
  environment: Environment,
  input: unknown,
  options: EvaluateOptions,
  isAsync: boolean,
): EvalContext {
  const signal = checkSignal(options.signal);
  // An aborted signal evaluates nothing, in both modes.
  throwIfAborted(signal);
  const concurrency = checkConcurrency(options.concurrency);
  const hooks = bindHooks(options.hooks, { isAsync, signal });
  const clock = options.now;
  if (clock !== undefined && !(clock instanceof Date) && typeof clock !== 'function') {
    throw new FhirPathEvaluationError(
      'eval/invalid-argument',
      'Expected the now option to be a Date or a function that returns one',
    );
  }
  let instant: Date | undefined;
  const readClock = (): Date => {
    instant ??= clock === undefined ? new Date() : clock instanceof Date ? clock : clock();
    return instant;
  };
  // The host's offset depends on the date, so 'local' is read at the evaluation's instant.
  const timezoneOffset = resolveTimezoneOffset(
    options.timezoneOffset,
    options.timezoneOffset === 'local' ? readClock() : EPOCH,
  );
  let snapshot: NowSnapshot | undefined;
  const model = environment.model;
  // inputType types the input only; variables and the resource options name their own types.
  const context = toInputCollection(input, '', model, environment.inputType);
  return {
    isAsync,
    context,
    variables: createVariables(options.variables, model),
    environment: createFhirEnvironment(context, options, model),
    modelEquivalence: fhirEquivalence,
    model,
    lenientChoiceSuffix: environment.lenientChoiceSuffix,
    units: environment.units,
    timezoneOffset,
    now(): NowSnapshot {
      snapshot ??= takeNowSnapshot(readClock(), timezoneOffset);
      return snapshot;
    },
    trace: traceSink(options, isAsync, signal),
    hooks,
    signal,
    concurrency,
    limits: resolveLimits(options.limits),
  };
}

/**
 * The limits of an evaluation: the `limits` option with the defaults filled in.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` when the option is not an object
 *   or a limit is not a positive integer.
 */
function resolveLimits(limits: EvaluationLimits | undefined): Limits {
  if (limits === undefined) {
    return DEFAULT_LIMITS;
  }
  if (typeof limits !== 'object' || limits === null) {
    throw new FhirPathEvaluationError('eval/invalid-argument', 'Expected limits to be an object');
  }
  return {
    maxRepeatItems: checkLimit(limits.maxRepeatItems, 'maxRepeatItems'),
    maxCollectionSize: checkLimit(limits.maxCollectionSize, 'maxCollectionSize'),
    maxStringLength: checkLimit(limits.maxStringLength, 'maxStringLength'),
  };
}

/**
 * One limit: the given positive integer, or the default.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for anything but a positive
 *   safe integer.
 */
function checkLimit(value: number | undefined, name: keyof Limits): number {
  const limit = value === undefined ? DEFAULT_LIMITS[name] : value;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new FhirPathEvaluationError(
      'eval/invalid-argument',
      `Expected limits.${name} to be a positive integer`,
    );
  }
  return limit;
}

/**
 * The `signal` option, checked to look like an `AbortSignal`.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for anything but an object
 *   with a boolean `aborted`.
 */
function checkSignal(signal: CancellationSignal | undefined): CancellationSignal | undefined {
  if (
    signal !== undefined &&
    (typeof signal !== 'object' || signal === null || typeof signal.aborted !== 'boolean')
  ) {
    throw new FhirPathEvaluationError(
      'eval/invalid-argument',
      'Expected the signal option to be an AbortSignal or another object with a boolean aborted',
    );
  }
  return signal;
}

/**
 * The `concurrency` option: a positive integer or `Number.POSITIVE_INFINITY`.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for anything else.
 */
function checkConcurrency(concurrency: number | undefined): number {
  if (concurrency === undefined) {
    return DEFAULT_CONCURRENCY;
  }
  if (
    typeof concurrency !== 'number' ||
    (concurrency !== Number.POSITIVE_INFINITY &&
      (!Number.isInteger(concurrency) || concurrency < 1))
  ) {
    throw new FhirPathEvaluationError(
      'eval/invalid-argument',
      'Expected the concurrency option to be a positive integer or Infinity',
    );
  }
  return concurrency;
}

/**
 * The sink for `trace()`: the host's `trace` hook, with the items converted like a result.
 * `bindHooks()` has checked that the hook is a function.
 */
function traceSink(
  options: EvaluateOptions,
  isAsync: boolean,
  signal: CancellationSignal | undefined,
): TraceSink | undefined {
  const hooks = options.hooks;
  const trace = hooks?.trace;
  if (hooks === undefined || trace === undefined) {
    return undefined;
  }
  return (name, items, span) => {
    throwIfAborted(signal);
    // A host boundary: a thenable is adopted in async mode and rejected in sync mode.
    return adoptResult(
      trace.call(hooks, { name, values: toOutput(items, options), span }),
      isAsync,
      signal,
    );
  };
}

/** Only used where `resolveTimezoneOffset()` does not read the instant. */
const EPOCH = new Date(0);
