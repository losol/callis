/**
 * Comparisons of JavaScript object graphs with a cycle, which a host can pass as the input or a
 * variable although JSON cannot express them ([#236](https://github.com/losol/callis/issues/236)).
 * They must raise `eval/limit-exceeded`, never overflow the call stack.
 *
 * @see https://github.com/losol/callis/blob/main/docs/architecture.md#security-and-robustness
 */
import { describe, expect, it } from 'vitest';
import { r4 } from '../../fhir-r4/src/index.ts';
import { type CompileOptions, evaluate, evaluateAsync, FhirPathError } from '../src/index.ts';

type Options = CompileOptions & { readonly variables: Readonly<Record<string, unknown>> };

/** The same outcome in both modes: the result, or the code of the error. */
async function outcome(expression: string, options: Options): Promise<unknown> {
  const run = async (action: () => unknown): Promise<unknown> => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof FhirPathError) return error.code;
      throw error;
    }
  };
  const sync = await run(() => evaluate(null, expression, options));
  expect(await run(() => evaluateAsync(null, expression, options))).toEqual(sync);
  return sync;
}

function cyclic(id: string): Record<string, unknown> {
  const node: Record<string, unknown> = { id };
  node.self = node;
  return node;
}

/** A Questionnaire with an item that holds itself twice: cyclic for the types of the model too. */
function cyclicQuestionnaire(linkId: string): Record<string, unknown> {
  const item: Record<string, unknown> = { linkId, type: 'group' };
  item.item = [item, item];
  return { resourceType: 'Questionnaire', status: 'draft', item: [item] };
}

// https://hl7.org/fhirpath/N1/#equality and the functions that compare items with it.
describe('comparing object graphs with a cycle', () => {
  const comparisons = [
    '%a = %b',
    '%a != %b',
    '%a ~ %b',
    '%a !~ %b',
    '%a | %b',
    '%a.union(%b)',
    '%a in %b',
    '%b contains %a',
    '%a.combine(%b).distinct()',
    '%a.combine(%b).isDistinct()',
    '%a.intersect(%b)',
    '%a.exclude(%b)',
    '%a.subsetOf(%b)',
    '%a.supersetOf(%b)',
    '%a.combine(%b).repeat($this)',
  ];

  it.each(comparisons)('raises eval/limit-exceeded for %s', async (expression) => {
    const plain = { variables: { a: cyclic('x'), b: cyclic('x') } };
    expect(await outcome(expression, plain)).toBe('eval/limit-exceeded');
    const typed = { a: cyclicQuestionnaire('1'), b: cyclicQuestionnaire('1') };
    expect(await outcome(expression, { model: r4, variables: typed })).toBe('eval/limit-exceeded');
  });

  it('compares the same object, and objects that differ, without following the cycle', async () => {
    const a = cyclic('x');
    expect(await outcome('%a = %b', { variables: { a, b: a } })).toEqual([true]);
    expect(await outcome('%a = %b', { variables: { a, b: cyclic('y') } })).toEqual([false]);
    expect(await outcome('%a ~ %b', { variables: { a, b: cyclic('y') } })).toEqual([false]);
    const variables = { a: cyclicQuestionnaire('1'), b: cyclicQuestionnaire('2') };
    expect(await outcome('%a = %b', { model: r4, variables })).toEqual([false]);
    expect(await outcome('%a ~ %b', { model: r4, variables })).toEqual([false]);
  });
});
