/**
 * The parser, syntax trees, compiled expressions as input, `knownVariables` and the compile cache
 * of the public API ([T0038c](../../../docs/tasks/T0038c-public-parser-cache.md)). The checks of
 * hand-made trees are tested on their own in `src/parser/syntax-tree.test.ts`; these tests check
 * what the public entry point does with them.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { r4 } from '../../fhir-r4/src/index.ts';
import { r5 } from '../../fhir-r5/src/index.ts';
import {
  type AnalysisResult,
  analyze,
  type CacheOptions,
  type CompileCache,
  type CompiledExpression,
  type CompileOptions,
  compile,
  createCompileCache,
  type EvaluateOptions,
  type ExpressionNode,
  evaluate,
  evaluateAsync,
  FhirPathError,
  FhirPathEvaluationError,
  FhirPathSemanticError,
  FhirPathSyntaxError,
  type FhirPathValue,
  type ModelProvider,
  minimalUnitSystem,
  type ParseOptions,
  parse,
} from '../src/index.ts';

function caught(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** The code, span and expression of an error, and its formatted text. */
function described(action: () => unknown): unknown {
  const error = caught(action);
  if (!(error instanceof FhirPathError)) return error;
  return { code: error.code, span: error.span, expression: error.expression, text: error.format() };
}

/** Whether every object in a tree is frozen, walked without recursion. */
function isDeeplyFrozen(root: object): boolean {
  const pending: object[] = [root];
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    if (!Object.isFrozen(value)) return false;
    for (const child of Object.values(value)) {
      if (typeof child === 'object' && child !== null) pending.push(child);
    }
  }
  return true;
}

/** A chain of `depth` Member nodes built by hand, the root being the last step. */
function memberChain(depth: number): ExpressionNode {
  let node: ExpressionNode = {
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
      span: { start: 0, end: 2 * level + 1 },
    };
  }
  return node;
}

/** A model that counts its `getType()` calls, which analysis makes when it compiles. */
function countingModel(base: ModelProvider): { model: ModelProvider; calls: () => number } {
  let calls = 0;
  return {
    model: {
      ...base,
      getType(name) {
        calls++;
        return base.getType(name);
      },
    },
    calls: () => calls,
  };
}

// Synthetic data.
const patient = {
  resourceType: 'Patient',
  id: 'p1',
  active: true,
  name: [
    { use: 'official', given: ['Ada', 'Mina'], family: 'Lovelace' },
    { use: 'nickname', given: ['Ada'] },
  ],
  birthDate: '1815-12-10',
};

const observation = {
  resourceType: 'Observation',
  status: 'final',
  valueQuantity: { value: 72.5, unit: 'kg', system: 'http://unitsofmeasure.org', code: 'kg' },
};

/** Expressions with every node kind and literal type, a group, a comment and a line break. */
const EXPRESSIONS: readonly string[] = [
  "name.where(use = 'official').given",
  'name.given[1] | name.family',
  "(name.given.first() + ' ' + name.family).upper()",
  'name.select(given.count()).aggregateFree | $this.id',
  "birthDate < @1900 and active and 2 'cm' < 1 'm'",
  'name.where($index > 0).given.exists()',
  '-(1.5 * 2) div 1 mod 2',
  'active is Boolean and (active as Boolean) = true and %resource.id = id',
  "{} | 'x'.length() | @T10:30 | @2020-01-01T10:00Z | %`vs-x`",
  'name.given\n  // the first one\n  .first()',
];

