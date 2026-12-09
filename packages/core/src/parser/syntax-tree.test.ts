import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FhirPathEvaluationError, FhirPathSyntaxError } from '../errors/fhirpath-error.ts';
import type { ExpressionNode } from './ast.ts';
import { MAX_NESTING_DEPTH, parse } from './parser.ts';
import { childNodes, copyTree, freezeTree } from './syntax-tree.ts';

function caught(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** A tree as a host may build it: plain data, as JSON gives it. */
function plain(expression: string): unknown {
  return JSON.parse(JSON.stringify(parse(expression)));
}

/** A chain of `depth` Member nodes, the root being the deepest step. */
function memberChain(depth: number): Record<string, unknown> {
  let node: Record<string, unknown> = {
    kind: 'Identifier',
    name: 'a',
    delimited: false,
    span: { start: 0, end: 1 },
  };
  for (let level = 1; level < depth; level++) {
    node = {
      kind: 'Member',
      target: node,
      name: 'a',
      delimited: false,
      span: { start: 0, end: 1 },
    };
  }
  return node;
}

// Every kind of node and every literal type of the AST, with groups, comments and line breaks:
// https://hl7.org/fhirpath/N1/grammar.html, docs/tasks/T0002-parser.md#ast
const EXPRESSIONS: readonly string[] = [
  'true',
  "'a\\'b\\u0041'",
  '1',
  '1.50',
  '@2020',
  '@2020-01-02T10:30:00.123+01:00',
  '@T10:30',
  "5 'mg'",
  '2 /* in days */ days',
  '{ }',
  '`given name`',
  'name.given',
  'name.`given`',
  "name.where(use = 'official').given.first()",
  'f()',
  'a[0][1 + 1]',
  '-a.b + +1',
  'a and b or c xor d implies e',
  'a * b / c div d mod e - f & g | h',
  'a < b <= c > d >= e = f ~ g != h !~ i',
  'a in b contains c',
  'a is FHIR.Patient',
  '(a as Quantity).unit',
  'ofType(FHIR.Quantity)',
  "%resource.id | %`vs-x` | %'ext-y'",
  '$this.$index | $total | a.$this',
  '(  name  )\n  // a comment\n  .given',
];

describe('childNodes', () => {
  it.each<[string, string[]]>([
    ['a', []],
    ['%v', []],
    ['1', []],
    ['a.b', ['Identifier']],
    ['a.f(1, 2)', ['Identifier', 'Literal', 'Literal']],
    ['f(1)', ['Literal']],
    ['a[1]', ['Identifier', 'Literal']],
    ['-a', ['Identifier']],
    ['a and b', ['Identifier', 'Identifier']],
    ['a is String', ['Identifier']],
    ['$this', []],
    ['a.$index', ['Identifier']],
  ])('gives the sub-expressions of %s', (expression, kinds) => {
    expect(childNodes(parse(expression)).map((node) => node.kind)).toEqual(kinds);
  });
});

describe('freezeTree', () => {
  it('freezes every node, span and array of a parsed tree', () => {
    const tree = parse("a.f(b is T, 'x')[0]");
    freezeTree(tree);
    const pending: object[] = [tree];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      expect(Object.isFrozen(node)).toBe(true);
      for (const value of Object.values(node)) {
        if (typeof value === 'object' && value !== null) pending.push(value);
      }
    }
  });

  it('freezes a call with more arguments than a function call takes', () => {
    const tree = parse(`f(${'1, '.repeat(200_000)}1)`);
    freezeTree(tree);
    expect(Object.isFrozen(tree)).toBe(true);
  });
});

