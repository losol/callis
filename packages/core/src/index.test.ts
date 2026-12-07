import { describe, expect, expectTypeOf, it } from 'vitest';
import * as api from './index.ts';
import {
  type JsonValue as InternalJsonValue,
  JsonNumber,
  parseJson,
} from './model/lossless-json.ts';
import type { ModelProvider as InternalModelProvider } from './model/model-provider.ts';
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
        'evaluate',
        'evaluateAsync',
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
});