// docs/tasks/T0038c-public-parser-cache.md: parse() returns the parser's frozen tree.
// https://hl7.org/fhirpath/N1/grammar.html
describe('parse()', () => {
  it('returns the syntax tree with the spans of its nodes', () => {
    const ast = parse("name.where(use = 'official')");
    expect(ast).toEqual({
      kind: 'FunctionCall',
      target: { kind: 'Identifier', name: 'name', delimited: false, span: { start: 0, end: 4 } },
      name: 'where',
      delimited: false,
      args: [
        {
          kind: 'Binary',
          op: '=',
          left: { kind: 'Identifier', name: 'use', delimited: false, span: { start: 11, end: 14 } },
          right: {
            kind: 'Literal',
            type: 'String',
            raw: "'official'",
            value: 'official',
            span: { start: 17, end: 27 },
          },
          span: { start: 11, end: 27 },
        },
      ],
      span: { start: 0, end: 28 },
    });
    expect(Object.getPrototypeOf(ast)).toBe(Object.prototype);
  });

  it('returns a frozen tree that cannot be changed', () => {
    const ast = parse("a.f(b is T, 'x')[0]");
    expect(isDeeplyFrozen(ast)).toBe(true);
    expect(() => {
      Object.assign(ast, { kind: 'Identifier' });
    }).toThrow(TypeError);
    expect(parse('a')).not.toBe(parse('a'));
  });

  it('raises the syntax errors of compile()', () => {
    for (const expression of ['Patient.', "'open", '1 +', '']) {
      const error = caught(() => parse(expression));
      expect(error).toBeInstanceOf(FhirPathSyntaxError);
      expect(described(() => parse(expression))).toEqual(described(() => compile(expression)));
    }
  });

  // docs/tasks/T0038-public-api-completion.md#acceptance-criteria: the #107 prerequisite. Each
  // step of a chain nests the chain before it one level deeper.
  const chains: [string, (length: number) => string][] = [
    ['member chain', (length) => `a${'.a'.repeat(length)}`],
    ['function call chain', (length) => `true${'.not()'.repeat(length)}`],
    ['indexer chain', (length) => `a${'[0]'.repeat(length)}`],
    ['left-associative and sequence', (length) => `true${' and true'.repeat(length)}`],
    ['left-associative + sequence', (length) => `1${' + 1'.repeat(length)}`],
    ['type operation chain', (length) => `true${' is Boolean'.repeat(length)}`],
  ];

  it.each(chains)('parses a %s at the nesting limit', (_label, make) => {
    expect(parse(make(999)).kind).not.toBe('Identifier');
  });

  it.each(chains)(
    'raises syntax/nesting-limit, not a RangeError, for a long %s',
    (_label, make) => {
      for (const length of [1_000, 50_000]) {
        const error = caught(() => parse(make(length)));
        expect(error).toBeInstanceOf(FhirPathSyntaxError);
        expect(error).toMatchObject({ code: 'syntax/nesting-limit' });
      }
    },
  );

  it('takes a lower maxDepth', () => {
    expect(parse('a.b', { maxDepth: 2 }).kind).toBe('Member');
    expect(caught(() => parse('a.b.c', { maxDepth: 2 }))).toMatchObject({
      code: 'syntax/nesting-limit',
    });
    expect(parse('a', { maxDepth: undefined } as never).kind).toBe('Identifier');
  });

  it.each<[string, unknown, unknown]>([
    ['an expression that is not a string', 1, {}],
    ['options that are not an object', 'a', 'deep'],
    ['an unknown option', 'a', { includeComments: true }],
    ['maxDepth 0', 'a', { maxDepth: 0 }],
    ['maxDepth above 1,000', 'a', { maxDepth: 1_001 }],
    ['a fractional maxDepth', 'a', { maxDepth: 1.5 }],
    ['a maxDepth that is not a number', 'a', { maxDepth: '10' }],
  ])('rejects %s with eval/invalid-argument', (_label, expression, options) => {
    const error = caught(() => parse(expression as never, options as never));
    expect(error).toBeInstanceOf(FhirPathEvaluationError);
    expect(error).toMatchObject({ code: 'eval/invalid-argument' });
  });
});

