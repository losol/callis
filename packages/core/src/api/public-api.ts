/**
 * The public facade: it validates the options and passes them to the internal API, for parsing
 * with `parse()`, analysis with `analyze()`, compilation with `compile()`, and synchronous and
 * asynchronous evaluation with `evaluate()` and `evaluateAsync()`, optionally through a compile
 * cache. Internal consumers use api/compile.ts directly.
 */
import { describeValue } from '../errors/describe-value.ts';
import { FhirPathEvaluationError, FhirPathSyntaxError } from '../errors/fhirpath-error.ts';
import type { ModelProvider } from '../model/model-provider.ts';
import type { ExpressionNode } from '../parser/ast.ts';
import { MAX_NESTING_DEPTH, type ParseOptions, parse as parseText } from '../parser/parser.ts';
import type { CancellationSignal } from '../runtime/cancellation.ts';
import type { EvaluationHooks } from '../runtime/hooks.ts';
import { requireSync } from '../runtime/maybe-promise.ts';
import type { UnitSystem } from '../values/quantity/unit-system.ts';
import {
  type AnalysisResult,
  analyze as analyzeInternal,
  analyzeTree,
  compileTree,
  type EvaluationLimits,
  type CompiledExpression as InternalCompiledExpression,
  type CompileOptions as InternalCompileOptions,
  type EvaluateOptions as InternalEvaluateOptions,
  type LenientOptions,
  syntaxDiagnostic,
} from './compile.ts';
import {
  type CompileCache,
  type CompileKey,
  compileCached,
  isCompileCache,
  makeCompileCache,
} from './compile-cache.ts';
import type { FhirPathNode, FhirPathValue, PlainQuantity } from './output.ts';
import { PrivateState } from './private-state.ts';
import { openTree, type SealedTree, sealTree } from './sealed-tree.ts';

export type { ParseOptions } from '../parser/parser.ts';
export type { AnalysisResult, EvaluationLimits, LenientOptions } from './compile.ts';
export type { CompileCache } from './compile-cache.ts';

/** Options fixed for the lifetime of a compiled expression. */
export interface CompileOptions {
  /**
   * The data model, such as `r4` from `@callis/fhir-r4`, `r5` or `r6`. With a model, navigation
   * is type-directed: a choice element is reached by its name (`Observation.value`), a FHIR
   * primitive keeps its extensions, FHIR primitives compare as System values, and `is`, `as` and
   * `ofType()` know the model's types and their inheritance. Without one, plain JSON is navigated
   * by its keys. Its `namespace` must not be empty or `System`.
   * @see https://hl7.org/fhirpath/N1/#models
   * @see https://hl7.org/fhir/R5/fhirpath.html#types
   */
  readonly model?: ModelProvider;
  /**
   * The type of the input by its name in the model (`'Patient'`), or the types it may have
   * (`['Patient', 'Group']`), for model-aware analysis: an element the type does not have, a
   * leading type name that does not match, and in strict mode an element that may repeat where
   * one item is expected, are reported when the expression is compiled. A name the model does not
   * define is a `semantic/unknown-type` error. Needs `model`, and at least one name.
   *
   * Evaluation uses it too, so the two agree. With one type name, an input that does not say its
   * type is evaluated as a value of that type: an object without its own `resourceType`, such as
   * a bare `Period`, when the name is a resource, complex or backbone type, and a JSON string,
   * number or boolean when it is a primitive type. Its FHIR primitives, choice elements and
   * extensions are then found as in a resource, and `is`, `as` and `ofType()` see the type. Each
   * item of an array input is typed the same way. An input that says its own type (a resource's
   * `resourceType`) keeps it, even when `inputType` names another: analysis never sees the input,
   * so that conflict is not reported. With several names, the input stays untyped.
   * @see https://hl7.org/fhir/R5/fhirpath.html#types
   * @example
   * evaluate({ start: '2020-01-01' }, 'start > @2019', { model: r4, inputType: 'Period' }); // [true]
   */
  readonly inputType?: string | readonly string[];
  /**
   * Compatibility relaxations of the spec's rules; none by default. `choiceSuffix: true` accepts
   * a choice element written with its type suffix (`Observation.valueQuantity`), as other engines
   * do, where the spec's form is `Observation.value.ofType(Quantity)`. Without `model` it has no
   * effect, since plain JSON is navigated by its keys anyway.
   * @see https://github.com/losol/callis/blob/main/docs/adr/0012-evaluation-defaults.md
   */
  readonly lenient?: LenientOptions;
  /** Pure synchronous unit provider; defaults to the minimal built-in unit system. */
  readonly units?: UnitSystem;
  /**
   * Strict evaluation ([N1 §11](https://hl7.org/fhirpath/N1/#type-safety-and-strict-evaluation)):
   * static analysis also rejects, as `FhirPathSemanticError`, a value that may repeat where an
   * operator or function takes a single item (`semantic/singleton-expected`), a value that is
   * not a Boolean where one is expected (`semantic/type-mismatch`), equality between a single
   * item and a collection, and `first()`, `last()`, `tail()`, `skip()`, `take()` or the indexer
   * on `children()` or `descendants()`, whose order is undefined
   * (`semantic/unordered-collection`). Without a model, analysis knows the types of literals,
   * operators and functions, not of the input's elements; with `model` it also knows which
   * elements may repeat, wherever it knows their type (from `inputType` or a leading type name).
   * It changes what compiles, never what an expression evaluates to. Off by default.
   */
  readonly strict?: boolean;
  /**
   * The names, without `%`, of the variables that the evaluations supply with the `variables`
   * option. With them, analysis reports any other `%name` when the expression is compiled, as
   * `semantic/undefined-variable`, rather than evaluation raising `eval/undefined-variable` when
   * it reaches the variable. The environment variables are always known and need not be listed:
   * `%context`, `%ucum`, `%resource`, `%rootResource`, `%sct`, `%loinc`, `` %`vs-[name]` `` and
   * `` %`ext-[name]` ``. An empty array allows only those. Without the option, variables are
   * checked when they are evaluated. It does not check what the evaluations supply: a listed
   * variable that one leaves out still raises `eval/undefined-variable` when it is evaluated.
   * @see https://hl7.org/fhirpath/N1/#environment-variables
   * @example
   * compile('%threshold < value', { knownVariables: ['threshold'] }); // compiles
   * compile('%treshold < value', { knownVariables: ['threshold'] }); // semantic/undefined-variable
   */
  readonly knownVariables?: readonly string[];
}

