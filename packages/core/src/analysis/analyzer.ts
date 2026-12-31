/**
 * Static analysis: type and cardinality inference over the AST, and the diagnostics it yields
 * ([T0024](https://github.com/losol/callis/blob/main/docs/tasks/T0024-static-analysis.md)).
 *
 * The analyzer walks the tree once, with the registry, the model and the input type that the
 * compile options give, and infers what each node evaluates to ({@link Inferred}). It never
 * changes the AST and never evaluates anything. It reports:
 *
 * - always: an unknown function, a wrong number of arguments, a type argument that is not a type
 *   name, `$total` outside `aggregate()`, and an input or argument whose every possible type a
 *   function rejects (`'a'.abs()`, `toString()` on a complex value);
 * - as a warning, an operator whose operands it never accepts (`1 + 'a'`), which raises
 *   `eval/type-mismatch` when evaluated: the HL7 test suite expects an execution error there and
 *   a semantic error for a function, as the HL7 Java engine gives
 *   ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#function-types-are-checked-statically-operator-types-when-evaluated));
 * - with a model: an element the type does not have (with a hint for a choice element written
 *   with its type suffix), a leading type name that does not match the input, and the types of
 *   `is`, `as` and `ofType()` that do not resolve, as warnings
 *   ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#unresolved-type-specifiers-are-execution-errors));
 * - in strict mode ([N1 §11](https://hl7.org/fhirpath/N1/#type-safety-and-strict-evaluation)):
 *   the operator warnings as errors, a value that may repeat where one item is expected, a value
 *   that is not a Boolean where one is expected, equality between a single item and a collection
 *   or between types that are never equal, and an order-dependent operation on `children()` or
 *   `descendants()` ([N1 §3.1](https://hl7.org/fhirpath/N1/#collections));
 * - with the names of the host's variables (`knownVariables`): a `%name` that is neither one of
 *   them nor an environment variable, which evaluation would reject as undefined;
 * - a warning when date/time arithmetic ignores part of a quantity written in the expression
 *   ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#fractions-in-datetime-arithmetic)).
 *
 * Every check fires only when every possible type is wrong, and never on a value whose type is
 * unknown, so analysis without a model never rejects a valid expression.
 */
import { assertNever } from '../errors/assert-never.ts';
import type { Diagnostic } from '../errors/diagnostic.ts';
import type { SemanticErrorCode } from '../errors/error-codes.ts';
import { FhirPathEvaluationError } from '../errors/fhirpath-error.ts';
import { combineFunction, unionFunction } from '../functions/combining.ts';
import { iifFunction } from '../functions/conversion.ts';
import {
  arityOf,
  type FunctionDefinition,
  paramAt,
  type TypeExpectation,
} from '../functions/define.ts';
import { ofTypeFunction, repeatFunction, selectFunction } from '../functions/filtering.ts';
import { notFunction } from '../functions/logic.ts';
import { describeArity, type FunctionRegistry } from '../functions/registry.ts';
import { asFunction, isFunction } from '../functions/types.ts';
import { LineTable } from '../lexer/line-table.ts';
import type { ModelProvider, ModelTypeInfo } from '../model/model-provider.ts';
import type {
  AstNode,
  BinaryNode,
  ExpressionNode,
  FunctionCallNode,
  IndexerNode,
  LiteralNode,
  TypeOperationNode,
  UnaryNode,
  VariableNode,
} from '../parser/ast.ts';
import { findChoiceBySuffix } from '../runtime/navigation.ts';
import { resolveTypeTarget, type TypeTarget } from '../runtime/type-target.ts';
import { isSystemType, SYSTEM_TYPES } from '../types/system-types.ts';
import { type TypeSpecifier, typeSpecifierFromIdentifiers } from '../types/type-specifier.ts';
import { isOfType } from '../types/type-test.ts';
import { isFractionIgnored } from '../values/datetime/arithmetic.ts';
import { parseTemporalLiteral } from '../values/datetime/parse.ts';
import type { Precision } from '../values/datetime/precision.ts';
import { Decimal } from '../values/decimal/decimal.ts';
import { type CalendarUnit, timeUnitMagnitude } from '../values/quantity/calendar-units.ts';
import {
  type AnalysisType,
  type Cardinality,
  describeExpectation,
  describeTypes,
  fitsExpectation,
  hasKnownTypes,
  type Inferred,
  isNothing,
  type NarrowingRule,
  NOTHING,
  narrowTo,
  singleOf,
  someFits,
  type TypeSet,
  typeSetOf,
  UNKNOWN,
  unionTypes,
  valueTypesOf,
  withArticle,
} from './inferred-type.ts';
import {
  type ArithmeticOperator,
  arithmeticResult,
  isComparable,
  isTemporalKind,
  kindsOf,
  somePair,
  VALUE_KINDS,
  type ValueKind,
} from './operators.ts';
import {
  bothGuards,
  eitherGuard,
  type Guard,
  lambdaScope,
  NO_GUARD,
  narrowByKey,
  negateGuard,
  pathKey,
  rootScope,
  type Scope,
  withConstraints,
} from './scope.ts';

/** What the analyzer needs besides the AST. */
export interface AnalysisOptions {
  /** The expression text, for the spans of the diagnostics. */
  readonly expression: string;
  /** The functions calls are resolved against. */
  readonly registry: FunctionRegistry;
  /** The model, if any. Without one, only System types are known. */
  readonly model: ModelProvider | undefined;
  /**
   * The type of the input, by name in the model namespace, or the types it may have. Undefined
   * when it is unknown; an empty list means the same.
   */
  readonly inputType: string | readonly string[] | undefined;
  /** Whether to report the unsafe uses of N1 §11 as errors. */
  readonly strict: boolean;
  /** Whether a choice element may be written with its type suffix (`lenient.choiceSuffix`). */
  readonly lenientChoiceSuffix: boolean;
  /**
   * Whether `%name` is defined, when the variables are known when the expression is compiled
   * (the `knownVariables` compile option). Without it, a variable is checked when it is evaluated.
   */
  readonly isDefinedVariable?: ((name: string) => boolean) | undefined;
}

/** What analysis found. */
export interface AnalysisOutcome {
  /** The problems, in source order; those about the options first. */
  readonly diagnostics: readonly Diagnostic[];
  /** What the expression evaluates to. */
  readonly result: Inferred;
}

