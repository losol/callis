import { describe, expect, expectTypeOf, it } from 'vitest';
import * as api from './index.ts';
import {
  type JsonValue as InternalJsonValue,
  JsonNumber,
  parseJson,
} from './model/lossless-json.ts';
import type { ModelProvider as InternalModelProvider } from './model/model-provider.ts';
import type { ExpressionNode as InternalExpressionNode } from './parser/ast.ts';
import type { ParseOptions as InternalParseOptions } from './parser/parser.ts';
import { DateValue } from './values/datetime/date.ts';
import { DateTimeValue } from './values/datetime/datetime.ts';
import { TimeValue } from './values/datetime/time.ts';
import { Decimal, MAX_DECIMAL_DIGITS } from './values/decimal/decimal.ts';
import { Quantity } from './values/quantity/quantity.ts';
import type { UnitSystem as InternalUnitSystem } from './values/quantity/unit-system.ts';
import { minimalUnitSystem } from './values/quantity/unit-system.ts';

describe('@callis/core public API', () => {
  it('exports the facade, errors, the value classes, unit system and lossless JSON at runtime', () => {
    // Unit packages such as @callis/ucum implement UnitSystem with Decimal values (T0007).
    expect(Object.keys(api).sort()).toEqual(
      [
        'Decimal',
        'DateValue',
        'DateTimeValue',
        'TimeValue',
        'Quantity',
        'isFhirPathNode',
        'MAX_DECIMAL_DIGITS',
        'minimalUnitSystem',
        'analyze',
        'compile',
        'createCompileCache',
        'evaluate',
        'evaluateAsync',
        'parse',
        'parseJson',
        'JsonNumber',
        'FhirPathError',
        'FhirPathSyntaxError',
        'FhirPathSemanticError',
        'FhirPathEvaluationError',
      ].sort(),
    );
    expect(api.Decimal).toBe(Decimal);
    // The classes of typed output are the engine's own, so instanceof works on its results.
    expect(api.DateValue).toBe(DateValue);
    expect(api.DateTimeValue).toBe(DateTimeValue);
    expect(api.TimeValue).toBe(TimeValue);
    expect(api.Quantity).toBe(Quantity);
    expect(api.MAX_DECIMAL_DIGITS).toBe(MAX_DECIMAL_DIGITS);
    expect(api.minimalUnitSystem).toBe(minimalUnitSystem);
    expect(api.parseJson).toBe(parseJson);
    expect(api.JsonNumber).toBe(JsonNumber);
  });

  // docs/tasks/T0018-model-aware-evaluation.md#lossless-decimals-in-json-input
  it('evaluates lossless JSON input with its precision', () => {
    const input = api.parseJson(
      '{"resourceType": "Observation", "valueQuantity": {"value": 1.50}}',
    );
    expect(api.evaluate(input, 'valueQuantity.value', { decimalOutput: 'string' })).toEqual([
      '1.50',
    ]);
    expect(api.evaluate(input, 'valueQuantity.value')).toEqual([1.5]);
    expect(api.evaluate(input, 'valueQuantity.value = 1.5')).toEqual([true]);
    expectTypeOf<api.JsonValue>().toEqualTypeOf<InternalJsonValue>();
  });

  it('exports the UnitSystem contract types', () => {
    expectTypeOf<api.UnitSystem>().toEqualTypeOf<InternalUnitSystem>();
    expectTypeOf<api.UnitProduct['factor']>().toEqualTypeOf<Decimal>();
    expectTypeOf<api.ParsedUnit['unit']>().toEqualTypeOf<string>();
    expectTypeOf<api.UnitConversionOptions['explicit']>().toEqualTypeOf<boolean | undefined>();
  });

  it('exports the types a data model implements', () => {
    expectTypeOf<api.ModelProvider>().toEqualTypeOf<InternalModelProvider>();
    expectTypeOf<api.ModelTypeInfo['kind']>().toEqualTypeOf<api.ModelTypeKind>();
    expectTypeOf<api.ElementInfo['typeNames']>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<ReturnType<api.ModelProvider['getSystemType']>>().toEqualTypeOf<
      Exclude<api.SystemTypeName, 'Any'> | undefined
    >();
  });

  // docs/tasks/T0038c-public-parser-cache.md: the parser's own tree types, and the cache.
  it('exports the syntax tree types and the compile cache', () => {
    expectTypeOf<api.ExpressionNode>().toEqualTypeOf<InternalExpressionNode>();
    expectTypeOf<api.ParseOptions>().toEqualTypeOf<InternalParseOptions>();
    expectTypeOf(api.parse).returns.toEqualTypeOf<api.ExpressionNode>();
    expectTypeOf<api.ExpressionNode['kind']>().toEqualTypeOf<
      | 'Literal'
      | 'Identifier'
      | 'Member'
      | 'FunctionCall'
      | 'Indexer'
      | 'Unary'
      | 'Binary'
      | 'TypeOperation'
      | 'Variable'
      | 'This'
      | 'Index'
      | 'Total'
    >();
    expectTypeOf<api.NodeSpan>().toEqualTypeOf<{
      readonly start: number;
      readonly end: number;
    }>();
    expectTypeOf<api.AstNode['span']>().toEqualTypeOf<api.NodeSpan>();
    expectTypeOf<api.LiteralNode['type']>().toEqualTypeOf<
      | 'Boolean'
      | 'String'
      | 'Integer'
      | 'Decimal'
      | 'Date'
      | 'DateTime'
      | 'Time'
      | 'Quantity'
      | 'Empty'
    >();
    expectTypeOf<api.FunctionCallNode['args']>().toEqualTypeOf<readonly api.ExpressionNode[]>();
    expectTypeOf<api.BinaryNode['op']>().toEqualTypeOf<api.BinaryOperator>();
    expectTypeOf<api.TypeOperationNode['type']>().toEqualTypeOf<api.TypeSpecifierNode>();
    expectTypeOf<
      | api.IdentifierNode
      | api.MemberNode
      | api.IndexerNode
      | api.UnaryNode
      | api.VariableNode
      | api.ThisNode
      | api.IndexNode
      | api.TotalNode
    >().toExtend<api.ExpressionNode>();
    expectTypeOf(api.createCompileCache).returns.toEqualTypeOf<api.CompileCache>();
    expectTypeOf<api.CompileCacheOptions>().toEqualTypeOf<{ readonly maxSize?: number }>();
    expectTypeOf<api.CacheOptions>().toEqualTypeOf<{ readonly cache?: api.CompileCache }>();
  });
});
