import { describe, expect, it } from 'vitest';
import { decimal, literal } from '../../test/support/literals.ts';
import { stubModel, stubType } from '../../test/support/stub-model.ts';
import { evaluate } from '../api/compile.ts';
import { ModelNode } from '../model/model-node.ts';
import { minimalUnitSystem, type UnitSystem } from '../values/quantity/unit-system.ts';
import type { Collection, Item } from './collection.ts';
import type { ComparisonContext } from './comparison.ts';
import { itemEquals } from './equality.ts';
import { EqualityIndex } from './equality-index.ts';

const ctx: ComparisonContext = { model: undefined, units: minimalUnitSystem, timezoneOffset: 0 };
const withModel: ComparisonContext = { ...ctx, model: stubModel };

function range<T>(count: number, make: (index: number) => T): T[] {
  return Array.from({ length: count }, (_, index) => make(index));
}

function node(value: unknown, type?: string): ModelNode {
  return new ModelNode({
    value,
    name: 'item',
    type: type === undefined ? undefined : stubType(type),
    systemType: type === undefined ? undefined : stubModel.getSystemType(stubType(type)),
  });
}

/** An index with too many items to compare with every one, except in the first lookup, made here. */
function indexOf(items: Collection, context: ComparisonContext = ctx): EqualityIndex {
  const index = new EqualityIndex(context, [...range(50, (i) => `other ${i}`), ...items]);
  index.has('missing');
  return index;
}