/** Analyzes a parsed expression. The caller has checked the nesting depth of a hand-made tree. */
export function analyzeExpression(node: ExpressionNode, options: AnalysisOptions): AnalysisOutcome {
  const diagnostics = new DiagnosticList(options.expression);
  const input = resolveInputType(options, diagnostics);
  const analyzer = new Analyzer(options, input, diagnostics);
  const result = analyzer.infer(node, rootScope(input));
  return { diagnostics: diagnostics.sorted(), result };
}

/** The input as the options describe it: its type or types, one item. */
function resolveInputType(options: AnalysisOptions, diagnostics: DiagnosticList): Inferred {
  const { inputType, model } = options;
  const names = inputType === undefined || typeof inputType === 'string' ? [inputType] : inputType;
  const types: ModelTypeInfo[] = [];
  let unknown = false;
  for (const name of names) {
    if (name === undefined) {
      return UNKNOWN;
    }
    const type = model?.getType(name);
    if (type === undefined) {
      diagnostics.add(
        'error',
        'semantic/unknown-type',
        `The input type ${name} is not defined in the model`,
      );
      unknown = true;
    } else {
      types.push(type);
    }
  }
  if (types.length === 0) {
    return UNKNOWN;
  }
  return { types: unknown ? undefined : typeSetOf(types), cardinality: 'single', ordered: true };
}

/** The diagnostics of one analysis, with their spans. */
class DiagnosticList {
  readonly #lines: LineTable;
  readonly #items: Diagnostic[] = [];

  constructor(expression: string) {
    this.#lines = new LineTable(expression);
  }

  add(
    severity: Diagnostic['severity'],
    code: SemanticErrorCode,
    message: string,
    node?: AstNode,
    hint?: string,
  ): void {
    this.#items.push({
      severity,
      code,
      message,
      ...(node === undefined ? {} : { span: this.#lines.span(node.span.start, node.span.end) }),
      ...(hint === undefined ? {} : { hint }),
    });
  }

  /** In source order; a diagnostic without a span, about the options, comes first. */
  sorted(): readonly Diagnostic[] {
    return [...this.#items].sort((a, b) => (a.span?.start ?? -1) - (b.span?.start ?? -1));
  }
}

/** A single Boolean, as the logical operators and the criteria of `where()` take it. */
const BOOLEAN: TypeExpectation = { type: 'Boolean', singleton: true };
/** The index of the indexer. */
const INDEX: TypeExpectation = { type: 'Integer', singleton: true };
/** The operand of the polarity operators. */
const POLARITY: TypeExpectation = { type: ['Decimal', 'Quantity'], singleton: true };
/**
 * The most passes over a `repeat()` projection to find the types its focus may have. Each pass
 * adds a type or ends the walk, so a model's types bound it; a walk still going is unknown.
 */
const MAX_REPEAT_STEPS = 32;
/**
 * The node visits that the silent passes of every `repeat()` of one analysis may make together.
 * Each `repeat()` analyzes its projection once more per pass, and a `repeat()` inside another
 * is analyzed by each of its passes, so nested calls multiply the work; past the budget, a
 * projection's focus is unknown, which never rejects an expression, and the reporting passes
 * alone remain, one per `repeat()`.
 */
const SILENT_VISIT_BUDGET = 20_000;

/** The silent visits left to one analysis, shared by its analyzers. */
interface VisitBudget {
  remaining: number;
}

class Analyzer {
  readonly #registry: FunctionRegistry;
  readonly #model: ModelProvider | undefined;
  readonly #strict: boolean;
  readonly #lenientChoiceSuffix: boolean;
  readonly #input: Inferred;
  readonly #diagnostics: DiagnosticList;
  readonly #options: AnalysisOptions;
  readonly #budget: VisitBudget;
  /** Whether this analyzer only finds types, for `#reachableTypes()`, and reports nothing. */
  readonly #silent: boolean;

  constructor(
    options: AnalysisOptions,
    input: Inferred,
    diagnostics: DiagnosticList,
    budget: VisitBudget = { remaining: SILENT_VISIT_BUDGET },
    silent = false,
  ) {
    this.#options = options;
    this.#budget = budget;
    this.#silent = silent;
    this.#registry = options.registry;
    this.#model = options.model;
    this.#strict = options.strict;
    this.#lenientChoiceSuffix = options.lenientChoiceSuffix;
    this.#input = input;
    this.#diagnostics = diagnostics;
  }

  /**
   * What a node evaluates to in a scope, after the type guards in force on its path. A value
   * that can have no item, because a guard, `as` or `ofType()` ruled every type out, is
   * {@link NOTHING} whatever was inferred about its cardinality.
   */
  infer(node: ExpressionNode, scope: Scope): Inferred {
    if (this.#silent) {
      this.#budget.remaining--;
    }
    const inferred = this.#inferNode(node, scope);
    const key = pathKey(node);
    return nothingOr(key === undefined ? inferred : narrowByKey(scope, key, inferred, this.#model));
  }

  #report(
    severity: Diagnostic['severity'],
    code: SemanticErrorCode,
    message: string,
    node: AstNode,
    hint?: string,
  ): void {
    this.#diagnostics.add(severity, code, message, node, hint);
  }

  /** The focus of a scope, after the guards on `$this`. */
  #focusOf(scope: Scope): Inferred {
    return nothingOr(narrowByKey(scope, '$this', scope.focus, this.#model));
  }

  #inferNode(node: ExpressionNode, scope: Scope): Inferred {
    switch (node.kind) {
      case 'Literal':
        return inferLiteral(node);
      case 'Identifier':
        return this.#inferIdentifier(node.name, scope, node);
      case 'Member':
        return this.#navigate(this.infer(node.target, scope), node.name, node);
      case 'FunctionCall':
        return this.#inferCall(node, scope);
      case 'Indexer':
        return this.#inferIndexer(
          node,
          this.infer(node.target, scope),
          this.infer(node.index, scope),
        );
      case 'Unary':
        return this.#inferUnary(node, this.infer(node.operand, scope));
      case 'Binary':
        return this.#inferOperands(node, scope);
      case 'TypeOperation':
        return this.#inferTypeOperation(node, this.infer(node.operand, scope));
      case 'Variable':
        return this.#inferVariable(node);
      case 'This':
        // `name.$this` evaluates `name` for its errors and is then `$this` (spec notes).
        if (node.target !== null) {
          this.infer(node.target, scope);
        }
        return this.#focusOf(scope);
      case 'Index':
        if (node.target !== null) {
          this.infer(node.target, scope);
        }
        return singleOf('Integer');
      case 'Total':
        if (node.target !== null) {
          this.infer(node.target, scope);
        }
        // N1 §7: $total is the accumulator of aggregate(), which is phase 2 (T0026).
        this.#report(
          'error',
          'semantic/undefined-variable',
          '$total is only defined inside aggregate()',
          node,
        );
        return UNKNOWN;
      default:
        return assertNever(node, 'expression node');
    }
  }

