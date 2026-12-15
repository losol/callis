/**
 * The adapter that `pnpm conformance` and `pnpm test:conformance` use: the public API of
 * `@callis/core` ([T0038e](../../../docs/tasks/T0038e-public-conformance-adapter.md)), so the
 * reports measure what a host gets. Each suite file is evaluated with the generated model of its
 * FHIR version, the full UCUM unit system of `@callis/ucum`, the fake host hooks of
 * `fake-hooks.ts` (T0021), inputs from the lossless `parseJson()` and typed output, with static
 * analysis of every expression against the type of its input (T0024), as the HL7 Java runner
 * checks every test. See `tools/conformance/README.md` for the contract.
 *
 * It imports `@callis/core` by its name, which the runner resolves to core's source
 * (`core-source.ts`), so only what the package exports is in reach. The one exception is
 * `compileUnchecked()`, for the tests with `skipStaticCheck="true"`
 * ([#217](https://github.com/losol/callis/issues/217)): the public API always runs static analysis.
 */
import {
  analyze,
  type CompileOptions,
  compile,
  DateTimeValue,
  DateValue,
  Decimal,
  type ErrorCode,
  type EvaluationHooks,
  type ExpressionNode,
  evaluateAsync,
  FhirPathEvaluationError,
  type FhirPathNode,
  FhirPathSemanticError,
  FhirPathSyntaxError,
  type FhirPathValue,
  type FunctionCallNode,
  isFhirPathNode,
  type ModelProvider,
  parse,
  parseJson,
  Quantity,
  type SystemTypeName,
  TimeValue,
} from '@callis/core';
import { compileUnchecked } from '../../../packages/core/src/api/compile.ts';
import { r4 } from '../../../packages/fhir-r4/src/index.ts';
import { r5 } from '../../../packages/fhir-r5/src/index.ts';
import { ucum } from '../../../packages/ucum/src/index.ts';
import type {
  ClassifiedError,
  EvaluationOptions,
  EvaluatorAdapter,
  ResultItem,
} from './adapter.ts';
import { fakeHooks } from './fake-hooks.ts';
import { NotImplementedError } from './stub-adapter.ts';
import type { SuiteId } from './suite.ts';

/**
 * Functions of the spec that later tasks implement, with the task. A test that calls one of them
 * before it exists is "not implemented", not an unknown function: otherwise a test that expects a
 * semantic error would pass for the wrong reason, and fail again once the function exists.
 */
const PLANNED_FUNCTIONS: Readonly<Record<string, string>> = {
  ...tasks('T0041', 'empty all allTrue anyTrue allFalse anyFalse subsetOf supersetOf'),
  ...tasks('T0041', 'distinct isDistinct'),
  ...tasks('T0042', 'select repeat ofType'),
  ...tasks('T0044', 'single first'),
  ...tasks('T0013', 'last tail skip take intersect exclude union combine'),
  ...tasks('T0014', 'iif toBoolean convertsToBoolean toInteger convertsToInteger toDecimal'),
  ...tasks('T0014', 'convertsToDecimal toDate convertsToDate toDateTime convertsToDateTime'),
  ...tasks('T0014', 'toTime convertsToTime toString convertsToString toQuantity'),
  ...tasks('T0014', 'convertsToQuantity'),
  ...tasks('T0015', 'indexOf substring startsWith endsWith contains upper lower replace'),
  ...tasks('T0015', 'matches replaceMatches length toChars'),
  ...tasks('T0016', 'abs ceiling exp floor ln log power round sqrt truncate'),
  ...tasks('T0017', 'children descendants trace now timeOfDay today'),
  ...tasks('T0020', 'extension hasValue getValue resolve'),
  ...tasks('T0026', 'aggregate sum min max avg defineVariable'),
  ...tasks('T0027', 'sort coalesce repeatAll pathname'),
  ...tasks('T0028', 'toLong convertsToLong'),
  ...tasks('T0029', 'lastIndexOf matchesFull encode decode escape unescape trim split join'),
  ...tasks('T0030', 'lowBoundary highBoundary precision comparable yearOf monthOf dayOf'),
  ...tasks('T0030', 'hourOf minuteOf secondOf millisecondOf timezoneOffsetOf dateOf timeOf'),
  ...tasks('T0030', 'duration difference'),
  ...tasks('T0031', 'type'),
  ...tasks('T0032', 'elementDefinition slice checkModifiers'),
};

/**
 * Environment variables that later tasks define, with the task. An `eval/undefined-variable` error
 * for one of them is "not implemented".
 */
const PLANNED_VARIABLES: Readonly<Record<string, string>> = tasks(
  'T0032',
  'terminologies server factory',
);

/**
 * The functions of the terminology service
 * ([R5 §2.1.9.3](https://hl7.org/fhir/R5/fhirpath.html#txapi)), which are only called on
 * `%terminologies`. They are planned with that variable and not by name alone: a call of the same
 * name on anything else, or of another name on the variable, is an unknown function
 * ([#134](https://github.com/losol/callis/issues/134)).
 */