// docs/tasks/T0038c-public-parser-cache.md#decisions: a hand-made tree is checked and copied.
describe('copyTree', () => {
  it.each(EXPRESSIONS)('copies the tree of %s as the parser made it', (expression) => {
    const tree = plain(expression);
    const copy = copyTree(tree);
    expect(copy).toEqual(parse(expression));
    expect(copy).not.toBe(tree);
  });

  it('copies any tree the parser makes', () => {
    const operand = fc.letrec<{ expression: string }>((tie) => ({
      expression: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        fc.constantFrom('a', '%v', '$this', "'s'", '1.0', '@2020', "3 'mg'", '{}', 'true'),
        fc
          .tuple(tie('expression'), fc.constantFrom('.b', '.f()', '.$index', '[0]', ' is T.U'))
          .map(([target, step]) => target + step),
        fc
          .tuple(
            tie('expression'),
            fc.constantFrom(' + ', ' and ', ' | ', ' ~ '),
            tie('expression'),
          )
          .map((parts) => parts.join('')),
        tie('expression').map((value) => `-(${value})`),
        fc
          .tuple(tie('expression'), tie('expression'))
          .map(([first, second]) => `f(${first}, ${second})`),
      ),
    })).expression;
    fc.assert(
      fc.property(operand, (expression) => {
        expect(copyTree(plain(expression))).toEqual(parse(expression));
      }),
      { numRuns: 200 },
    );
  });

  it('keeps the spans and drops an optional field that is undefined', () => {
    const copy = copyTree({
      kind: 'Literal',
      type: 'Integer',
      raw: '7',
      value: undefined,
      span: { start: 10, end: 11 },
    });
    expect(copy).toEqual({
      kind: 'Literal',
      type: 'Integer',
      raw: '7',
      span: { start: 10, end: 11 },
    });
    expect(Object.hasOwn(copy, 'value')).toBe(false);
  });

  it('reads each property once, so a getter cannot change the tree after the check', () => {
    let reads = 0;
    const tree = {
      kind: 'Identifier',
      get name(): string {
        reads++;
        return reads === 1 ? 'a' : 'b';
      },
      delimited: false,
      span: { start: 0, end: 1 },
    };
    const copy = copyTree(tree);
    expect(copy).toMatchObject({ name: 'a' });
    expect(reads).toBe(1);
  });

  it('reads own properties only', () => {
    const inherited = Object.create({ kind: 'Identifier', name: 'a', delimited: false });
    inherited.span = { start: 0, end: 1 };
    expect(caught(() => copyTree(inherited))).toMatchObject({ code: 'eval/invalid-argument' });
  });

  const literal = (fields: Record<string, unknown>): Record<string, unknown> => ({
    kind: 'Literal',
    span: { start: 0, end: 1 },
    ...fields,
  });
  const identifier = {
    kind: 'Identifier',
    name: 'a',
    delimited: false,
    span: { start: 0, end: 1 },
  };
  const withHole: unknown[] = [];
  withHole[1] = identifier;
  const nodeOf = (fields: Record<string, unknown>): Record<string, unknown> => ({
    span: { start: 0, end: 1 },
    ...fields,
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'a'],
    ['an array', [identifier]],
    ['an unknown kind', nodeOf({ kind: 'Lambda' })],
    ['a kind that is not a string', nodeOf({ kind: 1n })],
    ['the kind of a type specifier', nodeOf({ kind: 'TypeSpecifier', identifiers: ['T'] })],
    ['an unknown property', { ...identifier, comment: 'x' }],
    ['a symbol property', { ...identifier, [Symbol('id')]: 1 }],
    ['a missing span', { kind: 'Identifier', name: 'a', delimited: false }],
    ['a span with a line', { ...identifier, span: { start: 0, end: 1, line: 1 } }],
    ['a span that ends before it starts', { ...identifier, span: { start: 2, end: 1 } }],
    ['a negative offset', { ...identifier, span: { start: -1, end: 1 } }],
    ['a fractional offset', { ...identifier, span: { start: 0.5, end: 1 } }],
    ['a name that is not a string', { ...identifier, name: 1 }],
    ['a missing delimited flag', nodeOf({ kind: 'Identifier', name: 'a' })],
    ['a member without a target', nodeOf({ kind: 'Member', name: 'a', delimited: false })],
    [
      'a member with a null target',
      nodeOf({ kind: 'Member', target: null, name: 'a', delimited: false }),
    ],
    [
      'a call whose args is not an array',
      nodeOf({ kind: 'FunctionCall', target: null, name: 'f', delimited: false, args: {} }),
    ],
    [
      'a call whose args has a hole',
      nodeOf({
        kind: 'FunctionCall',
        target: null,
        name: 'f',
        delimited: false,
        args: withHole,
      }),
    ],
    ['an unknown unary operator', nodeOf({ kind: 'Unary', op: '!', operand: identifier })],
    [
      'an unknown binary operator',
      nodeOf({ kind: 'Binary', op: '**', left: identifier, right: identifier }),
    ],
    [
      'a binary operator that is not a string',
      nodeOf({ kind: 'Binary', op: 1n, left: identifier, right: identifier }),
    ],
    [
      'an unknown type operator',
      nodeOf({
        kind: 'TypeOperation',
        op: 'of',
        operand: identifier,
        type: { kind: 'TypeSpecifier', identifiers: ['T'], span: { start: 0, end: 1 } },
      }),
    ],
    [
      'a type without identifiers',
      nodeOf({
        kind: 'TypeOperation',
        op: 'is',
        operand: identifier,
        type: { kind: 'TypeSpecifier', identifiers: [], span: { start: 0, end: 1 } },
      }),
    ],
    [
      'a type that is not a TypeSpecifier',
      nodeOf({ kind: 'TypeOperation', op: 'is', operand: identifier, type: identifier }),
    ],
    ['an Integer whose raw text is not one', literal({ type: 'Integer', raw: 'abc' })],
    ['an Integer whose raw text is a Decimal', literal({ type: 'Integer', raw: '1.5' })],
    ['an Integer whose raw text BigInt() would read', literal({ type: 'Integer', raw: '0x10' })],
    ['an empty Integer', literal({ type: 'Integer', raw: '' })],
    ['a negative Integer', literal({ type: 'Integer', raw: '-1' })],
    ['an Integer with whitespace', literal({ type: 'Integer', raw: ' 1' })],
    ['a Boolean whose raw text is not one', literal({ type: 'Boolean', raw: 'yes' })],
    ['a Date whose raw text is a Time', literal({ type: 'Date', raw: '@T10:00' })],
    [
      'a String whose value is not its raw text',
      literal({ type: 'String', raw: "'a'", value: 'b' }),
    ],
    ['a String without its value', literal({ type: 'String', raw: "'a'" })],
    ['an Integer with a unit', literal({ type: 'Integer', raw: '5', unit: 'mg' })],
    [
      'a Quantity with another unit',
      literal({ type: 'Quantity', raw: "5 'mg'", number: '5', unit: 'g' }),
    ],
    ['an unknown literal type', literal({ type: 'Long', raw: '1L' })],
    ['a literal whose raw text is not a string', literal({ type: 'Integer', raw: 1 })],
  ])('rejects %s with eval/invalid-argument', (_label, tree) => {
    const error = caught(() => copyTree(tree));
    expect(error).toBeInstanceOf(FhirPathEvaluationError);
    expect(error).toMatchObject({ code: 'eval/invalid-argument' });
  });

  it('rejects a node that appears twice, also one in a cycle, without walking it again', () => {
    const shared = { ...identifier };
    const twice = nodeOf({ kind: 'Binary', op: 'and', left: shared, right: shared });
    expect(caught(() => copyTree(twice))).toMatchObject({ code: 'eval/invalid-argument' });
    const loop: Record<string, unknown> = nodeOf({ kind: 'Member', name: 'a', delimited: false });
    loop.target = loop;
    expect(caught(() => copyTree(loop))).toMatchObject({ code: 'eval/invalid-argument' });
    // Spans, types and their identifiers are data, not nodes, and may be shared.
    const span = { start: 0, end: 1 };
    const type = { kind: 'TypeSpecifier', identifiers: ['T'], span };
    expect(
      copyTree(
        nodeOf({
          kind: 'Binary',
          op: 'and',
          left: { kind: 'TypeOperation', op: 'is', operand: { ...identifier, span }, type, span },
          right: { kind: 'TypeOperation', op: 'as', operand: { ...identifier, span }, type, span },
        }),
      ),
    ).toMatchObject({ kind: 'Binary' });
  });

  // docs/tasks/T0038-public-api-completion.md#acceptance-criteria: a hand-made tree deeper than
  // the limit is rejected before any recursive walk.
  it('accepts a tree at the nesting limit', () => {
    expect(copyTree(memberChain(MAX_NESTING_DEPTH))).toMatchObject({ kind: 'Member' });
  });

  it.each([MAX_NESTING_DEPTH + 1, 100_000])(
    'raises syntax/nesting-limit, not a RangeError, for a tree %i levels deep',
    (depth) => {
      const error = caught(() => copyTree(memberChain(depth)));
      expect(error).toBeInstanceOf(FhirPathSyntaxError);
      expect(error).toMatchObject({ code: 'syntax/nesting-limit', expression: '' });
    },
  );

  it('raises syntax/nesting-limit for a deep left-associative sequence built by hand', () => {
    let node: unknown = {
      kind: 'Literal',
      type: 'Boolean',
      raw: 'true',
      span: { start: 0, end: 4 },
    };
    for (let index = 0; index < 50_000; index++) {
      node = {
        kind: 'Binary',
        op: 'and',
        left: node,
        right: { kind: 'Literal', type: 'Boolean', raw: 'true', span: { start: 0, end: 4 } },
        span: { start: 0, end: 4 },
      };
    }
    expect(caught(() => copyTree(node))).toMatchObject({ code: 'syntax/nesting-limit' });
  });

  it('does not freeze the copy', () => {
    const copy: ExpressionNode = copyTree(plain('a.b'));
    expect(Object.isFrozen(copy)).toBe(false);
  });
});