  /**
   * `%context` is the input. The values of the other variables are known only when they are
   * evaluated, but with the `knownVariables` option their names are known now: an undefined one
   * is the error that evaluation would raise ([N1 §9](https://hl7.org/fhirpath/N1/#environment-variables)).
   */
  #inferVariable(node: VariableNode): Inferred {
    if (node.name === 'context') {
      return this.#input;
    }
    const isDefined = this.#options.isDefinedVariable;
    if (isDefined !== undefined && !isDefined(node.name)) {
      this.#report(
        'error',
        'semantic/undefined-variable',
        `The variable %${node.name} is not defined: it is neither in knownVariables nor an environment variable`,
        node,
      );
    }
    return UNKNOWN;
  }

  /**
   * An identifier at the start of a path. With a model, a resource, complex or backbone type
   * name selects the focus items of that type ([T0018: navigation rules](https://github.com/losol/callis/blob/main/docs/tasks/T0018-model-aware-evaluation.md#navigation-rules));
   * a primitive type name and any other name are element names.
   */
  #inferIdentifier(name: string, scope: Scope, node: AstNode): Inferred {
    const focus = this.#focusOf(scope);
    const model = this.#model;
    if (model !== undefined) {
      const type = model.getType(name);
      if (type !== undefined && type.kind !== 'primitive') {
        return this.#selectType(focus, type, node);
      }
    }
    return this.#navigate(focus, name, node);
  }

  /** The focus items of a type: those whose type is the type or one of its subtypes. */
  #selectType(focus: Inferred, type: ModelTypeInfo, node: AstNode): Inferred {
    if (focus.types === undefined) {
      return { types: [type], cardinality: focus.cardinality, ordered: focus.ordered };
    }
    const model = this.#model;
    const matches: AnalysisType[] = [];
    for (const candidate of focus.types) {
      if (isOfType(candidate, type, model)) {
        matches.push(candidate);
      } else if (isOfType(type, candidate, model)) {
        // An abstract type such as Resource: the item may be of the named subtype.
        matches.push(type);
      }
    }
    if (matches.length === 0 && focus.types.length > 0) {
      this.#report(
        'error',
        'semantic/type-mismatch',
        `${type.name} does not match the input, which is ${withArticle(describeTypes(focus.types))}`,
        node,
      );
    }
    return { types: typeSetOf(matches), cardinality: focus.cardinality, ordered: focus.ordered };
  }

  /**
   * The element `name` of the input: with a model, what `ModelProvider.getElement()` says for
   * each possible type, as `navigateMember()` does at runtime. An element that no possible type
   * has is an error, unless a type is abstract, whose subtypes may have it, or the types are
   * unknown. A System value has no elements. Without a model, a name such as `Quantity` resolves
   * to the System type although the expression may be written for a model, where it is a complex
   * type with elements, so nothing is known about the elements there (`testPolymorphismAsA`).
   */
  #navigate(input: Inferred, name: string, node: AstNode): Inferred {
    const model = this.#model;
    // Every item of a collection may have the member, so the members form one whatever the
    // types are; of one item of unknown type, nothing is known.
    const cardinality = input.cardinality === 'collection' ? 'collection' : 'unknown';
    if (input.types === undefined || model === undefined) {
      return { types: undefined, cardinality, ordered: input.ordered };
    }
    const found: (AnalysisType | undefined)[] = [];
    const missing: AnalysisType[] = [];
    let unknown = false;
    let repeats = false;
    for (const type of input.types) {
      if (isSystemType(type)) {
        missing.push(type);
        continue;
      }
      const element = model.getElement(type, name);
      if (element !== undefined) {
        for (const typeName of element.typeNames) {
          found.push(model.getType(typeName));
        }
        repeats ||= element.isArray;
        continue;
      }
      if (this.#lenientChoiceSuffix) {
        const choice = findChoiceBySuffix(model, type, name);
        if (choice !== undefined) {
          found.push(model.getType(choice.typeName));
          continue;
        }
      }
      if (type.isAbstract) {
        unknown = true;
        continue;
      }
      missing.push(type);
    }
    if (found.length === 0 && !unknown) {
      if (missing.length > 0) {
        this.#reportUnknownElement(missing, name, node);
      }
      return { types: [], cardinality: 'single', ordered: input.ordered };
    }
    return {
      types: unknown ? undefined : typeSetOf(found),
      cardinality: repeats ? 'collection' : unknown ? cardinality : input.cardinality,
      ordered: input.ordered,
    };
  }

  /**
   * `Observation.valueQuantity` names a choice element with its type suffix, which the spec
   * does not allow ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#choice-elements-written-with-a-type-suffix));
   * the hint is the form it allows.
   */
  #reportUnknownElement(types: readonly AnalysisType[], name: string, node: AstNode): void {
    const model = this.#model;
    const subject = describeTypes(types);
    if (model !== undefined) {
      for (const type of types) {
        const choice = isSystemType(type) ? undefined : findChoiceBySuffix(model, type, name);
        if (choice !== undefined) {
          const hint = `${choice.element.name}.ofType(${choice.typeName})`;
          this.#report(
            'error',
            'semantic/unknown-element',
            `${subject} has no element ${name}: ${choice.element.name} is a choice element, which is written without its type; use ${hint}`,
            node,
            hint,
          );
          return;
        }
      }
    }
    this.#report('error', 'semantic/unknown-element', `${subject} has no element ${name}`, node);
  }

  #inferCall(node: FunctionCallNode, scope: Scope): Inferred {
    const input = node.target === null ? this.#focusOf(scope) : this.infer(node.target, scope);
    const definition = this.#checkCall(node, input);
    if (definition === undefined) {
      return UNKNOWN;
    }
    const types =
      definition === repeatFunction ? this.#reachableTypes(node, input, scope) : input.types;
    const scopes = this.#argumentScopes(node, definition, input, types, scope);
    const values: Inferred[] = [];
    // Nested arguments recurse through this method, so it keeps its frame small: a loop with few
    // variables, the rest in methods that return before the next argument (#244).
    for (let index = 0; index < scopes.length; index++) {
      const arg = node.args[index];
      const inner = scopes[index];
      if (arg !== undefined && inner !== undefined) {
        const value = this.infer(arg, inner);
        this.#checkArgument(node, definition, index, value);
        values[index] = value;
      }
    }
    return this.#callResult(node, definition, input, values);
  }

  /** The function of a call, after checking its name, the number of arguments and the input. */
  #checkCall(node: FunctionCallNode, input: Inferred): FunctionDefinition | undefined {
    const { name, args } = node;
    const definition = this.#registry.get(name);
    if (definition === undefined) {
      this.#report(
        'error',
        'semantic/unknown-function',
        `The function ${name}() is not defined`,
        node,
      );
      return undefined;
    }
    const { min, max } = arityOf(definition);
    if (args.length < min || args.length > max) {
      this.#report(
        'error',
        'semantic/wrong-arity',
        `Expected ${describeArity(min, max)} for ${name}(), but found ${args.length}`,
        node,
      );
    }
    this.#checkExpectation(input, definition.input, node, `the input of ${name}()`);
    return definition;
  }

  /** Checks an argument against what its parameter expects. */
  #checkArgument(
    node: FunctionCallNode,
    definition: FunctionDefinition,
    index: number,
    value: Inferred,
  ): void {
    const param = paramAt(definition, index);
    if (param?.expects !== undefined) {
      const what = `the ${param.name} of ${node.name}()`;
      this.#checkExpectation(value, param.expects, node.args[index] ?? node, what);
    }
  }

  /**
   * The scopes of the arguments of a call, or undefined for an argument that is not analyzed: a
   * type name, and one that `iif()` or `repeat()` does not take. The focus of a lambda argument is
   * one input item, of the given types, or the whole input (`iif`), in which case the guards on
   * `$this` carry over when the input is the focus of the call.
   *
   * In `iif(criterion, true-result, otherwise-result)` the criterion is a type guard for the
   * branches, each of which is unreachable when the guard rules every type out
   * ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#type-guards)).
   */
  #argumentScopes(
    node: FunctionCallNode,
    definition: FunctionDefinition,
    input: Inferred,
    types: TypeSet,
    scope: Scope,
  ): (Scope | undefined)[] {
    const { args, target } = node;
    if (definition === iifFunction) {
      const inner = lambdaScope(scope, input, target === null);
      const { whenTrue, whenFalse } = args[0] ? this.#guardOf(args[0], inner) : NO_GUARD;
      return [inner, withConstraints(inner, whenTrue), withConstraints(inner, whenFalse)];
    }
    const scopes: (Scope | undefined)[] = [];
    for (let index = 0; index < args.length; index++) {
      const param = paramAt(definition, index);
      if (param?.kind === 'lambda') {
        scopes.push(
          param.scope === 'input'
            ? lambdaScope(scope, input, target === null)
            : lambdaScope(scope, { types, cardinality: 'single', ordered: true }, false),
        );
      } else {
        scopes.push(param?.kind === 'type' || definition === repeatFunction ? undefined : scope);
      }
    }
    return scopes;
  }

  /**
   * The types the focus of a `repeat()` projection may have. The projection is applied to the
   * input items and then to every new item it gives ([N1 §5.2.4](https://hl7.org/fhirpath/N1/#repeatprojection-expression-collection)),
   * so these are the input types, plus what the projection gives on them, and so on until no new
   * type comes: `Patient.repeat(name | given)` reaches the names, then their given strings. The
   * projection is then analyzed once with all of them, so an element that one reachable type has
   * is not an error.
   *
   * Unknown when the input types are unknown, when the projection gives an unknown type, when the
   * walk does not settle, or when the analysis has spent its {@link SILENT_VISIT_BUDGET}. An
   * analyzer of its own takes the diagnostics of these passes, which the final pass reports.
   */
  #reachableTypes(node: FunctionCallNode, input: Inferred, scope: Scope): TypeSet {
    const projection = node.args[0];
    let types = input.types;
    if (types === undefined || projection === undefined) {
      return undefined;
    }
    const silent = new Analyzer(
      this.#options,
      this.#input,
      new DiagnosticList(this.#options.expression),
      this.#budget,
      true,
    );
    for (let step = 0; step < MAX_REPEAT_STEPS; step++) {
      if (this.#budget.remaining <= 0) {
        return undefined;
      }
      const focus: Inferred = { types, cardinality: 'single', ordered: true };
      const result = silent.infer(projection, lambdaScope(scope, focus, false));
      const next = unionTypes(types, result.types);
      if (next === undefined) {
        return undefined;
      }
      if (next.length === types.length) {
        return types;
      }
      types = next;
    }
    return undefined;
  }

  /** The type argument of a call such as `ofType(FHIR.Patient)`, resolved. */
  #typeTarget(arg: ExpressionNode, name: string): TypeTarget | undefined {
    const specifier = typeSpecifierOf(arg);
    if (specifier === undefined) {
      this.#report(
        'error',
        'semantic/invalid-argument',
        `Expected a type name as the argument of ${name}()`,
        arg,
      );
      return undefined;
    }
    return this.#resolveTarget(specifier, arg);
  }

  /**
   * Resolves a type specifier as the compiler does. A type that does not resolve is a warning:
   * evaluating the operation raises `eval/unknown-type`, and only then
   * ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#unresolved-type-specifiers-are-execution-errors)).
   */
  #resolveTarget(specifier: TypeSpecifier, node: AstNode): TypeTarget {
    const target = resolveTypeTarget(specifier, this.#model);
    if (target.kind === 'unresolved') {
      const text =
        specifier.namespace === undefined
          ? specifier.name
          : `${specifier.namespace}.${specifier.name}`;
      this.#report(
        'warning',
        'semantic/unknown-type',
        `The type ${text} is not defined; evaluating this raises eval/unknown-type`,
        node,
      );
    }
    return target;
  }

  /** What is left of the input after `as`, `ofType()` or a guard with a resolved target. */
  #applyTarget(
    input: Inferred,
    target: TypeTarget | undefined,
    rule: NarrowingRule,
    single: boolean,
  ): Inferred {
    const types =
      target?.kind === 'type' ? narrowTo(input.types, [target.type], this.#model, rule) : undefined;
    return single
      ? { types, cardinality: 'single', ordered: true }
      : { types, cardinality: input.cardinality, ordered: input.ordered };
  }

  /** What a call returns: by the function for the ones whose result depends on their arguments, otherwise by its `returns` hint. */
  #callResult(
    node: FunctionCallNode,
    definition: FunctionDefinition,
    input: Inferred,
    values: readonly Inferred[],
  ): Inferred {
    let target: TypeTarget | undefined;
    for (let index = 0; index < node.args.length; index++) {
      const arg = node.args[index];
      if (arg !== undefined && paramAt(definition, index)?.kind === 'type') {
        target = this.#typeTarget(arg, node.name);
      }
    }
    if (definition === isFunction) {
      return singleOf('Boolean');
    }
    if (definition === iifFunction) {
      const [, a = NOTHING, b = NOTHING] = values;
      return {
        types: unionTypes(a.types, b.types),
        cardinality: widest(a.cardinality, b.cardinality),
        ordered: a.ordered && b.ordered,
      };
    }
    if (definition === repeatFunction && values[0] !== undefined) {
      // The projected items, any number of them, in the order the walk finds them: undefined when
      // the projection's is, as for repeat(children()).
      const { types, ordered } = values[0];
      return { types, cardinality: 'collection', ordered: input.ordered && ordered };
    }
    if (definition === asFunction) {
      return this.#applyTarget(input, target, 'is', true);
    }
    if (definition === ofTypeFunction) {
      return this.#applyTarget(input, target, 'ofType', false);
    }
    if (definition === selectFunction) {
      const projection = values[0] ?? UNKNOWN;
      return {
        types: projection.types,
        cardinality:
          input.cardinality === 'single'
            ? projection.cardinality
            : widest(input.cardinality, projection.cardinality),
        ordered: input.ordered && projection.ordered,
      };
    }
    if (definition === unionFunction || definition === combineFunction) {
      return unionOf(input, values[0] ?? UNKNOWN);
    }
    const hint = definition.returns;
    if (hint === undefined) {
      return UNKNOWN;
    }
    const fromInput = hint.fromInput !== undefined && hint.fromInput !== false;
    // The result of a function that gives something for each input item repeats when the input
    // does and follows its order, whether or not the items are the input's.
    const perItem = fromInput || hint.perItem === true;
    const singleton = hint.singleton === true;
    return {
      types:
        hint.type !== undefined
          ? typeSetOf([SYSTEM_TYPES[hint.type]])
          : hint.fromInput === 'value'
            ? this.#convertedTypes(input, definition.input)
            : fromInput
              ? input.types
              : undefined,
      cardinality: singleton
        ? 'single'
        : hint.collection === true
          ? 'collection'
          : perItem
            ? input.cardinality
            : 'unknown',
      ordered: hint.ordered === false ? false : singleton || !perItem ? true : input.ordered,
    };
  }

  #inferTypeOperation(node: TypeOperationNode, operand: Inferred): Inferred {
    this.#checkSingleton(operand, node.operand, `the operand of ${node.op}`);
    const [first, ...rest] = node.type.identifiers;
    if (first === undefined) {
      // The parser never produces this; only a hand-made AST can.
      this.#report(
        'error',
        'semantic/invalid-argument',
        `Expected a type name after ${node.op}`,
        node.type,
      );
      return UNKNOWN;
    }
    const target = this.#resolveTarget(typeSpecifierFromIdentifiers([first, ...rest]), node.type);
    return node.op === 'is' ? singleOf('Boolean') : this.#applyTarget(operand, target, 'is', true);
  }

  /**
   * `target[index]` ([N1 §6.7.1](https://hl7.org/fhirpath/N1/#index-integer-collection)): one
   * item of the target, chosen by its position, which is undefined after `children()` or
   * `descendants()`.
   */
  #inferIndexer(node: IndexerNode, target: Inferred, index: Inferred): Inferred {
    this.#checkExpectation(index, INDEX, node.index, 'the index', true);
    this.#checkOrdered(target, node, 'the indexer');
    return { types: target.types, cardinality: 'single', ordered: true };
  }

  /**
   * `+x` and `-x` ([N1 §6.6](https://hl7.org/fhirpath/N1/#math)) take a number or a Quantity,
   * and give its System value: `-Patient.telecom.rank` is an Integer, not a `positiveInt`.
   */
  #inferUnary(node: UnaryNode, operand: Inferred): Inferred {
    this.#checkExpectation(operand, POLARITY, node, `the operand of unary ${node.op}`, true);
    return { types: this.#convertedTypes(operand, POLARITY), cardinality: 'single', ordered: true };
  }

  /**
   * The types of the System values an operation gets from an operand it converts first, and
   * accepts: the operand's types as values ({@link valueTypesOf}), without those the operation
   * rejects, which yield an error instead of a value.
   */
  #convertedTypes(operand: Inferred, expectation: TypeExpectation | undefined): TypeSet {
    const model = this.#options.model;
    const types = valueTypesOf(operand.types, model);
    const expected = expectation?.type;
    if (types === undefined || expected === undefined) {
      return types;
    }
    return types.filter((type) => fitsExpectation(type, expected, model));
  }

  /** An operator: its operands, each checked before the next is analyzed, and its result. */
  #inferOperands(node: BinaryNode, scope: Scope): Inferred {
    const left = this.#checkOperand(node, node.left, 'left', this.infer(node.left, scope));
    const right = this.infer(node.right, this.#rightScope(node, scope));
    return this.#inferBinary(node, left, this.#checkOperand(node, node.right, 'right', right));
  }

  #inferBinary(node: BinaryNode, left: Inferred, right: Inferred): Inferred {
    switch (node.op) {
      case 'and':
      case 'or':
      case 'xor':
      case 'implies':
        return singleOf('Boolean');
      case '&':
        return singleOf('String');
      case '|':
        return unionOf(left, right);
      case 'in':
        this.#checkSingleton(left, node.left, 'the left operand of in');
        return singleOf('Boolean');
      case 'contains':
        this.#checkSingleton(right, node.right, 'the right operand of contains');
        return singleOf('Boolean');
      case '=':
      case '!=':
      case '~':
      case '!~':
        return this.#inferEquality(node, left, right);
      case '<':
      case '>':
      case '<=':
      case '>=':
        return this.#inferComparison(node, left, right);
      case '+':
      case '-':
      case '*':
      case '/':
      case 'div':
      case 'mod':
        return this.#inferArithmetic(node, node.op, left, right);
      default:
        return assertNever(node.op, 'operator');
    }
  }

  /**
   * Checks an operand of the operators that take each operand on its own, before the next operand
   * is analyzed: the logical operators take Booleans by singleton evaluation
   * ([N1 §6.5](https://hl7.org/fhirpath/N1/#boolean-logic)), and `&` takes Strings, and an empty
   * operand as `''` ([N1 §6.6.6](https://hl7.org/fhirpath/N1/#string-concatenation)).
   */
  #checkOperand(
    { op }: BinaryNode,
    operand: ExpressionNode,
    side: 'left' | 'right',
    inferred: Inferred,
  ): Inferred {
    if (op === 'and' || op === 'or' || op === 'xor' || op === 'implies') {
      this.#checkExpectation(inferred, BOOLEAN, operand, `the ${side} operand of ${op}`);
    } else if (op === '&') {
      this.#checkSingleton(inferred, operand, 'an operand of &');
      const kinds = kindsOf(inferred.types, this.#model);
      if (kinds !== undefined && kinds.length > 0 && !kinds.includes('String')) {
        this.#report(
          this.#operatorSeverity(),
          'semantic/type-mismatch',
          `& takes Strings, but found ${withArticle(describeTypes(inferred.types ?? []))}`,
          operand,
        );
      }
    }
    return inferred;
  }

  /**
   * The scope of the right operand. The left operand of `and`, `or` and `implies` is a type guard
   * for the right one: `A and B` and `A implies B` analyze `B` as if `A` were true, `A or B` as
   * if `A` were false ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#type-guards)).
   */
  #rightScope({ op, left }: BinaryNode, scope: Scope): Scope {
    if (op === 'and' || op === 'implies') {
      return withConstraints(scope, this.#guardOf(left, scope).whenTrue);
    }
    return op === 'or' ? withConstraints(scope, this.#guardOf(left, scope).whenFalse) : scope;
  }

  /**
   * What a Boolean expression says about the types of the paths in it, when it is true and when
   * it is false: `X is T` and `X.is(T)` narrow `X` to `T` when true and exclude `T` when false;
   * `not()` swaps the two; `and` and `or` combine them. Anything else says nothing.
   */
  #guardOf(node: ExpressionNode, scope: Scope): Guard {
    switch (node.kind) {
      case 'TypeOperation': {
        if (node.op !== 'is') {
          return NO_GUARD;
        }
        const [first, ...rest] = node.type.identifiers;
        return first === undefined
          ? NO_GUARD
          : this.#typeGuard(node.operand, typeSpecifierFromIdentifiers([first, ...rest]));
      }
      case 'FunctionCall': {
        const definition = this.#registry.get(node.name);
        const [arg] = node.args;
        if (definition === isFunction && arg !== undefined && node.args.length === 1) {
          const specifier = typeSpecifierOf(arg);
          return specifier === undefined ? NO_GUARD : this.#typeGuard(node.target, specifier);
        }
        if (definition === notFunction && node.target !== null && node.args.length === 0) {
          return negateGuard(this.#guardOf(node.target, scope));
        }
        return NO_GUARD;
      }
      case 'Binary': {
        if (node.op !== 'and' && node.op !== 'or') {
          return NO_GUARD;
        }
        const left = this.#guardOf(node.left, scope);
        const right = this.#guardOf(node.right, scope);
        return node.op === 'and'
          ? {
              whenTrue: bothGuards(left.whenTrue, right.whenTrue),
              whenFalse: eitherGuard(left.whenFalse, right.whenFalse),
            }
          : {
              whenTrue: eitherGuard(left.whenTrue, right.whenTrue),
              whenFalse: bothGuards(left.whenFalse, right.whenFalse),
            };
      }
      default:
        return NO_GUARD;
    }
  }

  /** The guard of `operand is T`; a null operand is the focus. */
  #typeGuard(operand: ExpressionNode | null, specifier: TypeSpecifier): Guard {
    const key = operand === null ? '$this' : pathKey(operand);
    const target = resolveTypeTarget(specifier, this.#model);
    if (key === undefined || target.kind !== 'type') {
      return NO_GUARD;
    }
    return {
      whenTrue: [{ key, include: [target.type] }],
      whenFalse: [{ key, exclude: [target.type] }],
    };
  }

  /**
   * `=`, `!=`, `~` and `!~` compare whole collections, so they raise no type errors
   * ([N1 §6.1](https://hl7.org/fhirpath/N1/#equality)). Strict mode reports the two unsafe uses of
   * N1 §11: a single item compared with a collection, and two single items that can never be
   * equal because of their types.
   */
  #inferEquality(node: BinaryNode, left: Inferred, right: Inferred): Inferred {
    // An operand that can have no item makes the result empty, which is safe.
    if (this.#strict && !isNothing(left) && !isNothing(right)) {
      const single = left.cardinality === 'single' && right.cardinality === 'single';
      if (
        (left.cardinality === 'single' && right.cardinality === 'collection') ||
        (left.cardinality === 'collection' && right.cardinality === 'single')
      ) {
        this.#report(
          'error',
          'semantic/singleton-expected',
          `One operand of ${node.op} may have more than one item while the other has one; compare two collections or two single items`,
          node,
        );
      } else if (single && hasKnownTypes(left) && hasKnownTypes(right)) {
        this.#checkPairs(
          node,
          left,
          right,
          isEqualityNever,
          (a, b) => `Values of ${a} and ${b} are never equal`,
        );
      }
    }
    return singleOf('Boolean');
  }

  /**
   * `<`, `>`, `<=` and `>=` ([N1 §6.2](https://hl7.org/fhirpath/N1/#comparison)) order two single
   * values of types that have an order; other types raise `eval/type-mismatch`.
   */
  #inferComparison(node: BinaryNode, left: Inferred, right: Inferred): Inferred {
    this.#checkSingleton(left, node.left, `the left operand of ${node.op}`);
    this.#checkSingleton(right, node.right, `the right operand of ${node.op}`);
    this.#checkPairs(
      node,
      left,
      right,
      (a, b) => !isComparable(a, b),
      (a, b) => `Cannot compare ${a} with ${b}`,
    );
    return singleOf('Boolean');
  }

  /**
   * The math operators ([N1 §6.6](https://hl7.org/fhirpath/N1/#math)), including `+` on Strings
   * and `+`/`-` on a date/time value and a quantity.
   */
  #inferArithmetic(
    node: BinaryNode,
    op: ArithmeticOperator,
    left: Inferred,
    right: Inferred,
  ): Inferred {
    this.#checkSingleton(left, node.left, `the left operand of ${op}`);
    this.#checkSingleton(right, node.right, `the right operand of ${op}`);
    if (isNothing(left) || isNothing(right)) {
      return NOTHING;
    }
    const leftKinds = kindsOf(left.types, this.#model);
    const rightKinds = kindsOf(right.types, this.#model);
    const accepts = (a: ValueKind, b: ValueKind) => arithmeticResult(op, a, b) !== undefined;
    this.#checkPairs(
      node,
      left,
      right,
      (a, b) => !accepts(a, b),
      (a, b) => `The operator ${op} does not accept ${a} and ${b}`,
    );
    if (op === '+' || op === '-') {
      this.#checkTemporalArithmetic(node, leftKinds);
    }
    if (leftKinds === undefined || rightKinds === undefined) {
      return { types: undefined, cardinality: 'single', ordered: true };
    }
    const results: AnalysisType[] = [];
    for (const a of leftKinds) {
      for (const b of rightKinds) {
        const result = arithmeticResult(op, a, b);
        if (result !== undefined && result !== 'Complex') {
          results.push(SYSTEM_TYPES[result]);
        }
      }
    }
    return { types: typeSetOf(results), cardinality: 'single', ordered: true };
  }

  /**
   * Reports a binary operator whose operands can never be accepted together: when both sides are
   * known, no pair of possible kinds is accepted; when one side is known, no kind of it is
   * accepted with any kind at all.
   */
  #checkPairs(
    node: BinaryNode,
    left: Inferred,
    right: Inferred,
    rejects: (a: ValueKind, b: ValueKind) => boolean,
    message: (left: string, right: string) => string,
  ): void {
    const leftKinds = kindsOf(left.types, this.#model);
    const rightKinds = kindsOf(right.types, this.#model);
    const accepts = (a: ValueKind, b: ValueKind) => !rejects(a, b);
    let rejected: boolean;
    if (leftKinds !== undefined && rightKinds !== undefined) {
      rejected =
        leftKinds.length > 0 && rightKinds.length > 0 && !somePair(leftKinds, rightKinds, accepts);
    } else if (leftKinds !== undefined) {
      rejected = leftKinds.length > 0 && !somePair(leftKinds, VALUE_KINDS, accepts);
    } else if (rightKinds !== undefined) {
      rejected = rightKinds.length > 0 && !somePair(VALUE_KINDS, rightKinds, accepts);
    } else {
      rejected = false;
    }
    if (rejected) {
      this.#report(
        this.#operatorSeverity(),
        'semantic/type-mismatch',
        message(describeSide(left), describeSide(right)),
        node,
      );
    }
  }

  /**
   * An operator whose operands it never accepts raises `eval/type-mismatch` when evaluated. That
   * is a warning here and an error in strict mode, where N1 §11 lists it as an unsafe use; the
   * HL7 test suite expects the execution error otherwise (`testMinus4`, `testPrecedence3`).
   */
  #operatorSeverity(): Diagnostic['severity'] {
    return this.#strict ? 'error' : 'warning';
  }

  /**
   * `+` and `-` on a Date, DateTime or Time and a quantity literal
   * ([3.0.0 date/time arithmetic](https://hl7.org/fhirpath/STU3/#datetime-arithmetic)): a unit
   * that the value cannot take is an error, and a quantity of which part is ignored is a warning,
   * as 3.0.0 asks ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#fractions-in-datetime-arithmetic)).
   * Only when the left operand is known to be a date/time value, and nothing for a quantity that
   * is computed when the expression is evaluated.
   */
  #checkTemporalArithmetic(node: BinaryNode, leftKinds: readonly ValueKind[] | undefined): void {
    const literal = quantityLiteralOf(node.right);
    if (
      literal === undefined ||
      leftKinds === undefined ||
      leftKinds.length === 0 ||
      !leftKinds.every(isTemporalKind)
    ) {
      return;
    }
    const amount = literal.number === undefined ? undefined : Decimal.parse(literal.number);
    const unit = literal.unit;
    if (amount === undefined || unit === undefined) {
      return;
    }
    const magnitude = timeUnitMagnitude(unit);
    if (magnitude !== undefined) {
      if (leftKinds.every((kind) => kind === 'Date') && !isDateUnit(magnitude)) {
        this.#report(
          this.#operatorSeverity(),
          'semantic/type-mismatch',
          'A Date can only be changed by years, months, weeks or days',
          node,
        );
        return;
      }
      if (leftKinds.every((kind) => kind === 'Time') && isDateUnit(magnitude)) {
        this.#report(
          this.#operatorSeverity(),
          'semantic/type-mismatch',
          'A Time can only be changed by hours, minutes, seconds or milliseconds',
          node,
        );
        return;
      }
    }
    let ignored: boolean;
    let dropsFraction: boolean;
    try {
      dropsFraction = isFractionIgnored(amount, unit);
      ignored = dropsFraction || isFractionIgnored(amount, unit, temporalPrecisionOf(node.left));
    } catch (error) {
      // The kernel rejects the unit, so the evaluation raises this error; say so now.
      if (error instanceof FhirPathEvaluationError && error.code === 'eval/invalid-calendar-unit') {
        this.#report(this.#operatorSeverity(), 'semantic/type-mismatch', error.message, node);
        return;
      }
      throw error;
    }
    if (ignored) {
      this.#report(
        'warning',
        'semantic/fraction-ignored',
        dropsFraction
          ? `Date/time arithmetic ignores the fraction of ${literal.raw}: a fraction of a unit above seconds, or of a millisecond, is dropped`
          : `Date/time arithmetic ignores part of ${literal.raw}: it is finer than the precision of ${describeLeft(node.left)}`,
        node,
      );
    }
  }

  /**
   * Checks a value against what a function expects of its input or an argument, or an operator
   * of an operand. A type that never fits is an error for a function and a warning for an
   * operator ({@link Analyzer.#operatorSeverity}), except where a Boolean is expected of a single
   * item: there a value of another type counts as true
   * ([N1 §4.5](https://hl7.org/fhirpath/N1/#singleton-evaluation-of-collections)), so only strict
   * mode reports it. Cardinality and order are strict-mode checks.
   */
  #checkExpectation(
    inferred: Inferred,
    expectation: TypeExpectation | undefined,
    node: AstNode,
    what: string,
    operator = false,
  ): void {
    if (expectation === undefined) {
      return;
    }
    const expected = expectation.type;
    if (
      expected !== undefined &&
      hasKnownTypes(inferred) &&
      !someFits(inferred.types, expected, this.#model)
    ) {
      const booleanRule = expected === 'Boolean' && expectation.singleton === true;
      if (!booleanRule || this.#strict) {
        this.#report(
          operator ? this.#operatorSeverity() : 'error',
          'semantic/type-mismatch',
          `Expected ${describeExpectation(expected)} for ${what}, but found ${withArticle(describeTypes(inferred.types))}`,
          node,
        );
      }
    }
    if (expectation.singleton === true) {
      this.#checkSingleton(inferred, node, what);
    }
    if (expectation.ordered === true) {
      this.#checkOrdered(inferred, node, what);
    }
  }

  /** Strict mode: a value that may repeat where a single item is expected (N1 §11). */
  #checkSingleton(inferred: Inferred, node: AstNode, what: string): void {
    if (this.#strict && inferred.cardinality === 'collection') {
      this.#report(
        'error',
        'semantic/singleton-expected',
        `Expected a single item for ${what}, but it may have more than one; select one with first(), single() or the indexer`,
        node,
      );
    }
  }

  /** Strict mode: an order-dependent operation on `children()` or `descendants()` (N1 §3.1). */
  #checkOrdered(inferred: Inferred, node: AstNode, what: string): void {
    if (this.#strict && !inferred.ordered) {
      this.#report(
        'error',
        'semantic/unordered-collection',
        `The order of the items is undefined after children() or descendants(), so ${what} cannot depend on it`,
        node,
      );
    }
  }
}