// The random comparison with the pairwise definition is in test/set-operations.test.ts; these are
// the rules of `=` that a key has to respect, one by one.
describe('EqualityIndex', () => {
  it.each([
    // https://hl7.org/fhirpath/N1/#equals: trailing zeros do not count
    ['1.0', '1.00', true],
    ['1', '1.0', true], // an Integer converts to a Decimal
    ['100', '1.00', false],
    // More digits than a JavaScript number has, and than it can have
    ['1234567890123456789012.5', '1234567890123456789012.500', true],
    ['1234567890123456789012.0', '1234567890123456789012.00', true],
    ['1234567890123456789012.5', '1234567890123456789012.6', false],
    [`${'9'.repeat(400)}.0`, `${'9'.repeat(400)}.00`, true],
    [`0.${'0'.repeat(400)}1`, `0.${'0'.repeat(400)}10`, true],
    [`0.${'0'.repeat(400)}1`, `0.${'0'.repeat(400)}2`, false],
    ["'a'", "'A'", false],
    ["'1'", '1', false],
    // https://hl7.org/fhirpath/N1/#datetime-equality
    ['@2020-01-01T00:00:00Z', '@2020-01-01T05:00:00.000+05:00', true],
    ['@2020-01-01', '@2020-01-01T00:00:00', false], // undetermined: the precisions differ
    ['@2020', '@2020-01', false],
    ['@T10:00:00', '@T10:00:00.000', true],
    // https://hl7.org/fhirpath/STU3/en/index.html#quantity-equality
    ["1.0 'min'", "60 's'", true],
    ["1 'mg'", "1.00 'mg'", true],
    ["1 'min'", "1 's'", false],
    ["1 'mg'", "1 'min'", false], // undetermined: the units are not related
    ["0.01666666666666666666666666667 'min'", "1 's'", false], // 1/60, rounded
    ['1', "1.0 '1'", true], // an Integer converts to a Quantity in '1'
    ['1 year', '12 months', true],
    ['1 year', '365 days', true], // although 12 months and 365 days differ
    ['12 months', '365 days', false],
    ['1 year', "1 'a'", false],
  ])('finds %s by %s: %s', (a, b, expected) => {
    expect(indexOf([literal(a)]).has(literal(b))).toBe(expected);
    expect(indexOf([literal(b)]).has(literal(a))).toBe(expected);
  });

  // https://hl7.org/fhirpath/N1/#datetime-equality: without an offset, the default one applies
  it('finds a DateTime without an offset by the same moment with one', () => {
    const east = { ...ctx, timezoneOffset: 300 };
    const local = literal('@2020-01-01T05:00:00');
    const utc = literal('@2020-01-01T00:00:00Z');
    expect(indexOf([local], east).has(utc)).toBe(true);
    expect(indexOf([utc], east).has(local)).toBe(true);
    expect(indexOf([local]).has(utc)).toBe(false);
  });

  // https://hl7.org/fhirpath/N1/#equals: complex values compare their children with `=`
  it('finds a complex value by one whose dates are the same moments, written differently', () => {
    const utc = node({ start: '2020-01-01T00:00:00Z', end: '2020-01-02T00:00:00Z' }, 'Period');
    const east = node(
      { start: '2020-01-01T05:00:00+05:00', end: '2020-01-02T05:00:00+05:00' },
      'Period',
    );
    expect(itemEquals(utc, east, withModel)).toBe(true);
    expect(indexOf([utc], withModel).has(east)).toBe(true);
  });

  // docs/spec-notes.md#model-less-date-convenience
  it('finds a date by the untyped text that stands for it, and the text by itself', () => {
    const text = node('1974-12-25');
    const date = literal('@1974-12-25');
    expect(indexOf([date]).has(text)).toBe(true);
    expect(indexOf([text]).has(date)).toBe(true);
    expect(indexOf([text]).has('1974-12-25')).toBe(true);
    expect(indexOf([date]).has('1974-12-25')).toBe(false);
    expect(indexOf([date], withModel).has(text)).toBe(false);
  });

  // docs/spec-notes.md#fhir-quantities-without-a-ucum-code
  it('finds a FHIR Quantity with a UCUM code by one without', () => {
    const coded = node(
      { value: 1, unit: 'mg', system: 'http://unitsofmeasure.org', code: 'mg' },
      'Quantity',
    );
    const uncoded = node({ value: 1, unit: 'mg' }, 'Quantity');
    expect(indexOf([coded], withModel).has(uncoded)).toBe(true);
    expect(indexOf([uncoded], withModel).has(coded)).toBe(true);
    expect(indexOf([uncoded], withModel).has(literal("1 'mg'"))).toBe(false);
  });

  it('finds complex values by their elements, whatever the JSON looks like', () => {
    const value = { system: 's', code: 'c' };
    const other = { code: 'c', display: null, system: 's' };
    for (const context of [ctx, withModel]) {
      expect(indexOf([node(value, 'Coding')], context).has(node(other, 'Coding'))).toBe(true);
      expect(indexOf([node(value)], context).has(node(other, 'Coding'))).toBe(true);
      expect(indexOf([node(value, 'Coding')], context).has(node(other))).toBe(true);
      // Nodes of different types are not equal.
      expect(indexOf([node(value, 'ContactPoint')], context).has(node(other, 'Coding'))).toBe(
        false,
      );
    }
    const code = node({ url: 'u', valueCode: 'x' }, 'Extension');
    const string = node({ url: 'u', valueString: 'x' }, 'Extension');
    expect(indexOf([code], withModel).has(string)).toBe(true);
    expect(indexOf([code]).has(string)).toBe(false);
  });

  it('never finds an element that holds only extensions, not even by itself', () => {
    const valueless = node(undefined, 'date');
    expect(new EqualityIndex(withModel, [valueless]).has(valueless)).toBe(false);
    expect(indexOf([valueless], withModel).has(valueless)).toBe(false);
  });

  // A unit system without compare() that rounds: 0.33 'third' is 0.99 'one', but 1 'one' is
  // 0.33 'third'. The result of `=` then depends on which operand is converted.
  it('compares its own item as the left operand', () => {
    const { compare: _, ...base } = minimalUnitSystem;
    const units: UnitSystem = {
      ...base,
      convert: (value, from, to) => {
        if (from === to) return value;
        return from === 'one'
          ? value.divide(decimal('3'))?.round(2)
          : value.multiply(decimal('3'))?.round(2);
      },
    };
    const rounding: ComparisonContext = { ...ctx, units };
    const third = literal("0.33 'third'");
    const one = literal("1 'one'");
    expect(itemEquals(third, one, rounding)).toBe(true);
    expect(itemEquals(one, third, rounding)).toBe(false);
    expect(indexOf([third], rounding).has(one)).toBe(true);
    expect(indexOf([one], rounding).has(third)).toBe(false);
    // distinct() keeps the earlier item as the left operand, though it looks from the end.
    const filler = range(20, (index) => `other ${index}`);
    const variables = { a: [third, one, ...filler], b: [one, third, ...filler] };
    expect(evaluate(null, '%a.distinct().count()', { variables, units })).toEqual([21]);
    expect(evaluate(null, '%b.distinct().count()', { variables, units })).toEqual([22]);
    expect(evaluate(null, '%a.isDistinct()', { variables, units })).toEqual([false]);
    expect(evaluate(null, '%b.isDistinct()', { variables, units })).toEqual([true]);
  });
});

// A host's unit system can be simpler than the contract asks.
it('finds equal quantities through a unit system that converts in one direction only', () => {
  const units: UnitSystem = {
    ...minimalUnitSystem,
    compare: (a, from, b, to) => (from === to ? a.compare(b) : undefined),
    convert: (value, from, to) => {
      if (from === to) return value;
      return from === 'cm' && to === 'm' ? value.divide(decimal('100')) : undefined;
    },
  };
  const filler = range(20, (index) => `other ${index}`);
  const [metre, centimetres] = [literal("1 'm'"), literal("100 'cm'")];
  expect(itemEquals(metre, centimetres, { ...ctx, units })).toBe(true);
  expect(itemEquals(centimetres, metre, { ...ctx, units })).toBe(undefined);
  const variables = { a: [metre, ...filler, centimetres], b: [centimetres, ...filler, metre] };
  // `|` looks the last item up, and distinct() the first; the earlier one is the left operand.
  expect(evaluate(null, '(%a | {}).count()', { variables, units })).toEqual([21]);
  expect(evaluate(null, '%a.distinct().count()', { variables, units })).toEqual([21]);
  expect(evaluate(null, '%a.isDistinct()', { variables, units })).toEqual([false]);
  expect(evaluate(null, '(%b | {}).count()', { variables, units })).toEqual([22]);
  expect(evaluate(null, '%b.distinct().count()', { variables, units })).toEqual([22]);
});

