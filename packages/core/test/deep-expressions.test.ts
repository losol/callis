/**
 * Expressions as deep as the parser allows are analysed, compiled and evaluated within the call
 * stack of a browser or Node.js, in sync and async mode alike: no level may cost so much stack that
 * a tree within the 1,000-level limit raises a native `RangeError`
 * ([architecture: bounded work](../../../docs/architecture.md#security-and-robustness), [#244](https://github.com/losol/callis/issues/244)).
 * Vitest runs on Node's default stack of about 1 MB, which is also what browsers give.
 */
import { describe, expect, it } from 'vitest';
import {
  analyze,
  compile,
  type EvaluateOptions,
  type ExpressionNode,
  parse,
  type TraceEvent,
} from '../src/index.ts';
import { MODES } from './support/hook-modes.ts';
import { stubModel } from './support/stub-model.ts';

/** An expression that nests `open … close` around `innermost`, after an optional `head`. */
interface Shape {
  readonly head?: string;
  readonly open: string;
  readonly innermost: string;
  readonly close: string;
  /** The most times the shape nests within the parser's limit of 1,000 levels. */
  readonly levels: number;
}

function nested(shape: Shape, levels = shape.levels): string {
  const { head = '', open, innermost, close } = shape;
  return head + open.repeat(levels) + innermost + close.repeat(levels);
}

/**
 * A copy of the syntax tree, as a host builds one by hand. Analysing such a copy takes more stack
 * than analysing the parser's own tree, so the analysis tests use copies. It is copied with an
 * explicit stack: `structuredClone()` recurses, and overflows on a tree this deep in Node.js 22.
 */
function copied(expression: string): ExpressionNode {
  const root = {};
  const pending: [source: object, target: object][] = [[parse(expression), root]];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    const [source, target] = entry;
    for (const [key, value] of Object.entries(source)) {
      let copy: unknown = value;
      if (typeof value === 'object' && value !== null) {
        copy = Array.isArray(value) ? [] : {};
        pending.push([value, copy as object]);
      }
      Reflect.set(target, key, copy);
    }
  }
  return root as ExpressionNode;
}

const INPUT = { a: [1, 2], zero: [0] };

const SHAPES: readonly [string, Shape, unknown[]][] = [
  ['iif() results', { open: 'iif(true, ', innermost: '1', close: ')', levels: 999 }, [1]],
  [
    'iif() criteria',
    { open: 'iif(', innermost: 'true', close: ', true, false)', levels: 999 },
    [true],
  ],
  [
    'combine() arguments',
    { open: 'a.combine(', innermost: 'a', close: ')', levels: 999 },
    Array.from({ length: 1_000 }, () => [1, 2]).flat(),
  ],
  ['union() arguments', { open: 'a.union(', innermost: 'a', close: ')', levels: 999 }, [1, 2]],
  [
    'where() criteria',
    { head: 'a.', open: 'where(', innermost: '$this > 1', close: ')', levels: 998 },
    [2],
  ],
  [
    'select() projections',
    { head: 'a.', open: 'select(', innermost: '$this', close: ')', levels: 999 },
    [1, 2],
  ],
  [
    'exists() criteria',
    { head: 'a.', open: 'exists(', innermost: '$this > 1', close: ')', levels: 998 },
    [true],
  ],
  [
    'all() criteria',
    { head: 'a.', open: 'all(', innermost: '$this > 0', close: ')', levels: 998 },
    [true],
  ],
  [
    'repeat() projections',
    { head: 'a.', open: 'repeat(', innermost: '{}', close: ')', levels: 999 },
    [],
  ],
  [
    'trace() projections',
    { head: 'a.', open: "trace('x', ", innermost: '$this', close: ')', levels: 999 },
    [1, 2],
  ],
  ['indexers', { open: 'zero[', innermost: '0', close: ']', levels: 999 }, [0]],
  [
    'parenthesized operators',
    { open: '(', innermost: 'true', close: ' and true)', levels: 499 },
    [true],
  ],
  ['unary minus', { open: '-(', innermost: '1', close: ')', levels: 499 }, [-1]],
  [
    'type operations',
    { open: 'iif(true, ', innermost: 'a', close: ').ofType(Integer)', levels: 499 },
    [1, 2],
  ],
];