// docs/tasks/T0038c-public-parser-cache.md#acceptance-criteria: compile(parse(expression))
// evaluates like compile(expression).
describe('compile() and analyze() with a tree from parse()', () => {
  it.each(EXPRESSIONS)('compiles the tree of %s like its text', (expression) => {
    const ast = parse(expression);
    const fromTree = compile(ast);
    const fromText = compile(expression);
    expect(fromTree.expression).toBe(expression);
    expect(fromTree.ast).toBe(ast);
    expect(fromText.ast).toEqual(ast);
    expect(isDeeplyFrozen(fromText.ast)).toBe(true);
    for (const input of [patient, null, [patient, patient]]) {
      expect(described(() => fromTree.evaluate(input))).toEqual(
        described(() => fromText.evaluate(input)),
      );
      expect(described(() => fromTree.evaluate(input, { output: 'typed' }))).toEqual(
        described(() => fromText.evaluate(input, { output: 'typed' })),
      );
    }
    expect(analyze(ast)).toEqual(analyze(expression));
  });

  it.each([
    ['an unknown function', 'name.given.nothing()'],
    ['a type mismatch in strict mode', '(1 | 2) < 3'],
    ['an error on the second line', "name\n  .where(use = 'official').single(1)"],
    ['an evaluation error', "name.single().given | 'x'.toInteger(1, 2)"],
    ['an undefined variable', 'name.given | %missing'],
  ])('reports %s at the same place', (_label, expression) => {
    for (const options of [{}, { strict: true }]) {
      const expected = described(() => compile(expression, options).evaluate(patient));
      expect(expected).toMatchObject({ code: expect.any(String) });
      expect(described(() => compile(parse(expression), options).evaluate(patient))).toEqual(
        expected,
      );
      expect(analyze(parse(expression), options)).toEqual(analyze(expression, options));
    }
  });

  it('takes the compile options with a tree', () => {
    const ast = parse('Observation.triggeredBy');
    expect(caught(() => compile(ast, { model: r4, inputType: 'Observation' }))).toMatchObject({
      code: 'semantic/unknown-element',
    });
    expect(compile(ast, { model: r5, inputType: 'Observation' }).evaluate(observation)).toEqual([]);
    expect(analyze(ast, { model: r4, inputType: 'Observation' }).diagnostics).toEqual(
      analyze('Observation.triggeredBy', { model: r4, inputType: 'Observation' }).diagnostics,
    );
    expect(compile(parse('Observation.value'), { model: r4 }).evaluate(observation)).toEqual([
      observation.valueQuantity,
    ]);
  });

  it('compiles the ast of a compiled expression again, with its text', () => {
    const compiled = compile('name.given.first()');
    const again = compile(compiled.ast);
    expect(again.ast).toBe(compiled.ast);
    expect(again.expression).toBe('name.given.first()');
    expect(again.evaluate(patient)).toEqual(['Ada']);
  });
});