/** The option that `evaluate()` and `evaluateAsync()` take with an expression text. */
export interface CacheOptions {
  /**
   * A compile cache from {@link createCompileCache}: the expression is compiled once for its text
   * and compile options, and the compiled expression is reused while the cache keeps it. None by
   * default, so each call compiles. It is rejected with a compiled expression, which is compiled
   * already.
   */
  readonly cache?: CompileCache;
}

/** Options of {@link createCompileCache}. */
export interface CompileCacheOptions {
  /**
   * The most compiled expressions the cache keeps, forgetting the least recently used one first:
   * a non-negative integer, 1,000 by default. 0 keeps none, which turns the cache off.
   */
  readonly maxSize?: number;
}

/** Options read independently for each evaluation, by `evaluate()` and `evaluateAsync()`. */
export interface EvaluateOptions {
  /**
   * Values keyed by variable name without `%`; only own properties are read. `context` and `ucum`
   * cannot be redefined. A variable named like a FHIR variable (`resource`, `sct`, …) hides it;
   * prefer the `resource` and `rootResource` options, which `resolve()` also uses.
   */
  readonly variables?: Readonly<Record<string, unknown>>;
  /**
   * The value of `%resource`, converted like a variable; `null` and `[]` make it empty. By
   * default `%resource` is the input.
   * @see https://hl7.org/fhir/R5/fhirpath.html#variables
   */
  readonly resource?: unknown;
  /**
   * The value of `%rootResource`, converted like a variable; `null` and `[]` make it empty. By
   * default it is `%resource`: the option's value when given, otherwise the input. `resolve()`
   * looks up the contained references (`#id`) of a contained resource evaluated on its own in it.
   * @see https://hl7.org/fhir/R5/fhirpath.html#variables
   */
  readonly rootResource?: unknown;
  /** Minutes east of UTC, or the host's current offset; defaults to 0 (UTC). */
  readonly timezoneOffset?: number | 'local';
  /**
   * How results are returned
   * ([ADR-0012](https://github.com/losol/callis/blob/main/docs/adr/0012-evaluation-defaults.md)):
   *
   * - `'plain'`, the default: JSON-friendly values. Booleans, Strings and Integers stay
   *   primitives, a Decimal becomes a `number` (or its exact text with `decimalOutput`), a Date,
   *   DateTime or Time its FHIR text without `@`, a Quantity `{ value, unit, system?, code? }`
   *   ({@link PlainQuantity}), and input data the JSON it holds; a FHIR primitive with only
   *   extensions gives its `_name` object.
   * - `'typed'`: the FHIRPath values themselves, without loss ({@link FhirPathValue}): `Decimal`,
   *   `DateValue`, `DateTimeValue`, `TimeValue` and `Quantity` objects, and input data as nodes
   *   with their model type ({@link FhirPathNode}). They are not JSON: use plain output for that.
   *
   * The values the `trace` hook gets follow the same option. Like every option, it is read from
   * the options object's own properties.
   * @see https://github.com/losol/callis/blob/main/docs/guide.md#output-modes
   */
  readonly output?: 'plain' | 'typed';
  /**
   * In plain output, Decimal and Quantity magnitudes become potentially lossy numbers by default.
   * `string` preserves evaluator Decimal digits, but cannot restore rounded input numbers. It is
   * rejected with `output: 'typed'`, whose Decimals are exact already.
   */
  readonly decimalOutput?: 'number' | 'string';
  /**
   * Functions the host supplies for this evaluation, none by default: `resolve`, `terminology`
   * (`memberOf()`, `subsumes()`, `subsumedBy()`), `conformsTo`, `htmlChecks`, `regex` and
   * `trace` ({@link EvaluationHooks}). Without its hook, a function gives empty; `trace()` only
   * returns its input. In `evaluate()` every hook must answer synchronously: a promise, or any
   * other thenable, raises `eval/async-in-sync`. `evaluateAsync()` waits for one from any hook
   * but `regex`. An own property that is not a hook is rejected, so a misspelled hook is never
   * ignored; a hook may also be inherited, as a method of a class. `terminology` is a provider
   * object, like `units`, and may have other properties.
   * @see https://github.com/losol/callis/blob/main/docs/guide.md#async-evaluation-and-hooks
   */
  readonly hooks?: EvaluationHooks;
  /**
   * Stops the evaluation: an aborted signal raises `eval/aborted`, with the signal's `reason` as
   * the error's `cause`. Any `AbortSignal` fits. It is read when the evaluation starts, before
   * each hook call, after each hook result the evaluation waited for and before each item that
   * `repeat()` projects, and every hook gets it in its context, to pass on to `fetch()`. In
   * `evaluate()` nothing else runs while the evaluation does, so only a hook can abort it.
   */
  readonly signal?: CancellationSignal;
  /**
   * In `evaluateAsync()`, the most hook calls a host-backed function such as `resolve()` starts
   * at once for the items of one collection: a positive integer, or `Infinity` for no limit; 8 by
   * default. The results keep the order of the items. `evaluate()` calls one hook at a time,
   * which every value allows, so one options object serves both.
   */
  readonly concurrency?: number;
  /**
   * The current time for `now()`, `today()` and `timeOfDay()`, for repeatable results: a valid
   * `Date`, copied when the evaluation starts, or a function that returns one, called once when
   * the evaluation first needs the time. The host's clock by default.
   */
  readonly now?: Date | (() => Date);
  /**
   * Bounds on the work of the evaluation ({@link EvaluationLimits}): `maxRepeatItems`, 5,000 by
   * default, `maxCollectionSize`, 1,000,000 by default, and `maxStringLength`, 10,000,000 by
   * default. A limit left out keeps its default; exceeding one raises `eval/limit-exceeded`.
   */
  readonly limits?: EvaluationLimits;
}

