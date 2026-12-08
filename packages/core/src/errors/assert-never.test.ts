import { describe, expect, it } from 'vitest';
import { assertNever } from './assert-never.ts';
import { describeValue } from './describe-value.ts';
import { FhirPathEvaluationError } from './fhirpath-error.ts';

function caught(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

const loop: Record<string, unknown> = {};
loop.self = loop;
const throwingJson = {
  toJSON(): never {
    throw new Error('toJSON failed');
  },
};

// https://github.com/losol/callis/issues/239: a value that JSON.stringify cannot write must not
// replace the invalid-argument error with a TypeError.
describe('assertNever', () => {
  it.each([
    ['a bigint', 1n, 'a value of type bigint'],
    ['a cyclic object', loop, 'a value of type object'],
    ['an object with a throwing toJSON()', throwingJson, 'a value of type object'],
    ['a symbol', Symbol('kind'), 'a value of type symbol'],
    ['a string', 'Foo', '"Foo"'],
    ['undefined', undefined, 'undefined'],
  ])('raises eval/invalid-argument for %s', (_label, value, described) => {
    const error = caught(() => assertNever(value as never, 'expression node'));
    expect(error).toBeInstanceOf(FhirPathEvaluationError);
    expect(error).toMatchObject({
      code: 'eval/invalid-argument',
      message: `Unexpected expression node: ${described}`,
    });
  });
});

describe('describeValue', () => {
  it('never calls into the value', () => {
    const hostile = new Proxy(
      {},
      {
        get(): never {
          throw new Error('read');
        },
      },
    );
    expect(describeValue(hostile)).toBe('a value of type object');
    expect(describeValue(null)).toBe('null');
    expect(describeValue([])).toBe('an array');
    expect(describeValue(1)).toBe('a value of type number');
  });
});