function inferLiteral(node: LiteralNode): Inferred {
  switch (node.type) {
    case 'Empty':
      return NOTHING;
    case 'Boolean':
    case 'String':
    case 'Integer':
    case 'Decimal':
    case 'Date':
    case 'DateTime':
    case 'Time':
    case 'Quantity':
      return singleOf(node.type);
    default:
      return assertNever(node.type, 'literal type');
  }
}

/** The value, or {@link NOTHING} when it can have no item, so that nothing is checked on it. */
function nothingOr(inferred: Inferred): Inferred {
  return isNothing(inferred) ? NOTHING : inferred;
}

/** The union of two values, for `|`, `union()` and `combine()`. */
function unionOf(left: Inferred, right: Inferred): Inferred {
  if (isNothing(left)) {
    return right;
  }
  if (isNothing(right)) {
    return left;
  }
  // Two single items are a collection; a known collection stays one whatever the other operand
  // adds; only a single item or nothing known with an unknown value is unknown.
  return {
    types: unionTypes(left.types, right.types),
    cardinality:
      widest(left.cardinality, right.cardinality) === 'unknown' ? 'unknown' : 'collection',
    ordered: left.ordered && right.ordered,
  };
}

/** The cardinality that covers both. */
function widest(a: Cardinality, b: Cardinality): Cardinality {
  if (a === 'collection' || b === 'collection') {
    return 'collection';
  }
  return a === 'unknown' || b === 'unknown' ? 'unknown' : 'single';
}