const TERMINOLOGY_FUNCTIONS: ReadonlySet<string> = new Set([
  'expand',
  'lookup',
  'validateVS',
  'validateCS',
  'subsumes',
  'translate',
]);

function tasks(task: string, names: string): Record<string, string> {
  return Object.fromEntries(names.split(' ').map((name) => [name, task]));
}

/**
 * The planned names that the engine does not have yet, with their task: those for which the
 * public `analyze()` reports `code` on an expression that uses the name. A name leaves the map
 * once its task adds it, without a change here.
 */
function missing(
  planned: Readonly<Record<string, string>>,
  expressionFor: (name: string) => string,
  code: ErrorCode,
): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(planned).filter(([name]) =>
      // An empty `knownVariables` makes analysis report every variable the engine does not define.
      analyze(expressionFor(name), { knownVariables: [] }).diagnostics.some(
        (diagnostic) => diagnostic.code === code,
      ),
    ),
  );
}

const MISSING_FUNCTIONS = missing(
  PLANNED_FUNCTIONS,
  (name) => `${name}()`,
  'semantic/unknown-function',
);

const MISSING_VARIABLES = missing(
  PLANNED_VARIABLES,
  (name) => `%${name}`,
  'semantic/undefined-variable',
);

/** The generated model of each suite file ([ADR-0008](../../../docs/adr/0008-model-provider.md)). */
const MODELS: Readonly<Record<SuiteId, ModelProvider>> = { r4, r5 };

/** The fake hooks for each suite file, with its model. */
const HOOKS: Readonly<Record<SuiteId, EvaluationHooks>> = {
  r4: fakeHooks(r4),
  r5: fakeHooks(r5),
};

/** The hooks the adapter evaluates a suite's tests with, for tests that evaluate as it does. */
export function hooksFor(suite: SuiteId): EvaluationHooks {
  return HOOKS[suite];
}

/**
 * The options of every compile() for a test: UCUM units for the suite's quantities, the model of
 * the suite's FHIR version, and the choice-type suffix only for `mode="lenient/polymorphics"`
 * ([ADR-0012](../../../docs/adr/0012-evaluation-defaults.md)).
 */
export function compileOptionsFor(options: EvaluationOptions): CompileOptions {
  return {
    units: ucum,
    model: MODELS[options.fhirVersion],
    lenient: { choiceSuffix: options.lenientChoiceSuffix },
  };
}

/**
 * The options for the test's expression itself: the ones above, strict mode for
 * `mode="strict"`, and the type of the focus for static analysis, as the HL7 Java runner checks
 * every test ([T0024](../../../docs/tasks/T0024-static-analysis.md)): the test's `contextType`
 * when it has one, else the model type of the node the `context` selected, else the resource
 * type of the input. The context expression itself is compiled without them.
 */
export function expressionOptionsFor(
  options: EvaluationOptions,
  focus: unknown,
  hasContext: boolean,
): CompileOptions {
  const model = MODELS[options.fhirVersion];
  let inputType: string | readonly string[] | undefined;
  if (options.contextTypes.length > 0) {
    inputType = options.contextTypes;
  } else if (hasContext) {
    inputType = isFhirPathNode(focus) ? focus.type?.name : undefined;
  } else if (typeof focus === 'object' && focus !== null && !Array.isArray(focus)) {
    inputType = model.getRootType(focus)?.name;
  }
  return {
    ...compileOptionsFor(options),
    ...(inputType === undefined ? {} : { inputType }),
    strict: options.strict,
  };
}

/**
 * Throws {@link NotImplementedError} when the expression calls a function of the spec that the
 * engine does not have yet. A syntax error is left to `compile()`.
 */
function checkImplemented(expression: string): void {
  for (const node of nodesOf(expression)) {
    if (node.kind !== 'FunctionCall') {
      continue;
    }
    const task = MISSING_FUNCTIONS.get(node.name) ?? missingServiceTask(node);
    if (task !== undefined) {
      throw new NotImplementedError(`${node.name}() comes with ${task}`);
    }
  }
}

/** The task of a terminology service call, while `%terminologies` is not defined. */
function missingServiceTask(call: FunctionCallNode): string | undefined {
  return call.target?.kind === 'Variable' &&
    call.target.name === 'terminologies' &&
    TERMINOLOGY_FUNCTIONS.has(call.name)
    ? MISSING_VARIABLES.get('terminologies')
    : undefined;
}

/**
 * Every node of the parsed expression, without recursion, so a very deep expression cannot
 * overflow the stack here. Empty when the expression does not parse; `compile()` reports that.
 */
function nodesOf(expression: string): ExpressionNode[] {
  let root: ExpressionNode;
  try {
    root = parse(expression);
  } catch {
    return [];
  }
  const nodes: ExpressionNode[] = [];
  const pending = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    nodes.push(node);
    // A syntax tree is plain data, so its sub-expressions are the property values, or the items of
    // the `args`, that are nodes themselves.
    pending.push(...Object.values(node).flat().filter(isExpressionNode));
  }
  return nodes;
}