// docs/tasks/T0038c-public-parser-cache.md#decisions: a hand-made tree is untrusted input.
describe('compile() and analyze() with a tree built by hand', () => {
  const where: ExpressionNode = {
    kind: 'FunctionCall',
    target: { kind: 'Identifier', name: 'name', delimited: false, span: { start: 0, end: 4 } },
    name: 'where',
    delimited: false,
    args: [
      {
        kind: 'Binary',
        op: '=',
        left: { kind: 'Identifier', name: 'use', delimited: false, span: { start: 11, end: 14 } },
        right: {
          kind: 'Literal',
          type: 'String',
          raw: "'official'",
          value: 'official',
          span: { start: 17, end: 27 },
        },
        span: { start: 11, end: 27 },
      },
    ],
    span: { start: 0, end: 28 },
  };

  it('compiles a checked, frozen copy without a text', () => {
    const tree = structuredClone(where);
    const compiled = compile(tree);
    expect(compiled.evaluate(patient)).toEqual([patient.name[0]]);
    expect(compiled.expression).toBe('');
    expect(compiled.ast).toEqual(tree);
    expect(compiled.ast).not.toBe(tree);
    expect(isDeeplyFrozen(compiled.ast)).toBe(true);
    expect(Object.isFrozen(tree)).toBe(false);
    expect(compile(compiled.ast).ast).toBe(compiled.ast);
    expect(analyze(tree)).toEqual(analyze("name.where(use = 'official')"));
  });

  it('is not changed by a change to the tree after it was compiled', () => {
    const tree = structuredClone(where);
    const compiled = compile(tree);
    Object.assign(tree, { name: 'select' });
    expect(compiled.evaluate(patient)).toEqual([patient.name[0]]);
    expect(compiled.ast).toMatchObject({ name: 'where' });
  });

  it('treats a copy of a parsed tree as built by hand', () => {
    const compiled = compile(structuredClone(parse("name.where(use = 'official')")));
    expect(compiled.expression).toBe('');
    expect(compiled.evaluate(patient)).toEqual([patient.name[0]]);
    // A sub-tree of a parsed tree has no text of its own either.
    const ast = parse('name.given.first()');
    expect(
      compile(ast.kind === 'FunctionCall' && ast.target !== null ? ast.target : ast),
    ).toMatchObject({
      expression: '',
    });
  });

  it('reports the offsets of its spans on line 1, without an excerpt', () => {
    const call: ExpressionNode = {
      kind: 'FunctionCall',
      target: null,
      name: 'nothing',
      delimited: false,
      args: [],
      span: { start: 12, end: 21 },
    };
    const error = caught(() => compile(call));
    expect(error).toBeInstanceOf(FhirPathSemanticError);
    expect(error).toMatchObject({
      code: 'semantic/unknown-function',
      expression: '',
      span: { start: 12, end: 21, line: 1, column: 13 },
    });
    expect((error as FhirPathError).format()).toBe(
      'FhirPathSemanticError [semantic/unknown-function]: The function nothing() is not defined',
    );
    expect(analyze(call).diagnostics).toEqual([
      expect.objectContaining({ code: 'semantic/unknown-function', span: expect.any(Object) }),
    ]);
  });

  // docs/tasks/T0038-public-api-completion.md#acceptance-criteria: a hand-made tree deeper than
  // the limit is rejected before any recursive walk.
  it('compiles and evaluates a tree at the nesting limit', () => {
    expect(compile(memberChain(1_000)).evaluate({ a: { a: 1 } })).toEqual([]);
  });

  it.each([1_001, 100_000])(
    'rejects a tree %i levels deep with syntax/nesting-limit, never a RangeError',
    async (depth) => {
      const tree = memberChain(depth);
      const error = caught(() => compile(tree));
      expect(error).toBeInstanceOf(FhirPathSyntaxError);
      expect(error).toMatchObject({ code: 'syntax/nesting-limit' });
      expect(analyze(tree).diagnostics).toEqual([
        expect.objectContaining({ severity: 'error', code: 'syntax/nesting-limit' }),
      ]);
    },
  );

  it('rejects what is not a syntax tree with eval/invalid-argument', () => {
    const loop: Record<string, unknown> = {
      kind: 'Member',
      name: 'a',
      delimited: false,
      span: { start: 0, end: 1 },
    };
    loop.target = loop;
    for (const tree of [
      { kind: 'Lambda', span: { start: 0, end: 1 } },
      { kind: 1n, span: { start: 0, end: 1 } },
      { ...where, op: '=' },
      { kind: 'Unary', op: 1n, operand: where, span: { start: 0, end: 1 } },
      loop,
      { kind: 'Literal', type: 'Integer', raw: '9.5', span: { start: 0, end: 1 } },
      [],
    ]) {
      for (const action of [() => compile(tree as never), () => analyze(tree as never)]) {
        const error = caught(action);
        expect(error).toBeInstanceOf(FhirPathEvaluationError);
        expect(error).toMatchObject({ code: 'eval/invalid-argument' });
      }
    }
    for (const expression of [null, undefined, 1, true]) {
      expect(caught(() => compile(expression as never))).toMatchObject({
        code: 'eval/invalid-argument',
      });
      expect(caught(() => analyze(expression as never))).toMatchObject({
        code: 'eval/invalid-argument',
      });
    }
  });

  it('accepts an Integer literal beyond the 32-bit range, which raises when it is evaluated', () => {
    const tree = {
      kind: 'Literal',
      type: 'Integer',
      raw: '9'.repeat(12),
      span: { start: 0, end: 12 },
    };
    expect(caught(() => compile(tree as ExpressionNode).evaluate(null))).toMatchObject({
      code: 'eval/invalid-literal',
    });
  });

  // https://github.com/losol/callis/issues/239: values that JSON.stringify cannot write.
  // AGENTS.md: input is read through own properties only, never a prototype member.
  it('reads the identifiers of a type by their own elements, not by the array iterator', () => {
    const typeTest = (identifiers: unknown): unknown => {
      const span = { start: 0, end: 1 };
      return {
        kind: 'TypeOperation',
        op: 'is',
        operand: { kind: 'This', target: null, span },
        type: { kind: 'TypeSpecifier', identifiers, span },
        span,
      };
    };
    const disguised = ['Patient'];
    Object.defineProperty(disguised, Symbol.iterator, {
      value: function* () {
        yield 'Observation';
      },
    });
    const compiled = compile(typeTest(disguised) as never);
    const { ast } = compiled;
    expect(ast.kind === 'TypeOperation' ? ast.type.identifiers : []).toEqual(['Patient']);
    // An endless iterator is never called, so the check ends.
    const endless = ['Patient'];
    Object.defineProperty(endless, Symbol.iterator, {
      value: function* () {
        for (;;) yield 'Patient';
      },
    });
    expect(compile(typeTest(endless) as never).expression).toBe('');
    // A hole is not filled from the prototype.
    // biome-ignore lint/suspicious/noSparseArray: a hole is not a type name.
    for (const identifiers of [[, 'Patient'], [], ['Patient', 1], 'Patient']) {
      expect(caught(() => compile(typeTest(identifiers) as never))).toMatchObject({
        code: 'eval/invalid-argument',
      });
    }
  });

  it('describes a bigint or a cyclic value in its error without serializing it', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    for (const tree of [
      { kind: 1n, span: { start: 0, end: 1 } },
      { kind: loop, span: { start: 0, end: 1 } },
      { kind: 'Binary', op: loop, left: where, right: where, span: { start: 0, end: 1 } },
    ]) {
      const error = caught(() => compile(tree as never));
      expect(error).toBeInstanceOf(FhirPathEvaluationError);
      expect(error).toMatchObject({ code: 'eval/invalid-argument' });
    }
  });
});