/**
 * A reusable expression with no retained per-evaluation state, so it can be evaluated any number
 * of times, also by overlapping `evaluateAsync()` calls. `evaluate()` and `evaluateAsync()` take
 * it in place of an expression text.
 *
 * {@link compile} makes it; it is not for hosts to implement, since later versions add members
 * and overloads to it, and the functions that take it accept only one that `compile()` made.
 */
export interface CompiledExpression {
  /**
   * The original FHIRPath source text. Compiled from a syntax tree, it is the text the tree was
   * parsed from, and empty for a tree built or changed by hand, whose text is unknown.
   */
  readonly expression: string;
  /**
   * The syntax tree of the expression, frozen like the result of {@link parse}:
   * `compile(compiled.ast)` compiles it again, with the same `expression`. Compiled from a tree
   * built by hand, it is the checked copy of that tree.
   */
  readonly ast: ExpressionNode;
  /**
   * Returns a fresh result array of typed values ({@link FhirPathValue}), for `output: 'typed'`.
   * @throws {@link FhirPathEvaluationError} when evaluation fails, `eval/async-in-sync` when a
   *   hook returns a promise; use {@link CompiledExpression.evaluateAsync} for those.
   */
  evaluate(
    input: unknown,
    options: EvaluateOptions & { readonly output: 'typed' },
  ): FhirPathValue[];
  /**
   * Returns a fresh plain result array. Input objects are returned by reference, without
   * internal navigation wrappers; treat them as read-only. Empty results are `[]`. With
   * `output: 'typed'`, the items are {@link FhirPathValue}s.
   * @throws {@link FhirPathEvaluationError} when evaluation fails, `eval/async-in-sync` when a
   *   hook returns a promise; use {@link CompiledExpression.evaluateAsync} for those.
   */
  evaluate(input: unknown, options?: EvaluateOptions): unknown[];
  /**
   * Evaluates like {@link CompiledExpression.evaluateAsync}, to typed values
   * ({@link FhirPathValue}), for `output: 'typed'`.
   */
  evaluateAsync(
    input: unknown,
    options: EvaluateOptions & { readonly output: 'typed' },
  ): Promise<FhirPathValue[]>;
  /**
   * Evaluates like {@link CompiledExpression.evaluate}, and waits for hooks that return a promise
   * or any other thenable. Every error, an invalid option too, rejects the promise; nothing is
   * thrown synchronously. The options are read when it is called.
   */
  evaluateAsync(input: unknown, options?: EvaluateOptions): Promise<unknown[]>;
}

/**
 * Parses FHIRPath into its syntax tree, for tooling: the nodes of the expression with their
 * source spans, UTF-16 offsets into `expression` ({@link ExpressionNode}). The tree is frozen, so
 * nothing can change it, and it is the parser's own: {@link analyze} and {@link compile} take it
 * in place of the text and do not parse again, and `compile(parse(text))` evaluates, fails and
 * reports its errors as `compile(text)` does. Only the syntax is checked; names, functions, types
 * and literal values are checked when the tree is analyzed or compiled.
 *
 * A tree is at most `maxDepth` levels deep, 1,000 by default: each parenthesized group and each
 * step of a chain such as `a.b.c`, `a[0][0]` or `a and b and c` is a level, so code that walks the
 * tree recursively cannot exhaust the call stack.
 * @throws {@link FhirPathSyntaxError} for invalid syntax, and `syntax/nesting-limit` for a tree
 *   deeper than `maxDepth`.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for unsupported options, and a
 *   `maxDepth` that is not an integer from 1 to 1,000.
 * @see https://hl7.org/fhirpath/N1/grammar.html
 * @see https://github.com/losol/callis/blob/main/docs/guide.md#syntax-trees-and-the-compile-cache
 * @example
 * const ast = parse("name.where(use = 'official').given");
 * ast.kind; // 'Member', whose target is the where() call
 */
