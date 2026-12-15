/**
 * The set operations find equal items through an index (`runtime/equality-index.ts`) instead of
 * comparing every pair ([#190](https://github.com/losol/callis/issues/190)). These tests compare
 * them with the pairwise definitions on random collections: the same items, in the same order.
 * A failure means that the index keeps two equal items apart, so that a duplicate stays in a
 * union, or an item is missing from an intersection.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { r4 } from '../../fhir-r4/src/index.ts';
import { r5 } from '../../fhir-r5/src/index.ts';
import { ucum } from '../../ucum/src/index.ts';
import { evaluate } from '../src/api/compile.ts';
import { unionFunction } from '../src/functions/combining.ts';
import {
  type CallContext,
  defineFunction,
  type FunctionDefinition,
} from '../src/functions/define.ts';
import {
  distinctFunction,
  isDistinctFunction,
  subsetOfFunction,
  supersetOfFunction,
} from '../src/functions/existence.ts';
import { excludeFunction, intersectFunction } from '../src/functions/subsetting.ts';
import type { ModelProvider } from '../src/model/model-provider.ts';
import type { Collection, Item } from '../src/runtime/collection.ts';
import type { ComparisonContext } from '../src/runtime/comparison.ts';
import { itemEquals } from '../src/runtime/equality.ts';
import { EqualityIndex } from '../src/runtime/equality-index.ts';
import { toSystemValue } from '../src/runtime/node-value.ts';
import { kindOf } from '../src/runtime/operands.ts';
import { BINARY_OPERATIONS } from '../src/runtime/operators.ts';
import { minimalUnitSystem, type UnitSystem } from '../src/values/quantity/unit-system.ts';
import { collections } from './support/collections.ts';
import { stubModel } from './support/stub-model.ts';
import { stubUnitSystem } from './support/stub-unit-system.ts';
import { testRegistry } from './support/test-functions.ts';

type Operation = (a: Collection, b: Collection, ctx: ComparisonContext) => Collection;

const equal = (left: Item, right: Item, ctx: ComparisonContext): boolean =>
  itemEquals(left, right, ctx) === true;
const includes = (items: Collection, item: Item, ctx: ComparisonContext): boolean =>
  items.some((candidate) => equal(candidate, item, ctx));

const kind = (item: Item): string => {
  const value = toSystemValue(item);
  return value === undefined ? 'none' : kindOf(value);
};

/** What the operations mean: every item compared with every other, by `=`. */
const union: Operation = (a, b, ctx) => {
  const result: Item[] = [];
  for (const item of [...a, ...b]) {
    if (!includes(result, item, ctx)) result.push(item);
  }
  return result;
};
const PAIRWISE: Readonly<Record<string, Operation>> = {
  '|': union,
  union,
  intersect: (a, b, ctx) => {
    const result: Item[] = [];
    for (const item of a) {
      if (!includes(result, item, ctx) && includes(b, item, ctx)) result.push(item);
    }
    return result;
  },
  exclude: (a, b, ctx) => a.filter((item) => !includes(b, item, ctx)),
  distinct: (a, _b, ctx) =>
    a.filter((item, index) => !a.slice(index + 1).some((later) => equal(item, later, ctx))),
  isDistinct: (a, _b, ctx) => [
    !a.some((item, index) => a.slice(index + 1).some((later) => equal(item, later, ctx))),
  ],
  subsetOf: (a, b, ctx) => [a.every((item) => includes(b, item, ctx))],
  supersetOf: (a, b, ctx) => [b.every((item) => includes(a, item, ctx))],
};

function contextOf(model: ModelProvider | undefined, units: UnitSystem, timezoneOffset: number) {
  const calls: CallContext[] = [];
  const probe = defineFunction({
    name: 'probe',
    params: [],
    impl: (call) => {
      calls.push(call);
      return [];
    },
  });
  const options = { functions: testRegistry(probe), units, timezoneOffset };
  evaluate({}, 'probe()', model === undefined ? options : { ...options, model });
  const call = calls[0];
  if (call === undefined) throw new Error('probe() was not called');
  return call;
}

const CONTEXTS: ReadonlyArray<readonly [string, ModelProvider | undefined, UnitSystem, number]> = [
  ['no model', undefined, minimalUnitSystem, 0],
  ['no model, UCUM, at -05:00', undefined, ucum, -300],
  // This unit system has no compare(), so quantities compare through conversion.
  ['a small model and unit system', stubModel, stubUnitSystem, 0],
  ['R4 and UCUM', r4, ucum, 0],
  ['R5 and UCUM, at +05:00', r5, ucum, 300],
];