it('finds equal quantities through a unit system that rounds and compares in one direction', () => {
  // A yard is three feet. Feet convert to yards with two decimals, so 0.33 yards equal 1 foot.
  const units: UnitSystem = {
    ...minimalUnitSystem,
    compare: (a, from, b, to) => {
      if (from === to) return a.compare(b);
      return from === 'ft' && to === 'yd' ? a.compare(b.multiply(decimal('3')) ?? a) : undefined;
    },
    convert: (value, from, to) => {
      if (from === to) return value;
      return from === 'ft' ? value.divide(decimal('3'))?.round(2) : value.multiply(decimal('3'));
    },
  };
  const filler = range(20, (index) => `other ${index}`);
  const [yards, foot] = [literal("0.33 'yd'"), literal("1 'ft'")];
  expect(itemEquals(yards, foot, { ...ctx, units })).toBe(true);
  expect(itemEquals(foot, yards, { ...ctx, units })).toBe(false);
  const variables = { a: [yards, ...filler, foot], b: [foot, ...filler, yards] };
  expect(evaluate(null, '(%a | {}).count()', { variables, units })).toEqual([21]);
  expect(evaluate(null, '%a.distinct().count()', { variables, units })).toEqual([21]);
  expect(evaluate(null, '(%b | {}).count()', { variables, units })).toEqual([22]);
  expect(evaluate(null, '%b.distinct().count()', { variables, units })).toEqual([22]);
});

// https://github.com/losol/callis/issues/190: the point of the index. Counted, not timed.
describe('the work of EqualityIndex', () => {
  const COUNT = 2000;
  const distinctItems: ReadonlyArray<readonly [string, (index: number) => Item]> = [
    ['Strings', (index) => `item ${index}`],
    ['Integers', (index) => index],
    ['Decimals', (index) => decimal(`${index}.50`)],
    ['dates', (index) => literal(`@${1000 + index}-01-01`)],
    ['quantities in one unit', (index) => literal(`${index} 'mg'`)],
    [
      'quantities in several units',
      // None is equal to another: 0.01 'min' is 0.6 's', and 0.01 'h' is 36 's'.
      (index) => literal(`${index}.01 '${['s', 'min', 'h', 'mg'][index % 4]}'`),
    ],
    ['untyped objects', (index) => node({ system: 's', code: `${index}`, display: 'same' })],
    ['resources', (index) => node({ resourceType: 'Patient', id: `p${index}` }, 'Patient')],
    ['codes', (index) => node({ coding: [{ system: 's', code: `${index}` }] }, 'CodeableConcept')],
    [
      'elements with a nested code',
      (index) =>
        node(
          { relationship: [{ coding: [{ system: 's', code: `${index}` }] }] },
          'Patient.contact',
        ),
    ],
  ];

  it.each(distinctItems)('grows with the number of %s, not its square', (_name, make) => {
    let comparisons = 0;
    const index = new EqualityIndex(withModel, [], (candidate, item, context) => {
      comparisons++;
      return itemEquals(candidate, item, context);
    });
    for (let i = 0; i < COUNT; i++) {
      const item = make(i);
      expect(index.has(item)).toBe(false);
      index.add(item);
    }
    for (let i = 0; i < COUNT; i++) {
      expect(index.has(make(i))).toBe(true);
    }
    // One per item that is found, and a few more: comparing every pair takes 4,000,000.
    expect(comparisons).toBeLessThan(COUNT * 1.5);
  });

  // As for intersect() and exclude(), where the argument can be much larger than the input.
  it('compares with every one of the items it starts with only once', () => {
    let comparisons = 0;
    const index = new EqualityIndex(
      ctx,
      range(COUNT, (item) => item),
      (candidate, item, context) => {
        comparisons++;
        return itemEquals(candidate, item, context);
      },
    );
    for (let i = 0; i < 10; i++) {
      expect(index.has(COUNT + i)).toBe(false);
    }
    expect(comparisons).toBe(COUNT);
  });

  it('stays bounded for an object graph that JSON cannot express', () => {
    // Three levels of these are 10^9 children.
    const graphs = range(100, (index) => {
      const graph: { id: string; children: unknown[] } = { id: `g${index}`, children: [] };
      graph.children = range(1000, () => graph);
      return node(graph);
    });
    const index = indexOf(graphs);
    expect(graphs.every((graph) => index.has(graph))).toBe(true);
    expect(index.has(node({ id: 'other', children: [] }))).toBe(false);
  });

  it('does not count the children of an item against limits.maxCollectionSize', () => {
    const variables = {
      a: range(20, (index) => Object.fromEntries(range(30, (key) => [`key${key}`, index]))),
    };
    const options = { variables, limits: { maxCollectionSize: 20 } };
    expect(evaluate(null, '%a.distinct().count()', options)).toEqual([20]);
  });
});