export function parse(expression: string, options: ParseOptions = {}): ExpressionNode {
  checkExpression(expression);
  checkOptions(options, PARSE_OPTION_KEYS);
  const maxDepth = own(options, 'maxDepth');
  if (
    maxDepth !== undefined &&
    !(Number.isSafeInteger(maxDepth) && maxDepth >= 1 && maxDepth <= MAX_NESTING_DEPTH)
  ) {
    throw invalid(`Expected maxDepth to be an integer from 1 to ${MAX_NESTING_DEPTH}`);
  }
  return sealTree(parseText(expression, maxDepth === undefined ? {} : { maxDepth }), expression);
}

/**
 * Analyzes FHIRPath without compiling it, for editors and other tooling: every problem that
 * {@link compile} throws, plus warnings, as diagnostics in source order. A syntax error is a
 * diagnostic too, with its `syntax/…` code. Errors are what `compile()` rejects, including an
 * `inputType` the model does not define (`semantic/unknown-type`); warnings
 * (`semantic/unknown-type` for a type in `is`, `as` or `ofType()` that does not resolve,
 * `semantic/fraction-ignored` when date/time arithmetic ignores part of a quantity) leave the
 * expression valid.
 *
 * The expression is a text or a syntax tree, as {@link parse} returns it or built by hand, which
 * is checked like it is for `compile()`; a tree deeper than 1,000 levels gives the
 * `syntax/nesting-limit` diagnostic.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for unsupported options, and a
 *   value that is neither a text nor a syntax tree.
 * @example
 * analyze('@2020-01-01 + 1.5 days').diagnostics; // [{ severity: 'warning', code: 'semantic/fraction-ignored', … }]
 * analyze("1 + 'a'").diagnostics[0]?.severity;     // 'warning'
 */
export function analyze(
  expression: string | ExpressionNode,
  options: CompileOptions = {},
): AnalysisResult {
  checkSource(expression);
  checkOptions(options, COMPILE_OPTION_KEYS);
  const checked = compileOptions(options).options;
  if (typeof expression === 'string') {
    return analyzeInternal(expression, checked);
  }
  let tree: SealedTree;
  try {
    tree = openTree(expression);
  } catch (error) {
    if (error instanceof FhirPathSyntaxError) {
      return { diagnostics: [syntaxDiagnostic(error)] };
    }
    throw error;
  }
  return analyzeTree(tree.root, tree.text, checked);
}

/**
 * Compiles FHIRPath for repeated synchronous or asynchronous evaluation, on plain JSON or with a
 * `model`. Only the currently implemented operators and built-in functions are available.
 *
 * The expression is a text or a syntax tree. A tree from {@link parse}, or the `ast` of a compiled
 * expression, is used as it is, with the text it was parsed from. A tree built or changed by hand
 * is checked first and copied, so a later change to it cannot reach the compiled expression: it
 * must have the shape of {@link ExpressionNode}, with own properties only, each node an object of
 * its own (copy a sub-tree to use it twice), no deeper than 1,000 levels, and literals whose `raw`
 * text is the literal. Its text is unknown, so `expression` is empty and its errors give the
 * offsets of its spans on line 1.
 * @throws {@link FhirPathSyntaxError} for invalid syntax, and `syntax/nesting-limit` for a tree
 *   deeper than 1,000 levels, before anything walks it recursively.
 * @throws {@link FhirPathSemanticError} for what static analysis rejects, with every diagnostic
 *   in `diagnostics`: an unknown function, a wrong number of arguments, a type argument that is
 *   not a type name, operands or arguments of a type the operator or function never accepts
 *   (`1 + 'a'`), with `model` and `inputType` an element the input type does not have or an
 *   input type the model does not define, with `knownVariables` a variable that is not defined,
 *   and in strict mode the unsafe uses of N1 §11.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for unsupported options, and a
 *   value that is neither a text nor a syntax tree.
 * @example
 * const names = compile('Patient.name.given');
 * names.evaluate({ resourceType: 'Patient', name: [{ given: ['Ada'] }] }); // ['Ada']
 */
export function compile(
  expression: string | ExpressionNode,
  options: CompileOptions = {},
): CompiledExpression {
  checkSource(expression);
  checkOptions(options, COMPILE_OPTION_KEYS);
  const checked = compileOptions(options).options;
  if (typeof expression === 'string') {
    return publicCompiled(compileText(expression, checked));
  }
  const tree = openTree(expression);
  return publicCompiled(compileTree(tree.root, tree.text, checked));
}

/**
 * Makes a compile cache for the `cache` option of {@link evaluate} and {@link evaluateAsync}, which
 * then compile an expression text once for each set of compile options, and reuse the compiled
 * expression while the cache keeps it. A cache keeps at most `maxSize` compiled expressions,
 * 1,000 by default, forgetting the least recently used one first; with 0 it keeps none.
 *
 * There is no cache by default: a host that evaluates the same expressions often makes one and
 * passes it, so it decides how long the compiled expressions, and the models they refer to, are
 * kept. A cache is safe to share between calls that overlap, also `evaluateAsync()` calls.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for unsupported options.
 * @see https://github.com/losol/callis/blob/main/docs/guide.md#syntax-trees-and-the-compile-cache
 * @example
 * const cache = createCompileCache({ maxSize: 100 });
 * evaluate(patient, 'name.given', { cache }); // compiles and keeps 'name.given'
 * evaluate(other, 'name.given', { cache });   // reuses it
 */