// The pairwise definitions are slow on purpose, so a busy machine needs more than the default time.
const TIMEOUT = 60_000;

describe.each(CONTEXTS)('set operations with %s', (_name, model, units, timezoneOffset) => {
  const call = contextOf(model, units, timezoneOffset);
  const items = collections(model);

  it('give what comparing every pair gives', { timeout: TIMEOUT }, () => {
    const run = (definition: FunctionDefinition): Operation => {
      return (a, b) => definition.impl(call, a, [b]) as Collection;
    };
    const operations: Readonly<Record<string, Operation>> = {
      '|': (a, b) => BINARY_OPERATIONS['|'](a, b, call.ctx),
      union: run(unionFunction),
      intersect: run(intersectFunction),
      exclude: run(excludeFunction),
      distinct: run(distinctFunction),
      isDistinct: run(isDistinctFunction),
      subsetOf: run(subsetOfFunction),
      supersetOf: run(supersetOfFunction),
    };
    fc.assert(
      fc.property(items, items, fc.boolean(), (a, other, isSubset) => {
        // A random collection is hardly ever a subset of another, so take one half of the time.
        const b = isSubset ? [...other, ...a] : other;
        for (const [name, pairwise] of Object.entries(PAIRWISE)) {
          const result = operations[name]?.(a, b, call.ctx) ?? [];
          const expected = pairwise(a, b, call.ctx);
          const same =
            result.length === expected.length &&
            result.every((item, index) => Object.is(item, expected[index]));
          expect(same, `${name}: ${result.length} items, expected ${expected.length}`).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  // Checked for each pair, also where no operation would show a mistake.
  it('look an item up where every equal item is', { timeout: TIMEOUT }, () => {
    const { ctx } = call;
    const filler = Array.from({ length: 50 }, (_, index) => `filler ${index}`);
    const kinds = new Set<string>();
    fc.assert(
      fc.property(items, (collection) => {
        // Finds nothing, so a lookup goes through every candidate.
        const seen = new Set<Item>();
        const index = new EqualityIndex(ctx, [...filler, ...collection], (candidate) => {
          seen.add(candidate);
          return undefined;
        });
        for (const item of [...filler, ...collection]) index.has(item);
        for (const item of collection) {
          seen.clear();
          index.has(item);
          for (const other of collection) {
            if (!equal(other, item, ctx) && !equal(item, other, ctx)) continue;
            expect(seen.has(other), `${kind(other)} = ${kind(item)}`).toBe(true);
            kinds.add(`${kind(other)} = ${kind(item)}`);
          }
        }
      }),
      // The seed is fixed, so the check below does not depend on chance.
      { numRuns: 150, seed: 190 },
    );
    // Guards the test itself: the collections do have such pairs.
    expect([...kinds]).toEqual(
      expect.arrayContaining([
        ...['Boolean = Boolean', 'String = String', 'Long = Long', 'Integer = Decimal'],
        ...['Decimal = Quantity', 'Integer = Quantity', 'Quantity = Quantity'],
        ...['Date = DateTime', 'DateTime = DateTime', 'Time = Time', 'Complex = Complex'],
        ...(model === undefined
          ? ['Date = String', 'String = DateTime', 'Time = String']
          : ['Quantity = Complex', 'Complex = Quantity']),
      ]),
    );
  });
});

// https://hl7.org/fhirpath/STU3/en/index.html#quantity-equality, in collections that are large
// enough for the index to be used.
describe('set operations on quantities in UCUM units', () => {
  const others = Array.from({ length: 40 }, (_, index) => `'other ${index}'`).join(' | ');

  it.each([
    ["1.0 'g'", "1000 'mg'", true],
    ["1 'g'", "1 'mg'", false],
    ["1 'mg'", "1 'm'", false], // undetermined: the units are not related
    ["0 'Cel'", "32 '[degF]'", true],
    ['1', "100 '%'", true], // an Integer converts to a Quantity in '1'
    ["1 'h'", '60 minutes', true],
    ['1 year', "1 'a'", false],
  ])('%s and %s are equal: %s', (a, b, expected) => {
    const same = expected ? 1 : 0;
    const count = (expression: string): unknown[] =>
      evaluate(null, `(${expression}).count()`, { units: ucum });
    expect(count(`${others} | ${a} | ${b}`)).toEqual([42 - same]);
    expect(count(`(${others} | ${a}).intersect(${others} | ${b})`)).toEqual([40 + same]);
    expect(count(`(${others} | ${a}).exclude(${others} | ${b})`)).toEqual([1 - same]);
    expect(count(`(${others}).combine(${a}).combine(${b}).distinct()`)).toEqual([42 - same]);
  });
});