describe('evaluate() and evaluateAsync() with a compiled expression', () => {
  it('evaluate it with the evaluation options', async () => {
    const compiled = compile('%prefix + name.given.first()');
    const options = { variables: { prefix: 'Dr ' } };
    expect(evaluate(patient, compiled, options)).toEqual(['Dr Ada']);
    expect(await evaluateAsync(patient, compiled, options)).toEqual(['Dr Ada']);
    expect(evaluate(null, compile('1.50'), { output: 'typed' })[0]?.toString()).toBe('1.50');
    expect(evaluate(null, compile('1.50'), { decimalOutput: 'string' })).toEqual(['1.50']);
  });

  it.each(['model', 'units', 'strict', 'inputType', 'lenient', 'knownVariables', 'cache'])(
    'rejects the %s option, which applies when an expression text is compiled',
    async (key) => {
      const compiled = compile('1');
      const options = { [key]: undefined } as never;
      expect(caught(() => evaluate(null, compiled, options))).toMatchObject({
        code: 'eval/invalid-argument',
      });
      await expect(evaluateAsync(null, compiled, options)).rejects.toMatchObject({
        code: 'eval/invalid-argument',
      });
      expect(caught(() => compiled.evaluate(null, options))).toMatchObject({
        code: 'eval/invalid-argument',
      });
      await expect(compiled.evaluateAsync(null, options)).rejects.toMatchObject({
        code: 'eval/invalid-argument',
      });
    },
  );

  it('accepts only a compiled expression that compile() made', async () => {
    const compiled = compile('1');
    for (const expression of [{ ...compiled }, Object.create(compiled), parse('1'), null, 1]) {
      expect(caught(() => evaluate(null, expression as never))).toMatchObject({
        code: 'eval/invalid-argument',
      });
      await expect(evaluateAsync(null, expression as never)).rejects.toMatchObject({
        code: 'eval/invalid-argument',
      });
    }
  });
});