export function createCompileCache(options: CompileCacheOptions = {}): CompileCache {
  checkOptions(options, CACHE_OPTION_KEYS);
  const maxSize = own(options, 'maxSize') ?? DEFAULT_CACHE_SIZE;
  if (!Number.isSafeInteger(maxSize) || maxSize < 0) {
    throw invalid('Expected maxSize to be a non-negative integer');
  }
  return makeCompileCache(maxSize);
}

/**
 * Compiles and evaluates FHIRPath synchronously, to typed values ({@link FhirPathValue}), for
 * `output: 'typed'`.
 * @example
 * evaluate(null, '1.2300', { output: 'typed' })[0]; // a Decimal: 1.2300, with its scale
 */
export function evaluate(
  input: unknown,
  expression: string | CompiledExpression,
  options: CompileOptions & EvaluateOptions & CacheOptions & { readonly output: 'typed' },
): FhirPathValue[];
/**
 * Compiles and evaluates FHIRPath synchronously. The expression is a text, compiled on each call
 * unless the `cache` option gives a compile cache ({@link createCompileCache}), or a compiled
 * expression from {@link compile}, which takes the evaluation options only.
 * Dates/times are FHIR strings; quantities have `{ value, unit, system?, code? }` shape.
 * Use `decimalOutput: 'string'` for exact Decimal text suitable for JSON serialization, or
 * `output: 'typed'` for the values themselves.
 * Errors propagate synchronously, including errors from a supplied unit provider or hook. A hook
 * that returns a promise raises `eval/async-in-sync`; use {@link evaluateAsync} for those.
 * @example
 * evaluate(null, '1.2300', { decimalOutput: 'string' }); // ['1.2300']
 */
export function evaluate(
  input: unknown,
  expression: string | CompiledExpression,
  options?: CompileOptions & EvaluateOptions & CacheOptions,
): unknown[];
export function evaluate(
  input: unknown,
  expression: string | CompiledExpression,
  options: CompileOptions & EvaluateOptions & CacheOptions = {},
): unknown[] {
  return compiledFor(expression, options).evaluate(input, evaluateOptions(options));
}

/**
 * Compiles and evaluates FHIRPath like {@link evaluateAsync}, to typed values
 * ({@link FhirPathValue}), for `output: 'typed'`.
 */
export function evaluateAsync(
  input: unknown,
  expression: string | CompiledExpression,
  options: CompileOptions & EvaluateOptions & CacheOptions & { readonly output: 'typed' },
): Promise<FhirPathValue[]>;
/**
 * Compiles and evaluates FHIRPath like {@link evaluate}, and waits for hooks that return a promise
 * or any other thenable, such as a `resolve` hook that reads from a server. Syntax, semantic,
 * option and evaluation errors all reject the promise; nothing is thrown synchronously. The
 * options are read when it is called. The hook calls for the items of one collection run at the
 * same time, at most `concurrency` of them, and the results keep the order of the items. The
 * expression is a text, optionally compiled through the `cache` option, or a compiled expression.
 * @see https://github.com/losol/callis/blob/main/docs/guide.md#async-evaluation-and-hooks
 * @example
 * const names = await evaluateAsync(bundle, 'Bundle.entry.resource.subject.resolve().name', {
 *   model: r4,
 *   hooks: { resolve: (reference, { signal }) => client.read(reference, { signal }) },
 * });
 */
export function evaluateAsync(
  input: unknown,
  expression: string | CompiledExpression,
  options?: CompileOptions & EvaluateOptions & CacheOptions,
): Promise<unknown[]>;
export async function evaluateAsync(
  input: unknown,
  expression: string | CompiledExpression,
  options: CompileOptions & EvaluateOptions & CacheOptions = {},
): Promise<unknown[]> {
  return compiledFor(expression, options).evaluateAsync(input, evaluateOptions(options));
}

/** The default `maxSize` of a compile cache. */
const DEFAULT_CACHE_SIZE = 1_000;

const PARSE_OPTION_KEYS: readonly string[] = ['maxDepth'];

const CACHE_OPTION_KEYS: readonly string[] = ['maxSize'];

const COMPILE_OPTION_KEYS: readonly string[] = [
  'model',
  'inputType',
  'lenient',
  'units',
  'strict',
  'knownVariables',
];

const EVALUATE_OPTION_KEYS: readonly string[] = [
  'variables',
  'resource',
  'rootResource',
  'timezoneOffset',
  'output',
  'decimalOutput',
  'hooks',
  'signal',
  'concurrency',
  'now',
  'limits',
];

/** The options of `evaluate()` and `evaluateAsync()` with an expression text. */
const EVALUATE_WITH_TEXT_OPTION_KEYS: readonly string[] = [
  ...COMPILE_OPTION_KEYS,
  ...EVALUATE_OPTION_KEYS,
  'cache',
];

/** The options that only compiling an expression text takes, rejected with a compiled one. */
const COMPILING_OPTION_KEYS: readonly string[] = [...COMPILE_OPTION_KEYS, 'cache'];

const LENIENT_OPTION_KEYS: readonly string[] = ['choiceSuffix'];

