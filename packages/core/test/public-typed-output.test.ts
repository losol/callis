/**
 * The output modes of the public API ([T0038d](../../../docs/tasks/T0038d-public-typed-output.md)):
 * `output: 'typed'` with its overloads and the public value types, and plain output against every
 * rule of the [T0038 output modes](../../../docs/tasks/T0038-public-api-completion.md#public-api-sketch)
 * and [ADR-0012](../../../docs/adr/0012-evaluation-defaults.md). Node typing runs against the real
 * R4, R5 and R6 providers; the R6 provider is a draft snapshot and no R6 conformance is claimed.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { r4 } from '../../fhir-r4/src/index.ts';
import { r5 } from '../../fhir-r5/src/index.ts';
import { r6 } from '../../fhir-r6/src/index.ts';
import {
  type CompiledExpression,
  compile,
  DateTimeValue,
  DateValue,
  Decimal,
  type EvaluateOptions,
  evaluate,
  evaluateAsync,
  type FhirPathNode,
  type FhirPathValue,
  isFhirPathNode,
  JsonNumber,
  type ModelProvider,
  type ModelTypeInfo,
  type PlainQuantity,
  parseJson,
  Quantity,
  TimeValue,
  type TraceEvent,
} from '../src/index.ts';
import { ModelNode } from '../src/model/model-node.ts';

const UCUM = 'http://unitsofmeasure.org';

const birthTime = {
  url: 'http://hl7.org/fhir/StructureDefinition/patient-birthTime',
  valueDateTime: '1974-12-25T14:35:45-05:00',
};
const syllables = { url: 'https://example.org/syllables', valueInteger: 2 };

/** Synthetic data whose elements exist unchanged in R4, R5 and R6. */
const organization = { resourceType: 'Organization', id: 'o1', name: 'Acme' };
const patient = {
  resourceType: 'Patient',
  id: 'p1',
  name: [{ use: 'official', given: ['Peter', null], _given: [null, { extension: [syllables] }] }],
  birthDate: '1974-12-25',
  _birthDate: { extension: [birthTime] },
  contained: [organization],
  managingOrganization: { reference: '#o1' },
};
const observation = {
  resourceType: 'Observation',
  status: 'final',
  code: { text: 'weight' },
  valueQuantity: { value: 185, unit: 'lbs', system: UCUM, code: '[lb_av]' },
};

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
  return undefined;
}

/** The single item of a typed result. */
function only(values: readonly FhirPathValue[]): FhirPathValue {
  expect(values).toHaveLength(1);
  const [value] = values;
  if (value === undefined) throw new Error('no value');
  return value;
}

/** The single item of a typed result, which must be a node. */
function onlyNode(values: readonly FhirPathValue[]): FhirPathNode {
  const value = only(values);
  if (!isFhirPathNode(value)) {
    throw new Error(`expected a node, got ${String(value)}`);
  }
  return value;
}

/** `namespace.name` of a node's model type. */
function typeName(node: FhirPathNode): string | undefined {
  return node.type === undefined ? undefined : `${node.type.namespace}.${node.type.name}`;
}

const typed = { output: 'typed' } as const;