// https://hl7.org/fhirpath/N1/#environment-variables: an undefined variable is an error.
// docs/tasks/T0038c-public-parser-cache.md#decisions: knownVariables reports it when compiling.
describe('the knownVariables compile option', () => {
  it('reports a variable that is neither listed nor an environment variable', () => {
    const options = { knownVariables: ['threshold'] };
    expect(
      compile('%threshold < 3', options).evaluate(null, { variables: { threshold: 1 } }),
    ).toEqual([true]);
    const error = caught(() => compile('%threshold < %limit', options));
    expect(error).toBeInstanceOf(FhirPathSemanticError);
    expect(error).toMatchObject({
      code: 'semantic/undefined-variable',
      span: { start: 13, end: 19 },
    });
    expect(analyze('%limit.where(%other).repeat(%limit)', options).diagnostics).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'semantic/undefined-variable',
        span: expect.objectContaining({ start: 0 }),
      }),
      expect.objectContaining({
        code: 'semantic/undefined-variable',
        span: expect.objectContaining({ start: 13 }),
      }),
      expect.objectContaining({
        code: 'semantic/undefined-variable',
        span: expect.objectContaining({ start: 28 }),
      }),
    ]);
    expect(caught(() => evaluate(null, '%limit', options))).toMatchObject({
      code: 'semantic/undefined-variable',
    });
  });

  it.each([
    '%context',
    '%ucum',
    '%resource',
    '%rootResource',
    '%sct',
    '%loinc',
    '%`vs-administrative-gender`',
    "%'ext-patient-birthTime'",
  ])('always knows the environment variable %s', (expression) => {
    expect(analyze(expression, { knownVariables: [] }).diagnostics).toEqual([]);
    expect(compile(expression, { knownVariables: [] }).evaluate(patient)).toHaveLength(1);
  });

  it.each(['%`vs-`', '%`ext-`', '%SCT', '%`constructor`', '%`__proto__`'])(
    'does not know %s, which no evaluation defines',
    (expression) => {
      expect(caught(() => compile(expression, { knownVariables: [] }))).toMatchObject({
        code: 'semantic/undefined-variable',
      });
      expect(caught(() => compile(expression).evaluate(null))).toMatchObject({
        code: 'eval/undefined-variable',
      });
    },
  );

  it('leaves variables to evaluation without it, and does not check what evaluation supplies', () => {
    const compiled = compile('%limit');
    expect(caught(() => compiled.evaluate(null))).toMatchObject({
      code: 'eval/undefined-variable',
    });
    const listed = compile('%limit', { knownVariables: ['limit'] });
    expect(caught(() => listed.evaluate(null))).toMatchObject({ code: 'eval/undefined-variable' });
    expect(listed.evaluate(null, { variables: { limit: 2, unused: 1 } })).toEqual([2]);
  });

  it('applies to analyze(), evaluateAsync() and a tree too', async () => {
    const options = { knownVariables: ['a'] };
    expect(analyze('%a + %b', options).diagnostics.map((d) => d.code)).toEqual([
      'semantic/undefined-variable',
    ]);
    await expect(evaluateAsync(null, '%b', options)).rejects.toMatchObject({
      code: 'semantic/undefined-variable',
    });
    expect(caught(() => compile(parse('%b'), options))).toMatchObject({
      code: 'semantic/undefined-variable',
    });
  });

  it.each<[string, unknown]>([
    ['a string', 'limit'],
    ['an array with a number', ['limit', 1]],
    ['an array with a hole', Object.assign([], { 1: 'limit', length: 2 })],
    ['null', null],
  ])('rejects %s with eval/invalid-argument', (_label, knownVariables) => {
    for (const action of [
      () => compile('1', { knownVariables } as never),
      () => analyze('1', { knownVariables } as never),
      () => evaluate(null, '1', { knownVariables } as never),
    ]) {
      expect(caught(action)).toMatchObject({ code: 'eval/invalid-argument' });
    }
  });
});

