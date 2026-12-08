/**
 * Public API of `@callis/core`.
 *
 * Evaluation and analysis of plain JSON or with a data model, synchronous or asynchronous with
 * host hooks, bounded by limits; plain or typed result values, errors, lossless JSON input, syntax
 * trees and a compile cache, and the contracts used by model and unit-provider packages and by
 * hosts. Internal modules are imported directly, never through here.
 *
 * @packageDocumentation
 */

export type { FhirPathNode, FhirPathValue, PlainQuantity } from './api/output.ts';
export { isFhirPathNode } from './api/output.ts';
export type {
  AnalysisResult,
  CacheOptions,
  CompileCache,
  CompileCacheOptions,
  CompiledExpression,
  CompileOptions,
  EvaluateOptions,
  EvaluationLimits,
  LenientOptions,
  ParseOptions,
} from './api/public-api.ts';
export {
  analyze,
  compile,
  createCompileCache,
  evaluate,
  evaluateAsync,
  parse,
} from './api/public-api.ts';
export type { Diagnostic } from './errors/diagnostic.ts';
export type {
  ErrorCode,
  EvaluationErrorCode,
  SemanticErrorCode,
  SyntaxErrorCode,
} from './errors/error-codes.ts';
export type {
  FhirPathErrorOptions,
  FhirPathSemanticErrorOptions,
} from './errors/fhirpath-error.ts';
export {
  FhirPathError,
  FhirPathEvaluationError,
  FhirPathSemanticError,
  FhirPathSyntaxError,
} from './errors/fhirpath-error.ts';
export type { SourceSpan } from './errors/source-span.ts';
export type { JsonValue } from './model/lossless-json.ts';
export { JsonNumber, parseJson } from './model/lossless-json.ts';
export type {
  ElementInfo,
  ModelProvider,
  ModelTypeInfo,
  ModelTypeKind,
} from './model/model-provider.ts';
// The syntax tree of parse() and of compiled expressions (T0038c).
export type {
  AstNode,
  BinaryNode,
  BinaryOperator,
  ExpressionNode,
  FunctionCallNode,
  IdentifierNode,
  IndexerNode,
  IndexNode,
  LiteralNode,
  MemberNode,
  NodeSpan,
  ThisNode,
  TotalNode,
  TypeOperationNode,
  TypeSpecifierNode,
  UnaryNode,
  VariableNode,
} from './parser/ast.ts';
// The host contracts of async evaluation and hooks (T0038b).
export type { CancellationSignal } from './runtime/cancellation.ts';
export type {
  CodedValue,
  Coding,
  EvaluationHooks,
  HookContext,
  HookResult,
  HtmlChecksContext,
  RegexMatcher,
  ResolveContext,
  SubsumptionOutcome,
  TerminologyProvider,
  TraceEvent,
} from './runtime/hooks.ts';
export type { SystemTypeName } from './types/system-types.ts';
// The values of typed output (T0038d), which hosts can also pass as variables.
export type { DateFields } from './values/datetime/date.ts';
export { DateValue } from './values/datetime/date.ts';
export type { DateTimeFields } from './values/datetime/datetime.ts';
export { DateTimeValue } from './values/datetime/datetime.ts';
export type { DatePrecision, Precision, TimePrecision } from './values/datetime/precision.ts';
export type { TimeFields } from './values/datetime/time.ts';
export { TimeValue } from './values/datetime/time.ts';
export { Decimal, MAX_DECIMAL_DIGITS } from './values/decimal/decimal.ts';
export { Quantity } from './values/quantity/quantity.ts';
export type {
  ParsedUnit,
  UnitConversionOptions,
  UnitProduct,
  UnitSystem,
} from './values/quantity/unit-system.ts';
export { minimalUnitSystem } from './values/quantity/unit-system.ts';