/** Whether two kinds can never be equal, for the strict-mode check of `=`. */
function isEqualityNever(a: ValueKind, b: ValueKind): boolean {
  return a !== b && !isComparable(a, b);
}

/** The types of an operand for people, or `an unknown value`. */
function describeSide(inferred: Inferred): string {
  return hasKnownTypes(inferred) ? withArticle(describeTypes(inferred.types)) : 'an unknown value';
}

/**
 * The type name written as a function argument, as in `ofType(FHIR.Patient)`, or undefined when
 * the argument is not a (qualified) identifier. The same reading as the compiler's.
 */
function typeSpecifierOf(arg: ExpressionNode): TypeSpecifier | undefined {
  const rest: string[] = [];
  let current = arg;
  while (current.kind === 'Member') {
    rest.unshift(current.name);
    current = current.target;
  }
  return current.kind === 'Identifier'
    ? typeSpecifierFromIdentifiers([current.name, ...rest])
    : undefined;
}

/** A quantity literal, possibly behind `+` or `-`, which the compiler folds into the value. */
function quantityLiteralOf(node: ExpressionNode): LiteralNode | undefined {
  let current = node;
  while (current.kind === 'Unary') {
    current = current.operand;
  }
  return current.kind === 'Literal' && current.type === 'Quantity' ? current : undefined;
}

/** The precision of a date/time literal, or undefined for any other expression. */
function temporalPrecisionOf(node: ExpressionNode): Precision | undefined {
  if (node.kind !== 'Literal') {
    return undefined;
  }
  switch (node.type) {
    case 'Date':
    case 'DateTime':
    case 'Time':
      return parseTemporalLiteral(node.raw)?.precision;
    default:
      return undefined;
  }
}

/** The left operand of date/time arithmetic for people: the literal, or `the value`. */
function describeLeft(node: ExpressionNode): string {
  return node.kind === 'Literal' ? node.raw : 'the value';
}

/** The units a Date takes: years to days. A Time takes the others. */
function isDateUnit(unit: CalendarUnit): boolean {
  return unit === 'year' || unit === 'month' || unit === 'week' || unit === 'day';
}