// docs/tasks/T0038c-public-parser-cache.md#acceptance-criteria: the cache never returns an
// expression compiled with other options, stays within its size, and can be turned off.
describe('the compile cache', () => {
  it('starts empty, with 1,000 places by default', () => {
    const cache = createCompileCache();
    expect(cache.maxSize).toBe(1_000);
    expect(cache.size).toBe(0);
    expect(Object.isFrozen(cache)).toBe(true);
    expect(Object.keys(cache).sort()).toEqual(['clear', 'maxSize', 'size']);
    expect(createCompileCache({ maxSize: 3 }).maxSize).toBe(3);
  });

  it.each<[string, unknown]>([
    ['a negative size', { maxSize: -1 }],
    ['a fractional size', { maxSize: 1.5 }],
    ['an unbounded size', { maxSize: Number.POSITIVE_INFINITY }],
    ['a size that is not a number', { maxSize: '10' }],
    ['an unknown option', { size: 10 }],
    ['options that are not an object', 10],
  ])('rejects %s with eval/invalid-argument', (_label, options) => {
    expect(caught(() => createCompileCache(options as never))).toMatchObject({
      code: 'eval/invalid-argument',
    });
  });

  // `{}.ofType(T)` asks the model for T when it is compiled, and evaluates without asking it.
  it('compiles an expression once for the same text and compile options', async () => {
    const { model, calls } = countingModel(r4);
    const cache = createCompileCache();
    const expression = '{}.ofType(Patient)';
    expect(evaluate(patient, expression, { model, cache })).toEqual([]);
    expect(calls()).toBeGreaterThan(0);
    expect(cache.size).toBe(1);
    const compiled = calls();
    // The evaluation options play no part in the key.
    expect(evaluate(patient, expression, { model, cache, output: 'typed' })).toEqual([]);
    expect(await evaluateAsync(null, expression, { model, cache, variables: { a: 1 } })).toEqual(
      [],
    );
    expect(
      evaluate([patient], expression, { model, cache, signal: new AbortController().signal }),
    ).toEqual([]);
    expect(calls()).toBe(compiled);
    expect(cache.size).toBe(1);
  });

  it('keeps at most maxSize expressions, forgetting the least recently used first', () => {
    const { model, calls } = countingModel(r4);
    const cache = createCompileCache({ maxSize: 2 });
    /** Whether evaluating `{}.ofType(type)` compiled it, rather than reusing it. */
    const compiles = (type: string): boolean => {
      const before = calls();
      evaluate(null, `{}.ofType(${type})`, { model, cache });
      return calls() > before;
    };
    expect(compiles('Patient')).toBe(true);
    expect(compiles('Observation')).toBe(true);
    expect(compiles('Patient')).toBe(false);
    expect(compiles('Encounter')).toBe(true);
    expect(cache.size).toBe(2);
    // Observation was the least recently used.
    expect(compiles('Patient')).toBe(false);
    expect(compiles('Encounter')).toBe(false);
    expect(compiles('Observation')).toBe(true);
    expect(compiles('Patient')).toBe(true);
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(compiles('Observation')).toBe(true);
  });

  it('keeps nothing with maxSize 0, which turns it off', () => {
    const { model, calls } = countingModel(r4);
    const cache = createCompileCache({ maxSize: 0 });
    evaluate(null, '{}.ofType(Patient)', { model, cache });
    const once = calls();
    evaluate(null, '{}.ofType(Patient)', { model, cache });
    expect(calls()).toBe(2 * once);
    expect(cache.size).toBe(0);
  });

  it('never gives an expression compiled with other compile options', () => {
    const cache = createCompileCache();
    const triggered = 'triggeredBy';
    // `Observation.triggeredBy` is an element of R5 only.
    expect(
      evaluate(observation, triggered, { model: r5, inputType: 'Observation', cache }),
    ).toEqual([]);
    expect(
      caught(() =>
        evaluate(observation, triggered, { model: r4, inputType: 'Observation', cache }),
      ),
    ).toMatchObject({
      code: 'semantic/unknown-element',
    });
    expect(evaluate(observation, triggered, { model: r4, cache })).toEqual([]);
    expect(
      caught(() =>
        evaluate(observation, triggered, { model: r4, inputType: ['Observation'], cache }),
      ),
    ).toMatchObject({
      code: 'semantic/unknown-element',
    });
    expect(evaluate(null, 'children().first()', { cache })).toEqual([]);
    expect(
      caught(() => evaluate(null, 'children().first()', { cache, strict: true })),
    ).toMatchObject({
      code: 'semantic/unordered-collection',
    });
    expect(evaluate(null, '%a', { cache, variables: { a: 1 } })).toEqual([1]);
    expect(caught(() => evaluate(null, '%a', { cache, knownVariables: ['b'] }))).toMatchObject({
      code: 'semantic/undefined-variable',
    });
    expect(evaluate(null, '%a', { cache, knownVariables: ['a'], variables: { a: 2 } })).toEqual([
      2,
    ]);
    const suffixed = 'Observation.valueQuantity.value';
    expect(
      evaluate(observation, suffixed, { model: r4, cache, lenient: { choiceSuffix: true } }),
    ).toEqual([72.5]);
    expect(
      caught(() =>
        evaluate(observation, suffixed, { model: r4, cache, lenient: { choiceSuffix: false } }),
      ),
    ).toMatchObject({ code: 'semantic/unknown-element' });
    // A unit system is part of the key by identity.
    const equal = { ...minimalUnitSystem, compare: (): 0 => 0 };
    const quantities = "1 'custom-a' = 2 'custom-b'";
    expect(evaluate(null, quantities, { cache, units: equal })).toEqual([true]);
    expect(evaluate(null, quantities, { cache })).toEqual([]);
    expect(evaluate(null, quantities, { cache, units: { ...equal } })).toEqual([true]);
  });

  it('keeps no expression that fails to compile', () => {
    const cache = createCompileCache();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(caught(() => evaluate(null, 'Patient.', { cache }))).toMatchObject({
        code: 'syntax/unexpected-token',
      });
      expect(caught(() => evaluate(null, 'nothing()', { cache }))).toMatchObject({
        code: 'semantic/unknown-function',
      });
    }
    expect(cache.size).toBe(0);
  });

  it('serves overlapping async evaluations', async () => {
    const cache = createCompileCache();
    const hooks = {
      resolve: async (reference: string) => ({ resourceType: 'Patient', id: reference }),
    };
    const results = await Promise.all(
      ['a', 'b', 'c'].map((id) => evaluateAsync(null, `'${id}'.resolve().id`, { cache, hooks })),
    );
    expect(results).toEqual([['a'], ['b'], ['c']]);
    await Promise.all(
      [1, 2].map((value) => evaluateAsync(null, '%v', { cache, variables: { v: value } })),
    );
    expect(cache.size).toBe(4);
  });

  it('is rejected where it does not apply, and must come from createCompileCache()', async () => {
    const cache = createCompileCache();
    expect(caught(() => compile('1', { cache } as never))).toMatchObject({
      code: 'eval/invalid-argument',
    });
    expect(caught(() => analyze('1', { cache } as never))).toMatchObject({
      code: 'eval/invalid-argument',
    });
    for (const fake of [
      { maxSize: 1, size: 0, clear() {} },
      { ...cache },
      Object.create(cache),
      null,
    ]) {
      expect(caught(() => evaluate(null, '1', { cache: fake as never }))).toMatchObject({
        code: 'eval/invalid-argument',
      });
      await expect(evaluateAsync(null, '1', { cache: fake as never })).rejects.toMatchObject({
        code: 'eval/invalid-argument',
      });
    }
    expect(evaluate(null, '1', { cache: undefined } as never)).toEqual([1]);
  });
});

