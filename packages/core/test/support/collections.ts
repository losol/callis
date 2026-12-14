/**
 * Random collections for the tests of the set operations, made so that many of their items are
 * equal (`=`) although they are written differently, or look alike and are not: numbers with
 * trailing zeros, quantities in related units, date/times at other offsets and precisions, FHIR
 * Quantities without a code, choice elements of other types, JSON properties in another order,
 * invalid values and elements without a value.
 */
import fc from 'fast-check';
import { JsonNumber } from '../../src/model/lossless-json.ts';
import { ModelNode } from '../../src/model/model-node.ts';
import type { ModelProvider } from '../../src/model/model-provider.ts';
import type { Collection, Item } from '../../src/runtime/collection.ts';
import { literal } from './literals.ts';

type Json = Readonly<Record<string, unknown>>;

const literals: fc.Arbitrary<Item> = fc.oneof(
  fc.constantFrom('0', '0.0', '1', '1.0', '1.00', '1.5', '1.50', '100', '-1', '-1.0').map(literal),
  fc.constantFrom<Item>(0n, 1n, 100n, true, false, 'true', '1', 'a', 'A', '2020', '10:00'),
  fc
    .constantFrom("1 '1'", "1.0 '1'", "100 '%'", "1 'g'", "1000 'mg'", "1.0 'g'", "0 'g'", "0 'mg'")
    .map(literal),
  fc
    .constantFrom(
      '1 year',
      '12 months',
      '365 days',
      "1 'a'",
      '1 day',
      "24 'h'",
      "1 'd'",
      '24 hours',
    )
    .map(literal),
  fc
    .constantFrom("1 'min'", "60 's'", "1 'm'", "100 'cm'", "0 'Cel'", "32 '[degF]'", "1 'foo'")
    .map(literal),
  fc
    .constantFrom(
      ...['@2020', '@2020-01', '@2020-01-01', '@2020-01-01T', '@2020T', '@2020-01-01T00:00:00'],
      ...['@2020-01-01T00:00:00.000Z', '@2020-01-01T05:00:00+05:00', '@2019-12-31T19:00:00-05:00'],
      ...['@T10', '@T10:00', '@T10:00:00', '@T10:00:00.000', '@T00:00:00'],
    )
    .map(literal),
);

const numbers = fc.constantFrom<unknown>(
  ...[0, 1, 1.5, 100, 1000, 2 ** 40],
  ...['1', '1.0', '1.50', '1000.0'].map((text) => new JsonNumber(text)),
);
const texts = fc.constantFrom('a', 'b', '1', '2020', '2020-01-01', '2020-01-01T00:00:00Z', '10:00');
const times = fc.constantFrom(
  ...['2020', '2020-01', '2020-01-01', '2020-01-01T00:00:00', '2020-01-01T00:00:00.000Z'],
  ...['2020-01-01T05:00:00+05:00', '2019-12-31T19:00:00-05:00', '10:00', '10:00:00', 'invalid'],
);
const scalars = fc.oneof(numbers, texts, times, fc.boolean());

/** An object with some of the properties, so that two of them often have the same ones. */
function json(properties: Readonly<Record<string, fc.Arbitrary<unknown>>>): fc.Arbitrary<Json> {
  return fc.record(properties, { requiredKeys: [] });
}

const quantity = json({
  value: fc.oneof({ weight: 4, arbitrary: numbers }, { weight: 1, arbitrary: texts }),
  unit: fc.constantFrom('mg', 'g'),
  system: fc.constant('http://unitsofmeasure.org'),
  code: fc.constantFrom('mg', 'g', '1', '%', 'a', 'mo', 'd', 'h', 'min'),
});
/** One that converts to a `System.Quantity`, which a record of optional properties seldom does. */
const codedQuantity = fc.record({
  value: numbers,
  unit: fc.constantFrom('mg', 'g'),
  system: fc.constant('http://unitsofmeasure.org'),
  code: fc.constantFrom('mg', 'g', '1', '%', 'a', 'mo', 'd', 'h', 'min'),
});
const quantities = fc.oneof(quantity, codedQuantity);
const coding = json({ system: fc.constantFrom('s', 't'), code: texts, userSelected: fc.boolean() });
const concept = json({ coding: fc.array(coding, { maxLength: 2 }), text: texts });
const period = json({ start: times, end: times });
const value = fc.oneof(
  fc.record({ valueString: texts }),
  fc.record({ valueCode: texts }),
  fc.record({ valueBoolean: fc.boolean() }),
  fc.record({ valueInteger: numbers }),
  fc.record({ valueDecimal: numbers }),
  fc.record({ valueDate: times }),
  fc.record({ valueDateTime: times }),
  fc.record({ valueQuantity: fc.oneof(quantities, numbers, texts) }),
  fc.record({ valueAge: quantities }),
  fc.record({ valuePeriod: period }),
  fc.record({ _valueString: fc.constant({ id: 'x' }) }),
  fc.constant({}),
);
const extension = fc
  .tuple(json({ url: fc.constantFrom('u', 'v') }), value)
  .map(([url, choice]) => ({ ...url, ...choice }));