/** Whether a property value of a syntax tree node is a sub-expression, not a span, name or type. */
function isExpressionNode(value: unknown): value is ExpressionNode {
  return (
    typeof value === 'object' && value !== null && 'kind' in value && value.kind !== 'TypeSpecifier'
  );
}

/**
 * Evaluates an expression of a test to typed values. The public `compile()` always runs static
 * analysis, so a test with `skipStaticCheck="true"` needs the internal `compileUnchecked()`, which
 * leaves every check to the evaluation.
 */
async function evaluateTyped(
  input: unknown,
  expression: string,
  compileOptions: CompileOptions,
  options: EvaluationOptions,
): Promise<readonly unknown[]> {
  const evaluateOptions = { output: 'typed', hooks: HOOKS[options.fhirVersion] } as const;
  return options.skipStaticCheck
    ? compileUnchecked(expression, compileOptions).evaluateAsync(input, evaluateOptions)
    : evaluateAsync(input, compile(expression, compileOptions), evaluateOptions);
}

export const engineAdapter: EvaluatorAdapter = {
  name: '@callis/core (public API)',
  // The converted inputs keep the precision of decimals (T0023); so does the evaluation.
  parseInput: parseJson,
  async evaluate(input, expression, options): Promise<readonly unknown[]> {
    checkImplemented(expression);
    let focus = input;
    if (options.context !== undefined) {
      checkImplemented(options.context);
      const selected = await evaluateTyped(
        input,
        options.context,
        compileOptionsFor(options),
        options,
      );
      if (selected.length !== 1) {
        throw new Error(`the context ${options.context} selected ${selected.length} items, not 1`);
      }
      // The selected node keeps its parent chain, so %resource and %rootResource are still the
      // resources of the whole input (docs/tasks/T0020-fhir-functions.md).
      focus = selected[0];
    }
    const compileOptions = expressionOptionsFor(options, focus, options.context !== undefined);
    return evaluateTyped(focus, expression, compileOptions, options);
  },
  describeValue(value: unknown): ResultItem {
    return describeItem(value as FhirPathValue);
  },
  classifyError(error: unknown): ClassifiedError {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof NotImplementedError) {
      return { kind: 'not-implemented', code: undefined, message };
    }
    if (error instanceof FhirPathSyntaxError) {
      return { kind: 'syntax', code: error.code, message };
    }
    if (error instanceof FhirPathSemanticError) {
      return { kind: 'semantic', code: error.code, message };
    }
    if (error instanceof FhirPathEvaluationError) {
      // A variable that a later task adds.
      const missing = isPlannedVariable(error);
      return { kind: missing ? 'not-implemented' : 'execution', code: error.code, message };
    }
    return { kind: 'other', code: undefined, message };
  },
};

/**
 * Whether the error is for an undefined variable that a later task defines, such as `%server`.
 * The variable is the node of the parsed expression with the error's span, so its name is
 * decoded (`` %`\u0073erver` ``) and grouping (`(%server)`) does not matter.
 */
function isPlannedVariable(error: FhirPathEvaluationError): boolean {
  const { span, expression } = error;
  if (error.code !== 'eval/undefined-variable' || span === undefined || expression === undefined) {
    return false;
  }
  return nodesOf(expression).some(
    (node) =>
      node.kind === 'Variable' &&
      node.span.start === span.start &&
      node.span.end === span.end &&
      MISSING_VARIABLES.has(node.name),
  );
}

/**
 * One result item for comparison. A typed node is described by its model type (`FHIR.code`), with
 * its System value as text when it has one. An untyped node, from data the model does not know,
 * is described by the System type of its JSON value; an object has no type the suite names.
 */
function describeItem(item: FhirPathValue): ResultItem {
  if (!isFhirPathNode(item)) {
    return describeSystemValue(item);
  }
  // A resource or complex value is its own System value: only its type is compared.
  const value = item.systemValue();
  const described =
    value === undefined || isFhirPathNode(value) ? undefined : describeSystemValue(value);
  if (item.type !== undefined) {
    return { ...described, type: `${item.type.namespace}.${item.type.name}` };
  }
  return described ?? { type: value === undefined ? 'System.Any' : 'Object' };
}

function describeSystemValue(value: Exclude<FhirPathValue, FhirPathNode>): ResultItem {
  const name = systemTypeName(value);
  if (name === undefined) {
    return { type: 'Object' };
  }
  const type = `System.${name}`;
  return value instanceof Quantity
    ? { type, value: value.value.toString(), unit: value.unit }
    : { type, value: String(value) };
}

/** The System type of a typed value; undefined for a kind that a later version adds. */
function systemTypeName(value: Exclude<FhirPathValue, FhirPathNode>): SystemTypeName | undefined {
  if (typeof value === 'boolean') return 'Boolean';
  if (typeof value === 'string') return 'String';
  if (typeof value === 'number') return 'Integer';
  if (typeof value === 'bigint') return 'Long';
  if (value instanceof Decimal) return 'Decimal';
  if (value instanceof DateValue) return 'Date';
  if (value instanceof DateTimeValue) return 'DateTime';
  if (value instanceof TimeValue) return 'Time';
  if (value instanceof Quantity) return 'Quantity';
  return undefined;
}