describe('typed output', () => {
  // https://hl7.org/fhirpath/N1/#literals, https://hl7.org/fhirpath/N1/#quantity
  it('returns the System values of an expression without loss', () => {
    expect(evaluate(null, "true | 'a' | (1 + 1)", typed)).toEqual([true, 'a', 2]);

    const decimal = only(evaluate(null, '9007199254740993.1200', typed));
    expect(decimal).toBeInstanceOf(Decimal);
    expect(String(decimal)).toBe('9007199254740993.1200');
    expect(String(only(evaluate(null, '0.1 + 0.2', typed)))).toBe('0.3');

    const date = only(evaluate(null, '@2015-02', typed));
    expect(date).toBeInstanceOf(DateValue);
    expect(date).toMatchObject({ year: 2015, month: 2, day: undefined, precision: 'month' });

    const dateTime = only(evaluate(null, '@2015-02-04T14:34:28.123+01:00', typed));
    expect(dateTime).toBeInstanceOf(DateTimeValue);
    expect(dateTime).toMatchObject({ millisecond: 123, offsetMinutes: 60 });
    expect(String(dateTime)).toBe('2015-02-04T14:34:28.123+01:00');

    const time = only(evaluate(null, '@T14:34', typed));
    expect(time).toBeInstanceOf(TimeValue);
    expect(time).toMatchObject({ hour: 14, minute: 34, precision: 'minute' });

    const mass = only(evaluate(null, "1.200 'mg'", typed));
    expect(mass).toBeInstanceOf(Quantity);
    if (!(mass instanceof Quantity)) throw new Error('not a quantity');
    expect(mass.unit).toBe('mg');
    expect(mass.value.toString()).toBe('1.200');
    // A calendar duration keeps its keyword, in the singular.
    expect(only(evaluate(null, '4 days', typed))).toMatchObject({ unit: 'day' });
  });

  it('returns the input as nodes, without a model too', () => {
    const name = onlyNode(evaluate(patient, 'name', typed));
    expect(name.value).toBe(patient.name[0]);
    expect(name).toMatchObject({ name: 'name', type: undefined, primitiveElement: undefined });
    expect(name.systemValue()).toBe(name);

    const root = onlyNode(evaluate(patient, '$this', typed));
    expect(root.value).toBe(patient);
    expect(root.name).toBe('Patient');
    // JSON primitives convert by their JavaScript type without a model.
    expect(onlyNode(evaluate({ a: 1, b: 1.5 }, 'a', typed)).systemValue()).toBe(1);
    expect(String(onlyNode(evaluate({ a: 1, b: 1.5 }, 'b', typed)).systemValue())).toBe('1.5');
  });

  // https://hl7.org/fhirpath/N1/#models, https://hl7.org/fhir/R5/fhirpath.html#types
  describe.each([
    ['R4', r4],
    ['R5', r5],
    ['R6', r6],
  ] as const)('with the %s model', (_, model: ModelProvider) => {
    const options = { model, output: 'typed' } as const;

    it('gives each node its model type and its System value', () => {
      const name = onlyNode(evaluate(patient, 'Patient.name', options));
      expect(typeName(name)).toBe('FHIR.HumanName');
      expect(name.systemValue()).toBe(name);

      const birthDate = onlyNode(evaluate(patient, 'Patient.birthDate', options));
      expect(typeName(birthDate)).toBe('FHIR.date');
      expect(birthDate.value).toBe('1974-12-25');
      expect(birthDate.primitiveElement).toBe(patient._birthDate);
      const date = birthDate.systemValue();
      expect(date).toBeInstanceOf(DateValue);
      expect(String(date)).toBe('1974-12-25');

      const value = onlyNode(evaluate(observation, 'Observation.value', options));
      expect(typeName(value)).toBe('FHIR.Quantity');
      expect(value.name).toBe('value');
      expect(value.value).toBe(observation.valueQuantity);
      const quantity = value.systemValue();
      expect(quantity).toBeInstanceOf(Quantity);
      expect(quantity).toMatchObject({ unit: '[lb_av]' });
    });

    // https://hl7.org/fhir/R5/json.html#primitive
    it('keeps a primitive that has only extensions', () => {
      const given = evaluate(patient, 'Patient.name.given', options);
      expect(given).toHaveLength(2);
      const [first, second] = given.map((value) => onlyNode([value]));
      if (first === undefined || second === undefined) throw new Error('expected two nodes');
      expect(first.value).toBe('Peter');
      expect(typeName(second)).toBe('FHIR.string');
      expect(second.value).toBeUndefined();
      expect(second.primitiveElement).toBe(patient.name[0]?._given[1]);
      expect(second.systemValue()).toBeUndefined();
    });

    it('keeps a node usable as the input or a variable, with the resource it came from', () => {
      const contained = onlyNode(evaluate(patient, 'Patient.contained', options));
      expect(typeName(contained)).toBe('FHIR.Organization');
      // https://hl7.org/fhir/R5/fhirpath.html#variables: the container stays %rootResource.
      expect(evaluate(contained, '%resource.id | %rootResource.id', { model })).toEqual([
        'o1',
        'p1',
      ]);
      expect(evaluate(null, '%org.name', { model, variables: { org: contained } })).toEqual([
        'Acme',
      ]);
      const again = onlyNode(evaluate(contained, 'name', options));
      expect(typeName(again)).toBe('FHIR.string');
      // Plain output of the same node gives its JSON.
      expect(evaluate(contained, '$this', { model })[0]).toBe(organization);
    });
  });

  it('gives a lossless JSON number as a node with its exact System value', () => {
    const node = onlyNode(evaluate(parseJson('{"value": 1.50}'), 'value', typed));
    expect(node.value).toBeInstanceOf(JsonNumber);
    expect(String(node.systemValue())).toBe('1.50');
  });

  it('returns a fresh array with the same values each time', () => {
    const compiled = compile("@2020 | 1.5 | 'a'");
    const first = compiled.evaluate(null, typed);
    const second = compiled.evaluate(null, typed);
    expect(first).not.toBe(second);
    expect(first.map(String)).toEqual(second.map(String));
    first.push('changed');
    expect(compiled.evaluate(null, typed)).toHaveLength(3);
  });

  it('is available from evaluateAsync() and both methods of a compiled expression', async () => {
    const compiled = compile('1.50');
    for (const values of [
      evaluate(null, '1.50', typed),
      compiled.evaluate(null, typed),
      await evaluateAsync(null, '1.50', typed),
      await compiled.evaluateAsync(null, typed),
    ]) {
      expect(values).toHaveLength(1);
      expect(values[0]).toBeInstanceOf(Decimal);
    }
  });

  // https://hl7.org/fhirpath/N1/#tracename-string-projection-expression-collection
  it('gives the trace hook the values in the same mode', () => {
    const events: TraceEvent[] = [];
    const hooks = { trace: (event: TraceEvent) => void events.push(event) };
    evaluate(null, "1.50.trace('decimal')", { ...typed, hooks });
    evaluate(null, "1.50.trace('decimal')", { hooks });
    expect(events.map((event) => event.values[0])).toEqual([expect.any(Decimal), 1.5]);
  });

  it('accepts typed values back as variables', () => {
    const [decimal, date, quantity] = evaluate(null, "1.50 | @2020-02 | 3 'mg'", typed);
    expect(
      evaluate(null, '%d * 2 | %date + 1 month | %q * 2', {
        variables: { d: decimal, date, q: quantity },
        decimalOutput: 'string',
      }),
    ).toEqual(['3.00', '2020-03', { value: '6', unit: 'mg', system: UCUM, code: 'mg' }]);
  });

  it('rejects an unknown output mode, and decimalOutput with typed output', async () => {
    for (const options of [
      { output: 'json' },
      { output: 'typed', decimalOutput: 'string' },
      { output: 'typed', decimalOutput: 'number' },
    ]) {
      expect(codeOf(() => evaluate(null, '1', options as never))).toBe('eval/invalid-argument');
      expect(codeOf(() => compile('1').evaluate(null, options as never))).toBe(
        'eval/invalid-argument',
      );
      await expect(evaluateAsync(null, '1', options as never)).rejects.toMatchObject({
        code: 'eval/invalid-argument',
      });
      await expect(compile('1').evaluateAsync(null, options as never)).rejects.toMatchObject({
        code: 'eval/invalid-argument',
      });
    }
    expect(evaluate(null, '1.50', { output: 'plain', decimalOutput: 'string' })).toEqual(['1.50']);
    expect(evaluate(null, '1.50', { output: undefined } as never)).toEqual([1.5]);
  });

  it('types the results by the output mode', async () => {
    expectTypeOf(evaluate(null, '1', typed)).toEqualTypeOf<FhirPathValue[]>();
    expectTypeOf(evaluate(null, '1')).toEqualTypeOf<unknown[]>();
    expectTypeOf(evaluate(null, '1', { output: 'plain' })).toEqualTypeOf<unknown[]>();
    const mode: EvaluateOptions['output'] = 'typed';
    const either: EvaluateOptions = { output: mode };
    expectTypeOf(evaluate(null, '1', either)).toEqualTypeOf<unknown[]>();
    expectTypeOf(evaluateAsync(null, '1', typed)).toEqualTypeOf<Promise<FhirPathValue[]>>();
    expectTypeOf(evaluateAsync(null, '1')).toEqualTypeOf<Promise<unknown[]>>();
    // The return type is inferred, so the test sees what the overloads give for a union.
    function withMode(mode: 'plain' | 'typed') {
      return evaluate(null, '1', { output: mode });
    }
    expectTypeOf(withMode).returns.toEqualTypeOf<unknown[]>();
    expectTypeOf(isFhirPathNode).guards.toEqualTypeOf<FhirPathNode>();
    const compiled: CompiledExpression = compile('1');
    expectTypeOf(compiled.evaluate(null, typed)).toEqualTypeOf<FhirPathValue[]>();
    expectTypeOf(compiled.evaluate(null)).toEqualTypeOf<unknown[]>();
    expectTypeOf(compiled.evaluateAsync(null, typed)).toEqualTypeOf<Promise<FhirPathValue[]>>();
    expectTypeOf(compiled.evaluateAsync(null)).toEqualTypeOf<Promise<unknown[]>>();
    expectTypeOf<EvaluateOptions['output']>().toEqualTypeOf<'plain' | 'typed' | undefined>();
    expectTypeOf<FhirPathNode['type']>().toEqualTypeOf<ModelTypeInfo | undefined>();
    expectTypeOf<ReturnType<FhirPathNode['systemValue']>>().toEqualTypeOf<
      FhirPathValue | undefined
    >();
    // The engine's node is what typed output returns.
    expectTypeOf<ModelNode>().toExtend<FhirPathNode>();
    await evaluateAsync(null, '1', typed);
  });

  it('can be told apart with isFhirPathNode(), typeof and instanceof', () => {
    function describe(value: FhirPathValue): string {
      if (isFhirPathNode(value)) {
        expectTypeOf(value).toEqualTypeOf<FhirPathNode>();
        return typeName(value) ?? 'untyped node';
      }
      if (typeof value === 'boolean') return 'Boolean';
      if (typeof value === 'string') return 'String';
      if (typeof value === 'number') return 'Integer';
      if (typeof value === 'bigint') return 'Long';
      if (value instanceof Decimal) return 'Decimal';
      if (value instanceof DateValue) return 'Date';
      if (value instanceof DateTimeValue) return 'DateTime';
      if (value instanceof TimeValue) return 'Time';
      if (value instanceof Quantity) return 'Quantity';
      return 'unknown';
    }
    expect(
      evaluate(
        patient,
        "true | 'a' | 1 | 1.5 | @2020 | @2020-01-01T00:00 | @T10:00 | 1 'mg' | Patient.name",
        { ...typed, model: r4 },
      ).map(describe),
    ).toEqual([
      'Boolean',
      'String',
      'Integer',
      'Decimal',
      'Date',
      'DateTime',
      'Time',
      'Quantity',
      'FHIR.HumanName',
    ]);
    for (const value of [1, 'a', Decimal.ONE, null, { value: 1, systemValue: () => 1 }]) {
      expect(isFhirPathNode(value)).toBe(false);
    }
  });

  it('freezes a node with the nodes it was reached through', () => {
    const given = onlyNode(
      evaluate(patient, 'Patient.name.given.first()', { ...typed, model: r4 }),
    );
    expect(Object.isFrozen(given)).toBe(true);
    expect(() => {
      (given as { value: unknown }).value = 'changed';
    }).toThrow(TypeError);
    expect(given.value).toBe('Peter');
    expect(evaluate(given, '$this', { model: r4 })).toEqual(['Peter']);
    // The host's JSON is not the node's to freeze.
    expect(Object.isFrozen(patient.name[0])).toBe(false);
  });

  it('keeps a node usable as a variable: resolve() finds the contained resource', () => {
    const reference = onlyNode(
      evaluate(patient, 'Patient.managingOrganization', { ...typed, model: r4 }),
    );
    expect(
      evaluate(null, '%ref.resolve().name', { model: r4, variables: { ref: reference } }),
    ).toEqual(['Acme']);
  });

  it('keeps the model type a node was given in an evaluation with another model', () => {
    const name = onlyNode(evaluate(patient, 'Patient.name', { ...typed, model: r4 }));
    expect(onlyNode(evaluate(name, '$this', { ...typed, model: r5 })).type).toBe(name.type);
    expect(onlyNode(evaluate(name, '$this', typed)).type).toBe(name.type);
  });

  it('gives the trace hook typed values in evaluateAsync() too', async () => {
    const events: TraceEvent[] = [];
    const hooks = { trace: async (event: TraceEvent) => void events.push(event) };
    await evaluateAsync(null, "@2020.trace('date')", { ...typed, hooks });
    expect(events[0]?.values[0]).toBeInstanceOf(DateValue);
  });
});