/** The hooks of {@link EvaluationHooks}. */
const HOOK_KEYS: readonly string[] = [
  'resolve',
  'terminology',
  'conformsTo',
  'htmlChecks',
  'regex',
  'trace',
];

/** The limits of {@link EvaluationLimits}. */
const LIMIT_KEYS: readonly string[] = ['maxRepeatItems', 'maxCollectionSize', 'maxStringLength'];

/** The methods of the `ModelProvider` contract. */
const MODEL_METHODS = [
  'getType',
  'getRootType',
  'getElement',
  'getElements',
  'isSubtypeOf',
  'getSystemType',
] as const;

function checkExpression(expression: unknown): asserts expression is string {
  if (typeof expression !== 'string') {
    throw invalid('Expected the expression to be a string');
  }
}

/** The expression of `analyze()` and `compile()`: a text, or an object to check as a tree. */
function checkSource(expression: unknown): asserts expression is string | object {
  if (typeof expression !== 'string' && (typeof expression !== 'object' || expression === null)) {
    throw invalid('Expected the expression to be a string or a syntax tree');
  }
}

/** Parses and compiles a text, keeping its sealed tree as the compiled expression's `ast`. */
function compileText(
  expression: string,
  options: InternalCompileOptions,
): InternalCompiledExpression {
  return compileTree(sealTree(parseText(expression), expression), expression, options);
}

/**
 * The compiled expression for `evaluate()` and `evaluateAsync()`: one that {@link compile} made,
 * with evaluation options only, or the text compiled with the compile options, through the
 * `cache` option when it is given.
 */
function compiledFor(
  expression: string | CompiledExpression,
  options: CompileOptions & EvaluateOptions & CacheOptions,
): InternalCompiledExpression {
  const compiled = Compiled.of(expression);
  if (compiled !== undefined) {
    checkEvaluateOptions(options);
    return compiled;
  }
  if (typeof expression !== 'string') {
    throw invalid('Expected the expression to be a string or a compiled expression from compile()');
  }
  checkOptions(options, EVALUATE_WITH_TEXT_OPTION_KEYS);
  const checked = compileOptions(options);
  const cache = own(options, 'cache');
  if (cache === undefined) {
    return compileText(expression, checked.options);
  }
  if (!isCompileCache(cache)) {
    throw invalid('Expected cache to be a compile cache from createCompileCache()');
  }
  return compileCached(cache, { expression, ...checked.key }, () =>
    compileText(expression, checked.options),
  );
}

/**
 * The public form of a compiled expression: a frozen plain object whose methods check their
 * options, and which carries the internal one where only {@link Compiled} can read it, so that
 * `evaluate()` takes it and nothing else that looks like it.
 */
function publicCompiled(compiled: InternalCompiledExpression): CompiledExpression {
  function evaluateCompiled(
    input: unknown,
    options: EvaluateOptions & { readonly output: 'typed' },
  ): FhirPathValue[];
  function evaluateCompiled(input: unknown, options?: EvaluateOptions): unknown[];
  function evaluateCompiled(input: unknown, options: EvaluateOptions = {}): unknown[] {
    checkEvaluateOptions(options);
    return compiled.evaluate(input, evaluateOptions(options));
  }
  function evaluateCompiledAsync(
    input: unknown,
    options: EvaluateOptions & { readonly output: 'typed' },
  ): Promise<FhirPathValue[]>;
  function evaluateCompiledAsync(input: unknown, options?: EvaluateOptions): Promise<unknown[]>;
  async function evaluateCompiledAsync(
    input: unknown,
    options: EvaluateOptions = {},
  ): Promise<unknown[]> {
    checkEvaluateOptions(options);
    return compiled.evaluateAsync(input, evaluateOptions(options));
  }
  const result: CompiledExpression = {
    expression: compiled.expression,
    ast: compiled.ast,
    evaluate: evaluateCompiled,
    evaluateAsync: evaluateCompiledAsync,
  };
  Compiled.attach(result, compiled);
  return Object.freeze(result);
}

/** The internal compiled expression of a public one, as a private field. */
class Compiled extends PrivateState {
  readonly #compiled: InternalCompiledExpression;

  private constructor(target: CompiledExpression, compiled: InternalCompiledExpression) {
    super(target);
    this.#compiled = compiled;
  }

  static attach(target: CompiledExpression, compiled: InternalCompiledExpression): void {
    new Compiled(target, compiled);
  }

  /** The internal compiled expression, when `value` is a compiled expression from `compile()`. */
  static of(value: unknown): InternalCompiledExpression | undefined {
    return typeof value === 'object' && value !== null && #compiled in value
      ? value.#compiled
      : undefined;
  }
}

/**
 * Checks that `options` is a plain options object with only the allowed own keys. `name` is the
 * option that holds a nested options object, such as `lenient`.
 */
function checkOptions(
  options: unknown,
  allowed: readonly string[],
  name?: string,
): asserts options is object {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw invalid(`Expected ${name ?? 'options'} to be an object`);
  }
  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      throw invalid(`Unsupported option: ${name === undefined ? '' : `${name}.`}${String(key)}`);
    }
  }
}

/**
 * Checks the options of evaluating a compiled expression: evaluation options only. A compile
 * option or the cache has its own message, since it would be ignored rather than unknown.
 */
