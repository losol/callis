/** Packs the built core and checks a clean ESM/TypeScript consumer without workspace aliases. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), 'callis-public-api-'));
try {
  for (const name of ['core', 'ucum']) {
    execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', temporary], {
      cwd: join(root, 'packages', name),
      stdio: 'pipe',
    });
    const archive = readdirSync(temporary).find(
      (file) => file.startsWith(`callis-${name}-`) && file.endsWith('.tgz'),
    );
    if (archive === undefined) throw new Error(`npm pack produced no ${name} archive`);
    const installed = join(temporary, 'node_modules/@callis', name);
    mkdirSync(installed, { recursive: true });
    execFileSync('tar', [
      '-xzf',
      join(temporary, archive),
      '--strip-components=1',
      '-C',
      installed,
    ]);
  }
  writeFileSync(join(temporary, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  writeFileSync(
    join(temporary, 'consumer.mts'),
    `
import assert from 'node:assert/strict';
import * as core from '@callis/core';
import { ucum } from '@callis/ucum';
assert.deepEqual(Object.keys(core).sort(), [
  'Decimal', 'MAX_DECIMAL_DIGITS', 'minimalUnitSystem', 'analyze', 'compile', 'evaluate', 'evaluateAsync', 'parseJson', 'JsonNumber',
  'DateValue', 'DateTimeValue', 'TimeValue', 'Quantity', 'isFhirPathNode', 'parse', 'createCompileCache',
  'FhirPathError', 'FhirPathSyntaxError', 'FhirPathSemanticError', 'FhirPathEvaluationError'
].sort());
const lossless = core.parseJson('{"rows": [{"value": 1.50}]}');
assert.deepEqual(core.evaluate(lossless, 'rows.value', { decimalOutput: 'string' }), ['1.50']);
assert.deepEqual(core.evaluate(lossless, 'rows.value'), [1.5]);
assert.ok(lossless.rows[0].value instanceof core.JsonNumber);
// T0038d: typed output gives the engine's own value classes, and nodes for the input.
const [typedDecimal, typedDate, typedTime, typedQuantity] = core.evaluate(null, "1.50 | @2020-02 | @T10:30 | 3 'mg'", { output: 'typed' });
assert.ok(typedDecimal instanceof core.Decimal);
assert.equal(typedDecimal.toString(), '1.50');
assert.ok(typedDate instanceof core.DateValue);
assert.equal(typedDate.precision, 'month');
assert.ok(typedTime instanceof core.TimeValue);
assert.ok(typedQuantity instanceof core.Quantity);
assert.ok(core.evaluate(null, '@2020-01-01T10:00Z', { output: 'typed' })[0] instanceof core.DateTimeValue);
const typedNode = core.evaluate({ rows: [{ value: 1.5 }] }, 'rows.value', { output: 'typed' })[0];
assert.ok(core.isFhirPathNode(typedNode));
assert.ok(!core.isFhirPathNode(typedDecimal));
assert.ok(Object.isFrozen(typedNode));
assert.throws(() => new core.DateValue({ year: 2020, month: 13 }, 'month'), error => error.code === 'eval/invalid-argument');
assert.equal(typedNode.value, 1.5);
assert.equal(typedNode.type, undefined);
assert.ok(typedNode.systemValue() instanceof core.Decimal);
assert.deepEqual(core.evaluate(null, '%q * 2', { variables: { q: typedQuantity }, decimalOutput: 'string' }),
  [{ value: '6', unit: 'mg', system: 'http://unitsofmeasure.org', code: 'mg' }]);
assert.throws(() => core.evaluate(null, '1', { output: 'typed', decimalOutput: 'string' }), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.evaluate(null, '1', { output: 'json' }), error => error.code === 'eval/invalid-argument');
assert.throws(() => new core.Quantity(1, 'mg'), error => error.code === 'eval/invalid-argument');
assert.equal(core.DateTimeValue.fromDate(core.DateValue.create({ year: 2020 })).toString(), '2020');
assert.throws(() => core.parseJson('{'), error => error.code === 'eval/invalid-json');
assert.deepEqual(core.evaluate({ name: [{ given: ['Ada'] }] }, 'name.given'), ['Ada']);
assert.deepEqual(core.evaluate({ rows: [{ value: 1 }, { value: 2 }] }, 'rows.where(value > 1).value'), [2]);
assert.deepEqual(core.compile('rows.where($index = 0).value').evaluate({ rows: [{ value: 3 }, { value: 4 }] }), [3]);
assert.throws(() => core.evaluate({ rows: [1] }, 'rows.where(true | false)'), error => error.code === 'eval/singleton-expected');
const compiled = core.compile('%value', { units: core.minimalUnitSystem });
assert.deepEqual(compiled.evaluate(null, {
  variables: { value: core.Decimal.parse('9007199254740993.1200') }, decimalOutput: 'string'
}), ['9007199254740993.1200']);
assert.equal(JSON.stringify(core.evaluate(null, "1.200 'mg'", { decimalOutput: 'string' })),
  '[{"value":"1.200","unit":"mg","system":"http://unitsofmeasure.org","code":"mg"}]');
assert.deepEqual(core.evaluate(null, '{}.first()'), []);
assert.deepEqual(core.evaluate(null, '{}.single()'), []);
const selected = { rows: [{ value: 3 }, { value: 1 }] };
assert.equal(core.evaluate(selected, 'rows.first()')[0], selected.rows[0]);
assert.equal(core.compile('rows.where(value = 1).single()').evaluate(selected)[0], selected.rows[1]);
assert.throws(() => core.evaluate(selected, 'rows.single()'), error => error.code === 'eval/singleton-expected');
assert.throws(() => core.compile('first(1)'), error => error.code === 'semantic/wrong-arity');
assert.equal(core.evaluate(selected, 'rows.last()')[0], selected.rows[1]);
assert.deepEqual(core.evaluate(null, '(0 | 1 | 2).tail()'), [1, 2]);
assert.deepEqual(core.evaluate(null, '(0 | 1 | 2).skip(1).take(1)'), [1]);
assert.deepEqual(core.evaluate(null, '(0 | 1 | 2).skip({})'), []);
assert.equal(core.evaluate(selected, 'rows.skip(1)')[0], selected.rows[1]);
assert.throws(() => core.evaluate(null, "(0 | 1).take('1')"), error => error.code === 'semantic/type-mismatch');
assert.throws(() => core.compile('skip()'), error => error.code === 'semantic/wrong-arity');
assert.deepEqual(core.evaluate(null, '(1 | 2 | 3).intersect(3 | 2 | 4)'), [2, 3]);
assert.deepEqual(core.evaluate(null, '1.combine(1).combine(2).exclude(2)'), [1, 1]);
assert.deepEqual(core.evaluate(null, '1.combine(1).union(2 | 1)'), [1, 2]);
assert.deepEqual(core.evaluate(null, '(1 | 2).combine(2)'), [1, 2, 2]);
assert.equal(core.evaluate(selected, 'rows.exclude(rows.first())')[0], selected.rows[1]);
assert.throws(() => core.compile('combine(1, true)'), error => error.code === 'semantic/wrong-arity');
assert.deepEqual(core.evaluate(null, '{}.empty()'), [true]);
assert.deepEqual(core.evaluate(selected, 'rows.all(value > 0)'), [true]);
assert.deepEqual(core.evaluate(null, 'true.combine(false).allTrue()'), [false]);
assert.throws(() => core.evaluate(null, "'a'.anyTrue()"), error => error.code === 'semantic/type-mismatch');
assert.deepEqual(core.analyze("1 + 'a'").diagnostics.map(d => [d.severity, d.code]), [['warning', 'semantic/type-mismatch']]);
assert.deepEqual(core.analyze("'a'.abs()").diagnostics.map(d => [d.severity, d.code]), [['error', 'semantic/type-mismatch']]);
assert.throws(() => core.compile("1 + 'a'", { strict: true }), error => error.code === 'semantic/type-mismatch');
assert.deepEqual(core.analyze('@2020-01-01 + 1.5 days').diagnostics.map(d => [d.severity, d.code]), [['warning', 'semantic/fraction-ignored']]);
assert.deepEqual(core.evaluate(null, '@2020-01-01 + 1.5 days', { strict: true }), ['2020-01-02']);
assert.throws(() => core.compile("(1 | 2) < 3", { strict: true }), error => error.code === 'semantic/singleton-expected');
assert.throws(() => core.compile("children()[0]", { strict: true }), error => error.code === 'semantic/unordered-collection');
assert.deepEqual(core.evaluate(null, '(1 | 2).subsetOf(3 | 2 | 1)'), [true]);
assert.deepEqual(core.evaluate(null, '(1 | 2).supersetOf(3)'), [false]);
assert.deepEqual(core.evaluate(null, "'a'.combine('b').combine('a').distinct()"), ['b', 'a']);
const repeated = { rows: [{ value: 1 }, { value: 1 }] };
assert.equal(core.evaluate(repeated, 'rows.distinct()')[0], repeated.rows[1]);
assert.deepEqual(core.evaluate(null, '@2020.combine(@2020-01-01).isDistinct()'), [true]);
assert.throws(() => core.compile('all()'), error => error.code === 'semantic/wrong-arity');
assert.deepEqual(core.evaluate(selected, 'rows.select(value * 2)'), [6, 2]);
assert.deepEqual(core.evaluate({ item: [{ id: 'a', item: [{ id: 'b' }] }] }, 'repeat(item).id'), ['a', 'b']);
assert.throws(() => core.evaluate(null, "'x'.repeat($this & 'x')"), error => error.code === 'eval/limit-exceeded');
const mixed = [{ resourceType: 'Patient' }, { resourceType: 'Observation' }];
assert.equal(core.evaluate(mixed, 'ofType(Patient)')[0], mixed[0]);
assert.throws(() => core.evaluate(null, '{}.ofType(FHIR.Patient)'), error => error.code === 'eval/unknown-type');
const tree = { resourceType: 'Basic', a: { b: 1 }, _a: { id: 'x' }, c: 2 };
assert.deepEqual(core.evaluate(tree, 'children().count()'), [2]);
assert.deepEqual(core.evaluate(tree, 'descendants().where($this is Integer)'), [1, 2]);
assert.equal(core.evaluate(tree, "a.trace('a')")[0], tree.a);
assert.deepEqual(core.evaluate(null, 'now() = now() and today() = today()'), [true]);
assert.deepEqual(core.evaluate(null, '{}.count()'), [0]);
assert.deepEqual(core.evaluate(null, '{}.exists()'), [false]);
const rows = { rows: [{ flag: false }, { flag: true }, { flag: [true, false] }] };
assert.deepEqual(core.compile('rows.exists(flag)').evaluate(rows), [true]);
assert.deepEqual(core.evaluate({ rows: [{ value: 1 }, { value: 2 }] }, 'rows.where(value > 1).count()'), [1]);
assert.deepEqual(core.evaluate(null, "iif(true, 'lazy', %missing)"), ['lazy']);
assert.deepEqual(core.evaluate(null, '1.0.toString()'), ['1.0']);
assert.deepEqual(core.evaluate(null, "'2015-02-04T14:34'.toDateTime()"), ['2015-02-04T14:34']);
assert.deepEqual(core.evaluate(null, "'1.a'.convertsToDecimal()"), [false]);
assert.deepEqual(core.evaluate(null, "'4 days'.toQuantity('h')", { units: ucum }),
  [{ value: 96, unit: 'h', system: 'http://unitsofmeasure.org', code: 'h' }]);
assert.throws(() => core.evaluate(null, '(1 | 2).toInteger()'), error => error.code === 'eval/singleton-expected');
assert.deepEqual(core.evaluate({ name: 'Ada' }, 'name.upper()'), ['ADA']);
const container = { resourceType: 'Patient', id: 'p', contained: [{ resourceType: 'Organization', id: 'o' }],
  managingOrganization: { reference: '#o' } };
assert.deepEqual(core.evaluate(container, 'managingOrganization.resolve().id | %rootResource.id | %sct'),
  ['o', 'p', 'http://snomed.info/sct']);
assert.deepEqual(core.evaluate(container.contained[0], '%resource.id | %rootResource.id', { rootResource: container }),
  ['o', 'p']);
assert.deepEqual(core.evaluate(null, "'a🔥b'.length()"), [3]);
assert.throws(() => core.evaluate(null, "'a'.matches('(')"), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.compile('intentionallyMissingFunction()'), core.FhirPathSemanticError);
assert.throws(() => core.evaluate(null, '%missing'), core.FhirPathEvaluationError);
assert.equal(core.Decimal.name, 'Decimal');
const converted = ucum.convert(core.Decimal.ONE, 'kg', 'g');
assert.ok(converted instanceof core.Decimal);
assert.equal(converted.toString(), '1000');
for (const [expression, ErrorClass] of [
  ['Patient.', core.FhirPathSyntaxError],
  ['intentionallyMissingFunction()', core.FhirPathSemanticError],
  ['%missing', core.FhirPathEvaluationError],
]) {
  assert.throws(() => core.evaluate(null, expression), (error) => {
    assert.ok(error instanceof core.FhirPathError);
    assert.ok(error instanceof ErrorClass);
    assert.equal(error.name, ErrorClass.name);
    assert.equal(error.expression, expression);
    assert.equal(error.span.line, 1);
    assert.ok(error.format().includes(error.code));
    return true;
  });
}
// T0038a: data that a model has no type for is navigated by its keys; #60: a model's namespace
// must not be empty or System.
const model = (namespace) => ({ namespace, version: '1', getType() {}, getRootType() {}, getElement() {},
  getElements() { return []; }, isSubtypeOf() { return false; }, getSystemType() {} });
assert.deepEqual(core.evaluate({ id: 'a' }, 'id', { model: model('Test') }), ['a']);
for (const namespace of ['System', '']) {
  assert.throws(() => core.compile('1', { model: model(namespace) }), error => error.code === 'eval/invalid-argument');
}
assert.throws(() => core.compile('id', { inputType: 'Patient' }), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.compile('id', { lenient: { other: true } }), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.compile('1', { functions: {} }), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.compile(42), (error) => {
  assert.ok(error.stack.includes('src/api/public-api.ts'));
  return error.code === 'eval/invalid-argument';
});
// T0038b: async evaluation, host hooks, the signal, the clock and the limits.
const remote = { resourceType: 'Organization', id: 'o1', name: 'Acme' };
const referring = { resourceType: 'Patient', managingOrganization: { reference: 'Organization/o1' } };
const asyncHooks = { resolve: async (reference) => (reference === 'Organization/o1' ? remote : undefined) };
assert.deepEqual(await core.evaluateAsync(referring, 'managingOrganization.resolve().name', { hooks: asyncHooks }), ['Acme']);
assert.deepEqual(await core.compile('managingOrganization.resolve().name')
  .evaluateAsync(referring, { hooks: asyncHooks, concurrency: 2 }), ['Acme']);
assert.deepEqual(core.evaluate(referring, 'managingOrganization.resolve().name', { hooks: { resolve: () => remote } }), ['Acme']);
assert.throws(() => core.evaluate(referring, 'managingOrganization.resolve()', { hooks: asyncHooks }),
  error => error instanceof core.FhirPathEvaluationError && error.code === 'eval/async-in-sync');
const traced = [];
assert.deepEqual(core.evaluate(null, "1.50.trace('t')", { hooks: { trace: (event) => { traced.push(event); } }, decimalOutput: 'string' }), ['1.50']);
assert.deepEqual(traced.map((event) => [event.name, event.values]), [['t', ['1.50']]]);
const terminology = { memberOf: (coded) => coded.codings.some((coding) => coding.code === 'M') };
assert.deepEqual(core.evaluate({ code: 'M' }, "code.memberOf('http://example.org/vs')", { hooks: { terminology } }), [true]);
const regex = (pattern, flags) => {
  const compiled = new RegExp(pattern, flags);
  return { test: (text) => compiled.test(text), matchAll: (text) => text.matchAll(new RegExp(pattern, flags + 'g')) };
};
assert.deepEqual(core.evaluate(null, "'ab'.matches('^a')", { hooks: { regex } }), [true]);
const controller = new AbortController();
controller.abort('stop');
await assert.rejects(core.evaluateAsync(null, '1', { signal: controller.signal }),
  error => error.code === 'eval/aborted' && error.cause === 'stop');
assert.deepEqual(core.evaluate(null, 'today()', { now: new Date('2026-01-02T00:00:00Z') }), ['2026-01-02']);
const loop = {};
loop.self = loop;
assert.throws(() => core.evaluate(loop, 'descendants()', { limits: { maxCollectionSize: 100 } }), error => error.code === 'eval/limit-exceeded');
await assert.rejects(core.evaluateAsync(loop, 'descendants()'), error => error.code === 'eval/limit-exceeded');
assert.throws(() => core.evaluate(null, "'ab' & 'cd'", { limits: { maxStringLength: 3 } }), error => error.code === 'eval/limit-exceeded');
await assert.rejects(core.evaluateAsync(null, "'x'.repeat($this & $this)"), error => error.code === 'eval/limit-exceeded');
await assert.rejects(core.evaluateAsync(null, 'Patient.'), error => error.code === 'syntax/unexpected-token');
assert.throws(() => core.evaluate(null, '1', { hooks: { warning() {} } }), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.evaluate(null, '1', { limits: { maxDepth: 1 } }), error => error.code === 'eval/invalid-argument');
// T0038c: the parser's frozen tree, tree input, compiled input, knownVariables and the cache.
const parsedTree = core.parse("name.where(use = 'official')\\n  .given");
assert.ok(Object.isFrozen(parsedTree) && Object.isFrozen(parsedTree.target) && Object.isFrozen(parsedTree.span));
const fromTree = core.compile(parsedTree);
assert.equal(fromTree.ast, parsedTree);
assert.equal(fromTree.expression, "name.where(use = 'official')\\n  .given");
assert.deepEqual(core.evaluate({ name: [{ use: 'official', given: ['Ada'] }] }, fromTree), ['Ada']);
assert.throws(() => core.evaluate(null, fromTree, { strict: true }), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.evaluate(null, { ...fromTree }), error => error.code === 'eval/invalid-argument');
const handMade = core.compile(JSON.parse(JSON.stringify(core.parse('name.given'))));
assert.equal(handMade.expression, '');
assert.deepEqual(handMade.evaluate({ name: [{ given: ['Ada'] }] }), ['Ada']);
let deepTree = { kind: 'Identifier', name: 'a', delimited: false, span: { start: 0, end: 1 } };
for (let level = 0; level < 100000; level++) deepTree = { kind: 'Member', target: deepTree, name: 'a', delimited: false, span: { start: 0, end: 1 } };
assert.throws(() => core.compile(deepTree), error => error.code === 'syntax/nesting-limit');
assert.throws(() => core.parse('a' + '.a'.repeat(50000)), error => error.code === 'syntax/nesting-limit');
assert.throws(() => core.compile({ kind: 1n, span: { start: 0, end: 1 } }), error => error.code === 'eval/invalid-argument');
assert.throws(() => core.compile('%limt', { knownVariables: ['limit'] }), error => error.code === 'semantic/undefined-variable');
const compileCache = core.createCompileCache({ maxSize: 1 });
assert.deepEqual(core.evaluate({ a: 1 }, 'a', { cache: compileCache }), [1]);
assert.deepEqual(core.evaluate({ a: 2 }, 'a', { cache: compileCache, variables: { b: 1 } }), [2]);
assert.equal(compileCache.size, 1);
assert.deepEqual(await core.evaluateAsync({ b: 3 }, 'b', { cache: compileCache }), [3]);
assert.equal(compileCache.size, 1);
assert.throws(() => core.compile('1', { cache: compileCache }), error => error.code === 'eval/invalid-argument');
${
  process.argv.includes('--operators')
    ? `
assert.deepEqual(core.evaluate(null, '0.1 + 0.2', { decimalOutput: 'string' }), ['0.3']);
assert.deepEqual(core.evaluate(null, "1 'kg' = 1000 'g'", { units: ucum }), [true]);
assert.deepEqual(core.evaluate(null, '1 / 0'), []);
assert.deepEqual(core.evaluate(null, '1 | 1 | 2'), [1, 2]);
const temporal = core.compile('@2024-01-01T00:00 = @2024-01-01T00:00Z');
assert.deepEqual(temporal.evaluate(null), [true]);
assert.deepEqual(temporal.evaluate(null, { timezoneOffset: 60 }), [false]);
assert.deepEqual(temporal.evaluate(null), [true]);
let calls = 0;
const units = { ...core.minimalUnitSystem, compare() {
  assert.equal(this, units); calls++; return 0;
} };
const expr = "1 'custom-a' = 2 'custom-b'";
assert.deepEqual(core.evaluate(null, expr, { units }), [true]);
assert.deepEqual(core.compile(expr, { units }).evaluate(null), [true]);
assert.ok(calls > 0);
for (const [method, expression] of [
  ['compare', expr], ['convert', expr],
  ['multiply', "1 'custom-a' * 2 'custom-b'"],
  ['divide', "1 'custom-a' / 2 'custom-b'"],
]) {
  for (const returned of [Promise.reject(new Error('rejected provider')), { then(resolve) { resolve(0); } }]) {
    const asynchronous = { ...core.minimalUnitSystem, [method]() { return returned; } };
    for (const run of [() => core.evaluate(null, expression, { units: asynchronous }),
      () => core.compile(expression, { units: asynchronous }).evaluate(null)]) {
      assert.throws(run, (error) => error instanceof core.FhirPathEvaluationError && error.code === 'eval/async-in-sync');
    }
  }
}
const failure = new Error('provider failure');
assert.throws(() => core.evaluate(null, expr, { units: { ...core.minimalUnitSystem, compare() { throw failure; } } }), error => error === failure);
`
    : ''
}
`,
  );
  execFileSync(process.execPath, ['--enable-source-maps', join(temporary, 'consumer.mts')], {
    stdio: 'inherit',
  });
  writeFileSync(
    join(temporary, 'types.mts'),
    `
import { compile, evaluate, evaluateAsync, Decimal, minimalUnitSystem, parseJson, JsonNumber, parse, createCompileCache,
  type ExpressionNode, type ParseOptions, type CompileCache, type CompileCacheOptions, type CacheOptions,
  type LiteralNode, type NodeSpan, type FunctionCallNode,
  FhirPathError, FhirPathEvaluationError,
  type CompileOptions, type EvaluateOptions, type CompiledExpression, type JsonValue,
  type PlainQuantity, type UnitSystem, type ModelProvider, type SourceSpan,
  type Diagnostic, type ErrorCode, type FhirPathErrorOptions, type LenientOptions,
  type CancellationSignal, type EvaluationHooks, type EvaluationLimits, type TerminologyProvider,
  type TraceEvent, type HookContext, type HookResult, type RegexMatcher, type SubsumptionOutcome,
  type FhirPathValue, type FhirPathNode, type ModelTypeInfo, DateValue, DateTimeValue, TimeValue, Quantity, isFhirPathNode,
  type DateFields, type DateTimeFields, type TimeFields, type Precision, type DatePrecision, type TimePrecision,
} from '@callis/core';
const units: UnitSystem = minimalUnitSystem;
const options: CompileOptions = { units };
const run: CompiledExpression = compile('1', options);
const output: unknown[] = run.evaluate(null, { variables: { value: Decimal.ONE }, timezoneOffset: 60, decimalOutput: 'string' });
const fhir: unknown[] = run.evaluate(null, { resource: { resourceType: 'Patient' }, rootResource: null });
const oneOff: unknown[] = evaluate(null, '1', options);
const quantity: PlainQuantity = { value: '1.20', unit: 'mg' };
const error: FhirPathError = new FhirPathEvaluationError('eval/invalid-argument', 'bad option');
const code: ErrorCode = error.code;
const errorSpan: SourceSpan | undefined = error.span;
const lossless: JsonValue = parseJson('{"value": 1.50}');
const number: JsonNumber | undefined = lossless instanceof JsonNumber ? lossless : undefined;
const text: string | undefined = number?.text;
const ast: ExpressionNode = run.ast;
const parseOptions: ParseOptions = { maxDepth: 10 };
const parsed: ExpressionNode = parse('name.given', parseOptions);
const recompiled: CompiledExpression = compile(parsed, { knownVariables: ['limit'] });
const span: NodeSpan = parsed.span;
function literalText(node: ExpressionNode): string | undefined {
  if (node.kind === 'Literal') { const literal: LiteralNode = node; return literal.raw; }
  if (node.kind === 'FunctionCall') { const call: FunctionCallNode = node; return call.name; }
  return undefined;
}
const cacheOptions: CompileCacheOptions = { maxSize: 10 };
const cache: CompileCache = createCompileCache(cacheOptions);
const withCache: CacheOptions = { cache };
const cached: unknown[] = evaluate(null, '1', { ...withCache, units });
const fromCompiled: FhirPathValue[] = evaluate(null, recompiled, { output: 'typed' });
// @ts-expect-error evaluate() takes a text or a compiled expression, not a tree
evaluate(null, parsed);
const signal: CancellationSignal = new AbortController().signal;
const limits: EvaluationLimits = { maxRepeatItems: 10, maxCollectionSize: 1000, maxStringLength: 1000 };
const terminology: TerminologyProvider = {
  memberOf: (_coded, _valueSet, context: HookContext): HookResult<boolean> => context.signal === undefined,
  subsumes: (): SubsumptionOutcome => 'equivalent',
};
const matcher: RegexMatcher = { test: () => true, matchAll: (text) => text.matchAll(/x/g) };
const hooks: EvaluationHooks = {
  resolve: async (reference, context) => ({ reference, resource: context.resource }),
  terminology, regex: () => matcher, trace: (event: TraceEvent) => { event.values.length; },
};
const pending: Promise<unknown[]> = run.evaluateAsync(null, { hooks, signal, concurrency: 2, now: new Date(0), limits });
const oneOffAsync: Promise<unknown[]> = evaluateAsync(null, '1', { units, now: () => new Date(0) });
// @ts-expect-error regex is synchronous
const asyncRegex: EvaluationHooks = { regex: async () => matcher };
// @ts-expect-error there is no such limit
const unknownLimit: EvaluationLimits = { maxDepth: 1 };
// @ts-expect-error a model implements the ModelProvider contract
compile('1', { model: {} });
// @ts-expect-error inputType names model types
compile('1', { inputType: 1 });
const typedValues: FhirPathValue[] = evaluate(null, '1', { output: 'typed' });
const typedRun: FhirPathValue[] = run.evaluate(null, { output: 'typed' });
const typedAsync: Promise<FhirPathValue[]> = evaluateAsync(null, '1', { output: 'typed' });
const typedRunAsync: Promise<FhirPathValue[]> = run.evaluateAsync(null, { output: 'typed' });
// @ts-expect-error typed results are values, not plain strings
const notPlain: string[] = evaluate(null, '1', { output: 'typed' });
function kind(value: FhirPathValue): string {
  if (isFhirPathNode(value)) {
    const node: FhirPathNode = value;
    const type: ModelTypeInfo | undefined = node.type;
    const system: FhirPathValue | undefined = node.systemValue();
    return type?.name ?? String(system);
  }
  if (typeof value !== 'object') return typeof value;
  if (value instanceof Decimal || value instanceof DateValue || value instanceof DateTimeValue
    || value instanceof TimeValue || value instanceof Quantity) return value.toString();
  return 'unknown';
}
const dateFields: DateFields = { year: 2020 };
const dateTimeFields: DateTimeFields = { year: 2020, month: 1, day: 1, hour: 10, offsetMinutes: 0 };
const timeFields: TimeFields = { hour: 10 };
const precisions: Precision[] = ['year' satisfies DatePrecision, 'hour' satisfies TimePrecision];
const made: [DateValue, DateTimeValue, TimeValue, Quantity] = [DateValue.create(dateFields),
  DateTimeValue.create(dateTimeFields), TimeValue.create(timeFields), new Quantity(Decimal.ONE, 'mg')];
// @ts-expect-error registries are deferred
compile('1', { functions: {} });
// @ts-expect-error no public runtime wrappers
import { ModelNode } from '@callis/core';
type HasModel = 'model' | 'inputType' | 'lenient' extends keyof CompileOptions ? true : never;
type HasOutput = 'output' extends keyof EvaluateOptions ? true : never;
const hasModel: HasModel = true;
const hasOutput: HasOutput = true;
const lenient: LenientOptions = { choiceSuffix: true };
const model: ModelProvider | undefined = options.model;
`,
  );
  execFileSync(
    process.execPath,
    [
      resolve(root, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      join(temporary, 'types.mts'),
    ],
    {
      cwd: temporary,
      stdio: 'inherit',
    },
  );
  console.log(
    'Packed core/UCUM ESM, exact Decimal identity, diagnostics and declaration consumer passed.',
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