describe('analysis at the nesting limit', () => {
  const PATIENT = { model: stubModel, inputType: 'Patient' } as const;

  // Analysed first, while the analyzer is cold and its frames are largest. Nested repeat() takes
  // seconds under coverage: each level follows the types its projection reaches, within the
  // analysis's work budget.
  it.each<[string, Shape]>([
    [
      'where()',
      { head: 'name.', open: 'where(', innermost: 'given.exists()', close: ')', levels: 996 },
    ],
    ['select()', { head: 'name.', open: 'select(', innermost: 'given', close: ')', levels: 999 }],
    ['repeat()', { head: 'name.', open: 'repeat(', innermost: '{}', close: ')', levels: 999 }],
    ['iif()', { open: 'iif(true, ', innermost: 'name', close: ')', levels: 999 }],
  ])(
    'analyses nested %s on model types',
    (_label, shape) => {
      expect(analyze(copied(nested(shape)), PATIENT).diagnostics).toEqual([]);
    },
    30_000,
  );

  it('reports an unknown function at the innermost level', () => {
    const expression = nested({ open: 'iif(true, ', innermost: 'nope()', close: ')', levels: 998 });
    expect(analyze(copied(expression)).diagnostics).toEqual([
      expect.objectContaining({
        code: 'semantic/unknown-function',
        span: expect.objectContaining({ start: expression.indexOf('nope()') }),
      }),
    ]);
  });

  it('types the innermost level of lambdas with a model', () => {
    const expression = nested({
      head: 'name.',
      open: 'select(',
      innermost: 'given + 1',
      close: ')',
      levels: 998,
    });
    expect(analyze(copied(expression), PATIENT).diagnostics).toEqual([
      expect.objectContaining({
        code: 'semantic/type-mismatch',
        span: expect.objectContaining({ start: expression.indexOf('given + 1') }),
      }),
    ]);
  });

  it.each(SHAPES)('analyses %s with and without a model', (_label, shape) => {
    expect(analyze(copied(nested(shape))).diagnostics).toEqual([]);
    expect(analyze(nested(shape)).diagnostics).toEqual([]);
    // The shapes navigate elements that a Patient does not have, which the analysis reports.
    expect(() => analyze(copied(nested(shape)), PATIENT)).not.toThrow();
  });
});

describe('expressions at the nesting limit', () => {
  it.each(SHAPES)('nests %s as deep as the parser allows', (_label, shape) => {
    expect(() => parse(nested(shape))).not.toThrow();
    expect(() => parse(nested(shape, shape.levels + 1))).toThrow(
      expect.objectContaining({ code: 'syntax/nesting-limit' }),
    );
  });

  describe.each(MODES)('%s', (_mode, run) => {
    it.each(SHAPES)('evaluates %s', async (_label, shape, expected) => {
      expect(await run(INPUT, nested(shape))).toEqual(expected);
    });

    it('raises the error of the innermost level with its code and span', async () => {
      const shape: Shape = { open: 'iif(true, ', innermost: 'a.single()', close: ')', levels: 998 };
      const expression = nested(shape);
      const start = expression.indexOf('a.single()');
      await expect(run(INPUT, expression)).rejects.toMatchObject({
        code: 'eval/singleton-expected',
        span: { start, end: start + 'a.single()'.length },
      });
    });
  });

  it.each(SHAPES)('compiles and evaluates a copied tree of %s', async (_label, shape, expected) => {
    const compiled = compile(copied(nested(shape)));
    expect(compiled.evaluate(INPUT)).toEqual(expected);
    expect(await compiled.evaluateAsync(INPUT)).toEqual(expected);
  });

  it('evaluates one compiled expression again, in either mode', async () => {
    const compiled = compile(
      nested({ open: 'iif(true, ', innermost: '1', close: ')', levels: 999 }),
    );
    expect(compiled.evaluate(INPUT)).toEqual([1]);
    expect(compiled.evaluate(INPUT)).toEqual([1]);
    expect(await compiled.evaluateAsync(INPUT)).toEqual([1]);
  });

  it('calls the trace hook in the same order in sync and async mode', async () => {
    const shape: Shape = {
      head: 'a.',
      open: "trace('x', ",
      innermost: '$this',
      close: ')',
      levels: 999,
    };
    const compiled = compile(nested(shape));
    const traced = (events: TraceEvent[]): EvaluateOptions => ({
      hooks: {
        trace: (event) => {
          events.push(event);
        },
      },
    });
    const sync: TraceEvent[] = [];
    const async: TraceEvent[] = [];
    compiled.evaluate(INPUT, traced(sync));
    await compiled.evaluateAsync(INPUT, traced(async));
    // The outermost call traces its input once, and every level within traces each item.
    expect(sync).toHaveLength(1 + 2 * 998);
    expect(async).toEqual(sync);
  });
});