function checkEvaluateOptions(options: unknown): asserts options is object {
  if (typeof options === 'object' && options !== null) {
    for (const key of COMPILING_OPTION_KEYS) {
      if (Object.hasOwn(options, key)) {
        throw invalid(
          `The ${key} option applies when an expression text is compiled, not to a compiled expression`,
        );
      }
    }
  }
  checkOptions(options, EVALUATE_OPTION_KEYS);
}

function own<T extends object, K extends keyof T>(options: T, key: K): T[K] | undefined {
  return Object.hasOwn(options, key) ? options[key] : undefined;
}

/**
 * The compile options, checked, for the internal API, and what a cache key needs of them: the
 * host's objects by identity and the other values as they were checked, so a cached expression is
 * reused only where compiling again would give the same one.
 */
function compileOptions(options: CompileOptions): {
  readonly options: InternalCompileOptions;
  readonly key: Omit<CompileKey, 'expression'>;
} {
  const strict = own(options, 'strict');
  if (strict !== undefined && typeof strict !== 'boolean') {
    throw invalid('Expected strict to be a boolean');
  }
  const model = checkModel(own(options, 'model'));
  const inputType = checkInputType(own(options, 'inputType'), model);
  const lenient = checkLenient(own(options, 'lenient'));
  const knownVariables = checkKnownVariables(own(options, 'knownVariables'));
  const units = own(options, 'units');
  return {
    options: {
      ...(strict === undefined ? {} : { strict }),
      ...(model === undefined ? {} : { model }),
      ...(inputType === undefined ? {} : { inputType }),
      ...(lenient === undefined ? {} : { lenient }),
      ...(knownVariables === undefined ? {} : { knownVariables }),
      ...unitsOption(units),
    },
    key: {
      objects: [model, units],
      values: [strict === true, inputType, lenient?.choiceSuffix === true, knownVariables],
    },
  };
}

/**
 * The `knownVariables` option: an array of variable names, copied after it is checked, so
 * analysis reads exactly the names that were checked. Any string is a name, as a delimited
 * variable such as `` %`a b` `` shows; an empty array allows only the environment variables.
 */
function checkKnownVariables(names: readonly string[] | undefined): readonly string[] | undefined {
  if (names === undefined) return undefined;
  // Array.from() turns holes into undefined, which the check then rejects.
  const copy: unknown[] = Array.isArray(names) ? Array.from(names) : [undefined];
  if (!copy.every((name) => typeof name === 'string')) {
    throw invalid('Expected knownVariables to be an array of variable names');
  }
  return Object.freeze(copy.filter((name) => typeof name === 'string'));
}

/**
 * The `model` option, checked to implement the `ModelProvider` contract. The provider is not
 * wrapped: it is synchronous and precomputed by contract, and it runs on the navigation hot path.
 * A `System` namespace would make the model's types look like System types and shadow
 * `System.String` and the others in type specifiers ([#60](https://github.com/losol/callis/issues/60)).
 */
function checkModel(model: ModelProvider | undefined): ModelProvider | undefined {
  if (model === undefined) return undefined;
  if (
    typeof model !== 'object' ||
    model === null ||
    typeof model.version !== 'string' ||
    MODEL_METHODS.some((method) => typeof model[method] !== 'function')
  ) {
    throw invalid('Expected model to implement the ModelProvider contract');
  }
  const namespace: unknown = model.namespace;
  if (typeof namespace !== 'string' || namespace === '' || namespace === 'System') {
    throw invalid(
      `Expected the model namespace to be a name other than System, not ${describeValue(namespace)}`,
    );
  }
  return model;
}

/**
 * The `inputType` option: a type name or a non-empty array of them. An array is copied, so
 * analysis reads exactly the names that were checked, even from an array whose elements change
 * when read. An empty array is rejected rather than read as no type, so a later meaning for it
 * stays open.
 */
function checkInputType(
  inputType: string | readonly string[] | undefined,
  model: ModelProvider | undefined,
): string | readonly string[] | undefined {
  if (inputType === undefined) return undefined;
  if (model === undefined) {
    throw invalid('The inputType option needs a model');
  }
  if (typeof inputType === 'string') return inputType;
  // Array.from() turns holes into undefined, which the check then rejects.
  const names: unknown[] = Array.isArray(inputType) ? Array.from(inputType) : [undefined];
  if (names.length === 0 || !names.every((name) => typeof name === 'string')) {
    throw invalid('Expected inputType to be a type name or a non-empty array of type names');
  }
  return Object.freeze(names.filter((name) => typeof name === 'string'));
}

/** The `lenient` option, with only the relaxations that exist. */
function checkLenient(lenient: LenientOptions | undefined): LenientOptions | undefined {
  if (lenient === undefined) return undefined;
  checkOptions(lenient, LENIENT_OPTION_KEYS, 'lenient');
  const choiceSuffix = own(lenient, 'choiceSuffix');
  if (choiceSuffix !== undefined && typeof choiceSuffix !== 'boolean') {
    throw invalid('Expected lenient.choiceSuffix to be a boolean');
  }
  return choiceSuffix === undefined ? {} : { choiceSuffix };
}