const name = json({
  family: texts,
  given: fc.array(fc.option(texts), { maxLength: 2 }),
  _given: fc.array(fc.option(fc.constant({ id: 'x' })), { maxLength: 2 }),
  period,
});
const resource = json({
  resourceType: fc.constantFrom('Patient', 'Organization', 'Unknown'),
  id: texts,
  birthDate: times,
  _birthDate: fc.constant({ id: 'x' }),
  name: fc.oneof(name, texts),
  extension: fc.array(extension, { maxLength: 2 }),
});
const contained = fc
  .tuple(resource, fc.array(resource, { maxLength: 1 }))
  .map(([outer, inner]) => ({ ...outer, contained: inner }));

/** The number one as a number and as quantities: `1`, `1 '1'` and `100 '%'` are all equal. */
const ones = fc.constantFrom<unknown>(
  1,
  new JsonNumber('1.0'),
  { value: 1, system: 'http://unitsofmeasure.org', code: '1' },
  { value: 100, system: 'http://unitsofmeasure.org', code: '%' },
);
const oneAsChoice = fc.oneof(
  fc.record({ valueInteger: fc.constant(1) }),
  fc.record({ valueDecimal: fc.constant(1) }),
  fc.record({ valueQuantity: ones }),
);

/** Model type names, with JSON that is mostly valid for them. */
const COMPLEX: ReadonlyArray<readonly [readonly string[], fc.Arbitrary<unknown>]> = [
  [['Quantity', 'Age'], quantities],
  [['Coding'], coding],
  [['CodeableConcept'], concept],
  [['Period'], period],
  [['Extension'], extension],
  [['Extension'], oneAsChoice],
  [['Ratio'], json({ numerator: ones, denominator: ones })],
  [['HumanName'], name],
  [['Patient', 'Organization'], contained],
];
const PRIMITIVES = [
  ...['string', 'code', 'boolean', 'integer', 'decimal', 'date', 'dateTime', 'instant', 'time'],
  ...['Quantity'],
];

/**
 * The same data written in another way: properties in another order and empty ones added, single
 * values in an array, numbers with more zeros. Sometimes one property differs, with a model only
 * in what the model does not know.
 */
function rewrite(source: unknown, random: () => number): unknown {
  if (Array.isArray(source)) {
    return source.map((element) => rewrite(element, random));
  }
  if (source instanceof JsonNumber || typeof source === 'number') {
    const text = source instanceof JsonNumber ? source.text : String(source);
    return random() < 0.5 ? source : new JsonNumber(text.includes('.') ? `${text}0` : `${text}.0`);
  }
  if (typeof source !== 'object' || source === null) {
    return source;
  }
  const entries = Object.entries(source).map(([key, property]): [string, unknown] => {
    const copy = rewrite(property, random);
    return [key, random() < 0.1 && !key.startsWith('_') ? [copy] : copy];
  });
  if (random() < 0.5) {
    entries.reverse();
  }
  if (random() < 0.2) {
    entries.unshift(['multipleBirthBoolean', random() < 0.5 ? null : []]);
  }
  if (random() < 0.1) {
    entries.push(['unknownElement', 1]);
  }
  return Object.fromEntries(entries);
}

/** A small generator of numbers in [0, 1) that depends on the seed only. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** An input node, typed when the model knows the type. */
export function inputNode(
  value: unknown,
  typeName?: string,
  model?: ModelProvider,
  primitiveElement?: object,
): ModelNode {
  const type = typeName === undefined ? undefined : model?.getType(typeName);
  const systemType = type === undefined ? undefined : model?.getSystemType(type);
  return new ModelNode({ value, name: 'item', type, systemType, primitiveElement });
}

/** Nodes of a few complex values of one kind, each repeated, rewritten, and sometimes untyped. */
function complexNodes(model: ModelProvider | undefined): fc.Arbitrary<Item[]> {
  return fc.oneof(
    ...COMPLEX.map(([typeNames, source]) =>
      fc
        .tuple(
          fc.array(source, { minLength: 1, maxLength: 4 }),
          fc.array(fc.tuple(fc.nat(), fc.nat(), fc.nat({ max: 9 })), { maxLength: 8 }),
        )
        .map(([values, copies]) =>
          copies.map(([position, seed, form]) => {
            const original = values[position % values.length];
            const typeName = form === 0 ? undefined : typeNames[form % typeNames.length];
            const copy = form < 3 ? original : rewrite(original, randomFrom(seed));
            return inputNode(copy, typeName, model);
          }),
        ),
    ),
  );
}

function primitiveNodes(model: ModelProvider | undefined): fc.Arbitrary<Item> {
  return fc
    .tuple(
      fc.option(scalars, { nil: undefined, freq: 9 }),
      fc.constantFrom(...PRIMITIVES, undefined),
    )
    .map(([scalar, typeName]) => inputNode(scalar, typeName, model, { id: 'x' }));
}

/** Collections of up to about 40 items of every kind, some of which occur several times. */
export function collections(model: ModelProvider | undefined): fc.Arbitrary<Collection> {
  return fc
    .tuple(
      fc.array(literals, { maxLength: 12 }),
      fc.array(primitiveNodes(model), { maxLength: 12 }),
      complexNodes(model),
      complexNodes(model),
      fc.nat(),
    )
    .map(([values, primitives, first, second, seed]) => {
      const random = randomFrom(seed);
      return [...values, ...primitives, ...first, ...second]
        .map((item) => ({ item, order: random() }))
        .sort((a, b) => a.order - b.order)
        .map(({ item }) => item);
    });
}