describe('public types of the parser and the cache', () => {
  it('types parse(), tree input, compiled input and the cache', () => {
    expectTypeOf(parse).parameter(0).toEqualTypeOf<string>();
    expectTypeOf(parse).parameter(1).toEqualTypeOf<ParseOptions | undefined>();
    expectTypeOf(parse('1')).toEqualTypeOf<ExpressionNode>();
    expectTypeOf(compile(parse('1'))).toEqualTypeOf<CompiledExpression>();
    expectTypeOf(analyze(parse('1'))).toEqualTypeOf<AnalysisResult>();
    expectTypeOf<CompiledExpression['ast']>().toEqualTypeOf<ExpressionNode>();
    expectTypeOf<CompileOptions['knownVariables']>().toEqualTypeOf<readonly string[] | undefined>();
    expectTypeOf<CacheOptions['cache']>().toEqualTypeOf<CompileCache | undefined>();
    expectTypeOf<ParseOptions['maxDepth']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<keyof CompileCache>().toEqualTypeOf<'maxSize' | 'size' | 'clear'>();
    const compiled = compile('1');
    expectTypeOf(evaluate(null, compiled)).toEqualTypeOf<unknown[]>();
    expectTypeOf(evaluate(null, compiled, { output: 'typed' })).toEqualTypeOf<FhirPathValue[]>();
    expectTypeOf(evaluateAsync(null, compiled, { output: 'typed' })).toEqualTypeOf<
      Promise<FhirPathValue[]>
    >();
    const cache = createCompileCache({ maxSize: 10 });
    expectTypeOf(evaluate(null, '1', { cache, knownVariables: [] })).toEqualTypeOf<unknown[]>();
    const options: CompileOptions & EvaluateOptions & CacheOptions = { cache, output: 'plain' };
    expectTypeOf(evaluateAsync(null, '1', options)).toEqualTypeOf<Promise<unknown[]>>();
    // @ts-expect-error evaluate() takes a text or a compiled expression, not a tree
    caught(() => evaluate(null, parse('1')));
    // @ts-expect-error the size of a cache is a number
    caught(() => createCompileCache({ maxSize: '10' }));
    // @ts-expect-error knownVariables lists names
    caught(() => compile('1', { knownVariables: 'a' }));
  });
});