/** The `units` option, guarded at the host boundary. */
function unitsOption(units: UnitSystem | undefined): { readonly units?: UnitSystem } {
  if (units === undefined) return {};
  if (
    typeof units !== 'object' ||
    units === null ||
    typeof units.parse !== 'function' ||
    typeof units.convert !== 'function' ||
    typeof units.multiply !== 'function' ||
    typeof units.divide !== 'function' ||
    (units.compare !== undefined && typeof units.compare !== 'function')
  ) {
    throw invalid('Expected units to implement the synchronous UnitSystem contract');
  }
  // UnitSystem is synchronous by contract. Guard the host boundary for JavaScript callers too.
  const synchronousUnits: UnitSystem = {
    parse: (unit) => requireSync(units.parse(unit)),
    convert: (value, from, to, options) => requireSync(units.convert(value, from, to, options)),
    multiply: (a, b) => requireSync(units.multiply(a, b)),
    divide: (a, b) => requireSync(units.divide(a, b)),
    ...(units.compare === undefined
      ? {}
      : {
          compare: (a, from, b, to) => requireSync(units.compare?.(a, from, b, to)),
        }),
  };
  return { units: synchronousUnits };
}

function evaluateOptions(options: EvaluateOptions): InternalEvaluateOptions {
  const variables = own(options, 'variables');
  const resource = own(options, 'resource');
  const rootResource = own(options, 'rootResource');
  const timezoneOffset = own(options, 'timezoneOffset');
  const output = own(options, 'output');
  if (output !== undefined && output !== 'plain' && output !== 'typed') {
    throw invalid('Expected output to be plain or typed');
  }
  const decimalOutput = own(options, 'decimalOutput');
  if (decimalOutput !== undefined && decimalOutput !== 'number' && decimalOutput !== 'string') {
    throw invalid('Expected decimalOutput to be number or string');
  }
  if (output === 'typed' && decimalOutput !== undefined) {
    // Typed Decimals are exact; a rendering option there would only mislead.
    throw invalid('The decimalOutput option applies to plain output only, not to output: typed');
  }
  // The internal API checks the signal, the concurrency and each hook and limit value.
  const hooks = checkHooks(own(options, 'hooks'));
  const signal = own(options, 'signal');
  const concurrency = own(options, 'concurrency');
  const now = checkNow(own(options, 'now'));
  const limits = checkLimits(own(options, 'limits'));
  return {
    output: output ?? 'plain',
    ...(variables === undefined ? {} : { variables }),
    ...(resource === undefined ? {} : { resource }),
    ...(rootResource === undefined ? {} : { rootResource }),
    ...(timezoneOffset === undefined ? {} : { timezoneOffset }),
    ...(decimalOutput === undefined ? {} : { decimalOutput }),
    ...(hooks === undefined ? {} : { hooks }),
    ...(signal === undefined ? {} : { signal }),
    ...(concurrency === undefined ? {} : { concurrency }),
    ...(now === undefined ? {} : { now }),
    ...(limits === undefined ? {} : { limits }),
  };
}

/**
 * The `hooks` option: an object whose own properties are hooks, so a misspelled or future hook is
 * rejected rather than ignored. It is passed on as it is: the internal API checks that each hook
 * is a function and calls it with the host's object as `this`, and a hook may be inherited, as a
 * method of a class. `terminology` is a provider like `units`, checked for its two members there.
 */
function checkHooks(hooks: EvaluationHooks | undefined): EvaluationHooks | undefined {
  if (hooks === undefined) return undefined;
  checkOptions(hooks, HOOK_KEYS, 'hooks');
  return hooks;
}

/**
 * The `now` option. A `Date`, from any realm, is copied, so a change to it after the call cannot
 * reach an evaluation that has started, and an invalid one is rejected before evaluation. The
 * result of a function is checked the same way, when the evaluation first needs the time; the
 * internal API calls it at most once per evaluation.
 */
function checkNow(now: Date | (() => Date) | undefined): Date | (() => Date) | undefined {
  if (now === undefined) return undefined;
  if (typeof now === 'function') {
    return () => validDate(now(), 'Expected the now option to return a valid Date');
  }
  return validDate(
    now,
    'Expected the now option to be a valid Date or a function that returns one',
  );
}

/**
 * A copy of `value` when it is a valid `Date`. `Date.prototype.getTime()` reads the date of any
 * realm's `Date` and throws a `TypeError` for anything else, where `instanceof` would miss a
 * `Date` from an iframe or `node:vm`.
 */
function validDate(value: unknown, message: string): Date {
  let time: number;
  try {
    time = Date.prototype.getTime.call(value);
  } catch {
    throw invalid(message);
  }
  if (Number.isNaN(time)) {
    throw invalid(message);
  }
  return new Date(time);
}

/** The `limits` option, with only the limits that exist; the internal API checks their values. */
function checkLimits(limits: EvaluationLimits | undefined): EvaluationLimits | undefined {
  if (limits === undefined) return undefined;
  checkOptions(limits, LIMIT_KEYS, 'limits');
  const maxRepeatItems = own(limits, 'maxRepeatItems');
  const maxCollectionSize = own(limits, 'maxCollectionSize');
  const maxStringLength = own(limits, 'maxStringLength');
  return {
    ...(maxRepeatItems === undefined ? {} : { maxRepeatItems }),
    ...(maxCollectionSize === undefined ? {} : { maxCollectionSize }),
    ...(maxStringLength === undefined ? {} : { maxStringLength }),
  };
}

function invalid(message: string): FhirPathEvaluationError {
  return new FhirPathEvaluationError('eval/invalid-argument', message);
}