describe('the value classes', () => {
  // https://hl7.org/fhirpath/N1/#date, https://hl7.org/fhirpath/N1/#datetime
  it('create only valid values', () => {
    expect(DateValue.create({ year: 2020, month: 2 }).toLiteral()).toBe('@2020-02');
    expect(DateValue.tryCreate({ year: 2020, month: 13 })).toBeUndefined();
    expect(codeOf(() => DateValue.create({ year: 2020, day: 1 }))).toBe(
      'eval/datetime-out-of-range',
    );
    expect(DateTimeValue.create({ year: 2020, month: 1, day: 2, hour: 3 }).toString()).toBe(
      '2020-01-02T03',
    );
    expect(TimeValue.create({ hour: 23, minute: 59 }).toLiteral()).toBe('@T23:59');
    expect(codeOf(() => TimeValue.create({ hour: 24 }))).toBe('eval/datetime-out-of-range');
    expect(Object.isFrozen(DateValue.create({ year: 2020 }))).toBe(true);
  });

  it('check what JavaScript callers pass where the types cannot', () => {
    const date = DateValue.create({ year: 2020, month: 2 });
    expect(DateTimeValue.fromDate(date).toString()).toBe('2020-02');
    const fake = { ...date, month: 13 } as unknown as DateValue;
    expect(codeOf(() => DateTimeValue.fromDate(fake))).toBe('eval/invalid-argument');
    expect(codeOf(() => DateTimeValue.fromDate(null as never))).toBe('eval/invalid-argument');
    // `private` constructors are TypeScript only; JavaScript can still call them.
    type Construct = new (...args: unknown[]) => unknown;
    for (const [Class, fields, precision] of [
      [DateValue, { year: 2020, month: 13 }, 'month'],
      [DateTimeValue, { year: 2020, month: 1, day: 1, hour: 10, offsetMinutes: 99999 }, 'hour'],
      [TimeValue, { hour: 25 }, 'hour'],
      [Decimal, 'x', 'y'],
    ] as const) {
      expect(codeOf(() => new (Class as unknown as Construct)(fields, precision))).toBe(
        'eval/invalid-argument',
      );
    }
    expect(codeOf(() => Decimal.of(5 as never))).toBe('eval/invalid-argument');
    expect(codeOf(() => new Quantity(1 as never, 'mg'))).toBe('eval/invalid-argument');
    expect(codeOf(() => new Quantity(Decimal.ONE, 1 as never))).toBe('eval/invalid-argument');
    expect(new Quantity(Decimal.ONE, 'days').unit).toBe('day');
    expect(new Quantity(Decimal.ONE).unit).toBe('1');
  });

  it('are the classes typed output returns, also when passed back', () => {
    const quantity = new Quantity(Decimal.parse('2.50') ?? Decimal.ONE, 'kg');
    expect(only(evaluate(null, '%q', { ...typed, variables: { q: quantity } }))).toBe(quantity);
    expect(evaluate(null, "%q = 2.5 'kg'", { variables: { q: quantity } })).toEqual([true]);
  });
});

// https://github.com/losol/callis/blob/main/docs/adr/0012-evaluation-defaults.md
describe('plain output', () => {
  it('keeps Booleans, Strings and Integers as primitives', () => {
    expect(evaluate(null, "true | 'a' | 1")).toEqual([true, 'a', 1]);
  });

  it('gives a Decimal as a number, or as its exact text with decimalOutput: string', () => {
    expect(evaluate(null, '1.50')).toEqual([1.5]);
    expect(evaluate(null, '1.50', { decimalOutput: 'string' })).toEqual(['1.50']);
  });

  it('gives a Date, DateTime or Time as its FHIR text without @', () => {
    expect(evaluate(null, '@2015-02 | @2015-02-04T14:34:28.123+01:00 | @T14:34')).toEqual([
      '2015-02',
      '2015-02-04T14:34:28.123+01:00',
      '14:34',
    ]);
  });

  it('gives a Quantity as { value, unit, system?, code? }', () => {
    const quantities: PlainQuantity[] = [
      { value: 1.2, unit: 'mg', system: UCUM, code: 'mg' },
      { value: 4, unit: 'day' },
    ];
    expect(evaluate(null, "1.200 'mg' | 4 days")).toEqual(quantities);
    expect(evaluate(null, "1.200 'mg'", { decimalOutput: 'string' })).toEqual([
      { value: '1.200', unit: 'mg', system: UCUM, code: 'mg' },
    ]);
  });

  it('gives input data as the JSON it holds, by reference', () => {
    const plain = { model: r4 };
    expect(evaluate(patient, 'Patient.name', plain)[0]).toBe(patient.name[0]);
    expect(evaluate(patient, 'Patient.birthDate', plain)).toEqual(['1974-12-25']);
    expect(evaluate(observation, 'Observation.value', plain)[0]).toBe(observation.valueQuantity);
    // A FHIR primitive with only extensions gives its _name object.
    const given = evaluate(patient, 'Patient.name.given', plain);
    expect(given[0]).toBe('Peter');
    expect(given[1]).toBe(patient.name[0]?._given[1]);
  });

  it('gives a lossless JSON number as the Integer or Decimal it denotes', () => {
    const input = parseJson('{"count": 3, "value": 1.50}');
    expect(evaluate(input, 'count | value')).toEqual([3, 1.5]);
    expect(evaluate(input, 'value', { decimalOutput: 'string' })).toEqual(['1.50']);
  });

  it('lets no engine value through', () => {
    const values = evaluate(
      patient,
      "true | 1 | 1.5 | @2020 | @2020-01-01T00:00 | @T10:00 | 1 'mg' | Patient.name | Patient.birthDate | Patient.name.given",
      { model: r4 },
    );
    expect(values).toHaveLength(11);
    for (const value of values) {
      expect(
        value instanceof Decimal ||
          value instanceof DateValue ||
          value instanceof DateTimeValue ||
          value instanceof TimeValue ||
          value instanceof Quantity ||
          value instanceof ModelNode,
      ).toBe(false);
    }
  });
});
