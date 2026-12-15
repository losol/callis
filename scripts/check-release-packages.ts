/** T0037/T0040: install actual tarballs and exercise their contracts in Node and Vite. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), 'callis-release-'));
const names = ['core', 'ucum', 'fhir-r4', 'fhir-r5', 'fhir-r6'];
const success = `${names.length} packed contracts passed`;
const r6Source = 'hl7.fhir.r6.core@6.0.0-snapshot1';
const r6Sha256 = 'c67aad1c83851aa7702f10a210f9e0e2c9fb0a54dcd43fd0826296dc6a175f59';
const run = (command: string, args: string[], cwd: string): string =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
try {
  let source = root;
  if (process.argv.includes('--stable')) {
    // Never version the checkout. Reuse only the pinned tooling from its node_modules.
    source = join(temporary, 'candidate');
    mkdirSync(source);
    for (const path of ['package.json', 'pnpm-workspace.yaml', '.changeset', 'packages']) {
      cpSync(join(root, path), join(source, path), {
        recursive: true,
        filter: (path) => !path.split('/').includes('node_modules'),
      });
    }
    symlinkSync(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
    const cli = join(root, 'node_modules/@changesets/cli/bin.js');
    const state = join(source, '.changeset/pre.json');
    if (existsSync(state) && JSON.parse(readFileSync(state, 'utf8')).mode === 'pre') {
      run(process.execPath, [cli, 'pre', 'exit'], source);
    }
    run(process.execPath, [cli, 'version'], source);
    assert.equal(existsSync(state), false, 'stable versioning must remove prerelease state');
  }
  const consumer = join(temporary, 'consumer');
  mkdirSync(consumer);
  // The project is made as examples/README.md says, so the documented steps are what is checked:
  // `npm init` in npm 11 writes "type": "commonjs", with which no example runs.
  const examplesReadme = readFileSync(join(root, 'examples/README.md'), 'utf8');
  for (const args of [
    ['init', '-y'],
    ['pkg', 'set', 'type=module'],
  ]) {
    const command = `npm ${args.join(' ')}`;
    assert.ok(examplesReadme.includes(`\n${command}\n`), `examples/README.md: missing ${command}`);
    run('npm', args, consumer);
  }
  const archives: string[] = [];
  let r6Inventory: unknown;
  for (const name of names) {
    const packed = JSON.parse(
      run(
        'npm',
        ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary],
        join(source, 'packages', name),
      ),
    )[0];
    const files: string[] = packed.files.map((file: { path: string }) => file.path);
    for (const required of ['README.md', 'package.json', 'dist/index.js', 'dist/index.d.ts']) {
      assert.ok(files.includes(required), `${name}: missing ${required}`);
    }
    const license = name === 'ucum' ? 'LICENSE.md' : 'LICENSE';
    assert.ok(files.includes(license), `${name}: missing full license`);
    const archive = join(temporary, packed.filename);
    const text = run('tar', ['-xOf', archive, `package/${license}`], root);
    assert.ok(text.includes('Permission is hereby granted, free of charge'));
    if (name !== 'ucum') assert.equal(text, readFileSync(join(root, 'LICENSE'), 'utf8'));
    const manifest = JSON.parse(run('tar', ['-xOf', archive, 'package/package.json'], root));
    assert.equal(manifest.type, 'module');
    assert.deepEqual(manifest.dependencies ?? {}, {});
    assert.deepEqual(manifest.exports, {
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      './package.json': './package.json',
    });
    for (const path of name === 'ucum'
      ? ['SOURCE.md', 'UCUM-LICENSE.md', 'data/ucum-essence.xml', 'data/source.json']
      : name.startsWith('fhir-')
        ? ['SOURCE.md', ...(name === 'fhir-r6' ? ['inventory.json'] : [])]
        : []) {
      assert.ok(files.includes(path), `${name}: missing ${path}`);
      assert.equal(
        run('tar', ['-xOf', archive, `package/${path}`], root),
        readFileSync(join(root, 'packages', name, path), 'utf8'),
      );
    }
    if (name === 'fhir-r6') {
      const notice = run('tar', ['-xOf', archive, 'package/SOURCE.md'], root);
      for (const required of [r6Source, r6Sha256, 'CC0-1.0', 'HL7', 'snapshot']) {
        assert.ok(notice.includes(required), `R6 source notice: missing ${required}`);
      }
      r6Inventory = JSON.parse(run('tar', ['-xOf', archive, 'package/inventory.json'], root));
    }
    if (process.argv.includes('--stable')) {
      assert.ok(!manifest.version.includes('-'), `${name}: still a prerelease`);
      assert.ok(files.includes('CHANGELOG.md'));
      const changelog = run('tar', ['-xOf', archive, 'package/CHANGELOG.md'], root);
      assert.ok(changelog.includes(`## ${manifest.version}`));
    }
    console.log(
      JSON.stringify({
        package: manifest.name,
        version: manifest.version,
        peers: manifest.peerDependencies ?? {},
        bytes: packed.size,
        unpackedBytes: packed.unpackedSize,
        integrity: packed.integrity,
      }),
    );
    archives.push(archive);
  }
  // npm resolves the peer from the same local set; no workspace aliases or registry fallback.
  run(
    'npm',
    [
      'install',
      '--offline',
      '--ignore-scripts',
      '--strict-peer-deps',
      '--no-audit',
      '--no-fund',
      ...archives,
    ],
    consumer,
  );
  const contract = `
import { analyze, compile, createCompileCache, evaluate, evaluateAsync, isFhirPathNode, parse, Decimal, DateValue, Quantity, FhirPathError, FhirPathSemanticError } from '@callis/core';
import { ucum } from '@callis/ucum';
import { r4 } from '@callis/fhir-r4';
import { r5 } from '@callis/fhir-r5';
import { r6 } from '@callis/fhir-r6';
function equal(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify({actual, expected}));
}
export async function check() {
  equal(evaluate({resourceType:'Patient',name:[{given:['Ada','Mina']}]}, 'Patient.name.given'), ['Ada','Mina']);
  equal(compile('name[0]').evaluate({name:['Ada']}), ['Ada']);
  equal(evaluate(null, '{}'), []);
  equal(evaluate(null, '0.1 + 0.2', {decimalOutput:'string'}), ['0.3']);
  equal(evaluate(null, "1 'kg' = 1000 'g'", {units:ucum}), [true]);
  equal(evaluate(null, "1.200 'mg'", {decimalOutput:'string'}), [{value:'1.200',unit:'mg',system:'http://unitsofmeasure.org',code:'mg'}]);
  const value = ucum.convert(Decimal.ONE, 'kg', 'g');
  if (!(value instanceof Decimal)) throw new Error('duplicated Decimal identity');
  equal(value.toString(), '1000');
  let rejected = false;
  try { compile('intentionallyMissingFunction()'); } catch (error) {
    if (!(error instanceof FhirPathError) || !(error instanceof FhirPathSemanticError)) throw error;
    equal(error.code, 'semantic/unknown-function'); rejected = true;
  }
  if (!rejected) throw new Error('unsupported function silently accepted');
  for (const [model, version] of [[r4,'4.0.1'],[r5,'5.0.0'],[r6,'6.0.0-snapshot1']]) {
    equal(model.namespace, 'FHIR'); equal(model.version, version);
    const patient = model.getType('Patient');
    if (!patient || !Object.isFrozen(patient)) throw new Error('missing immutable model metadata');
    const choice = model.getElement(patient, 'deceased');
    equal(choice?.isChoice, true); equal(choice?.typeNames, ['boolean','dateTime']);
    if (!Object.isFrozen(choice) || !Object.isFrozen(choice.typeNames)) throw new Error('mutable choice metadata');
  }
  // Exact pinned snapshots, not assumptions about final R6:
  // https://hl7.org/fhir/6.0.0-snapshot1/observation-definitions.html#Observation.value_x_
  // https://hl7.org/fhir/6.0.0-snapshot1/observation-definitions.html#Observation.bodyStructure
  // https://hl7.org/fhir/6.0.0-snapshot1/devicealert-definitions.html#DeviceAlert
  // https://hl7.org/fhir/6.0.0-snapshot1/datatypes-definitions.html#RelativeTime.offset_x_
  function type(model, name) {
    const found = model.getType(name);
    if (!found) throw new Error('missing packed type: ' + name);
    return found;
  }
  function element(model, name, field) {
    const found = model.getElement(type(model, name), field);
    if (!found) throw new Error('missing packed element: ' + name + '.' + field);
    return found;
  }
  const inventory = ${JSON.stringify(r6Inventory)};
  equal(inventory.source, '${r6Source}');
  equal(inventory.total, 683);
  equal(Object.keys(inventory.types).sort(), ['backbone','complex','primitive','resource']);
  let count = 0;
  for (const [kind, expected] of [['resource',124],['complex',51],['primitive',21],['backbone',487]]) {
    const names = inventory.types[kind];
    equal(names.length, expected); equal(new Set(names).size, expected);
    equal(names, [...names].sort()); count += names.length;
    for (const name of names) {
      const found = type(r6, name);
      equal(found.kind, kind);
      if (!Object.isFrozen(found) || !Object.isFrozen(r6.getElements(found))) throw new Error('mutable packed metadata');
      for (const field of r6.getElements(found)) {
        if (!Object.isFrozen(field) || !Object.isFrozen(field.typeNames)) throw new Error('mutable packed element');
        for (const allowed of field.typeNames) type(r6, allowed);
      }
    }
  }
  equal(count, inventory.total);
  if (!Object.isFrozen(r6)) throw new Error('mutable packed provider');
  equal(r6.getRootType({resourceType:'DeviceAlert'}), type(r6,'DeviceAlert'));
  equal(r6.getRootType(Object.create({resourceType:'DeviceAlert'})), undefined);
  for (const model of [r4,r5]) equal(model.getType('DeviceAlert'), undefined);
  equal(element(r6,'Observation','organizer').typeNames, ['boolean']);
  equal(element(r6,'Observation','bodyStructure').typeNames, ['CodeableReference']);
  equal(element(r6,'Observation','bodyStructure').isArray, true);
  equal(element(r5,'Observation','bodyStructure').typeNames, ['Reference']);
  equal(element(r5,'Observation','bodyStructure').isArray, false);
  equal(element(r6,'Observation','value').typeNames, [
    'Quantity','CodeableConcept','string','boolean','integer','Range','Ratio',
    'SampledData','time','dateTime','Period','Attachment'
  ]);
  equal(element(r6,'Observation','value').isChoice, true);
  equal(element(r5,'Observation','value').typeNames.includes('Reference'), true);
  equal(element(r6,'RelativeTime','offset').typeNames, ['Duration','Range']);
  equal(element(r6,'RelativeTime','offset').isChoice, true);
  equal(element(r6,'Questionnaire.item','item').typeNames, ['Questionnaire.item']);
  equal(r6.getSystemType(type(r6,'integer64')), 'Long');
  equal(r6.getSystemType(type(r6,'Age')), 'Quantity');
  // T0038a: public model-aware evaluation and analysis with each packed provider.
  function codeOf(run) {
    try { run(); } catch (error) {
      if (!(error instanceof FhirPathError)) throw error;
      return error.code;
    }
    throw new Error('expected an error');
  }
  const person = {resourceType:'Patient',deceasedBoolean:false,birthDate:'1974-12-25',
    _birthDate:{extension:[{url:'https://example.org/precision',valueString:'day'}]}};
  for (const model of [r4,r5,r6]) {
    equal(evaluate(person, 'Patient.deceased', {model}), [false]);
    equal(evaluate(person, 'Patient.birthDate.extension.url', {model}), ['https://example.org/precision']);
    equal(compile('Patient.birthDate = @1974-12-25', {model}).evaluate(person), [true]);
    equal(codeOf(() => compile('name.given1', {model, inputType:'Patient'})), 'semantic/unknown-element');
  }
  equal(evaluate(person, 'Patient.deceased'), []);
  for (const [model, codes] of [[r4,['semantic/unknown-element']],[r5,[]],[r6,[]]]) {
    equal(analyze('triggeredBy', {model, inputType:'Observation'}).diagnostics.map((d) => d.code), codes);
  }
  equal(evaluate({resourceType:'DeviceAlert',label:'SpO2 low'}, 'label', {model:r6, inputType:'DeviceAlert'}), ['SpO2 low']);
  for (const model of [r4,r5]) equal(codeOf(() => compile('label', {model, inputType:'DeviceAlert'})), 'semantic/unknown-type');
  equal(codeOf(() => compile('1', {model:{...r4, namespace:'System'}})), 'eval/invalid-argument');
  // T0038b: async evaluation and hooks with each packed provider. A resource that a resolve hook
  // returns is typed like the input; DeviceAlert is a resource of R6 only.
  const alert = {resourceType:'DeviceAlert',id:'a1',label:'SpO2 low'};
  const observed = {resourceType:'Observation',status:'final',subject:{reference:'DeviceAlert/a1'}};
  const typedAlert = 'subject.resolve().is(FHIR.Resource) | subject.resolve().label';
  for (const [model, typed] of [[r4,false],[r5,false],[r6,true]]) {
    equal(await evaluateAsync(observed, typedAlert, {model, hooks:{resolve: async () => alert}}), [typed,'SpO2 low']);
    equal(evaluate(observed, typedAlert, {model, hooks:{resolve: () => alert}}), [typed,'SpO2 low']);
    equal(await compile(typedAlert, {model}).evaluateAsync(observed,
      {hooks:{resolve: () => Promise.resolve(alert)}, concurrency: 1}), [typed,'SpO2 low']);
  }
  equal(codeOf(() => evaluate(observed, 'subject.resolve()', {model:r4, hooks:{resolve: async () => alert}})), 'eval/async-in-sync');
  async function rejection(pending) {
    try { await pending; } catch (error) {
      if (!(error instanceof FhirPathError)) throw error;
      return error.code;
    }
    throw new Error('expected a rejection');
  }
  const loop = {};
  loop.self = loop;
  equal(await rejection(evaluateAsync(loop, 'descendants()', {limits:{maxCollectionSize:100}})), 'eval/limit-exceeded');
  equal(codeOf(() => evaluate(loop, 'descendants()', {limits:{maxCollectionSize:100}})), 'eval/limit-exceeded');
  const controller = new AbortController();
  controller.abort();
  equal(await rejection(evaluateAsync(null, '1', {signal: controller.signal})), 'eval/aborted');
  equal(evaluate(null, 'today()', {now: new Date('2026-01-02T00:00:00Z')}), ['2026-01-02']);
  // T0038d: typed output with each packed provider: nodes with their model type, whose System
  // values are the core's classes, also through a model package's peer dependency.
  const weighed = {resourceType:'Observation',status:'final',effectiveDateTime:'2026-01-02',
    valueQuantity:{value:72.50,unit:'kg',system:'http://unitsofmeasure.org',code:'kg'}};
  for (const model of [r4,r5,r6]) {
    const [value, effective] = evaluate(weighed, 'Observation.value | Observation.effective', {model, output:'typed'});
    if (!isFhirPathNode(value) || !isFhirPathNode(effective) || !Object.isFrozen(value)) throw new Error('typed node');
    equal(value.type.name, 'Quantity'); equal(effective.type.name, 'dateTime');
    const quantity = value.systemValue();
    if (!(quantity instanceof Quantity) || !(quantity.value instanceof Decimal)) throw new Error('typed quantity identity');
    equal(quantity.value.toString(), '72.5'); equal(quantity.unit, 'kg');
    const [node] = await compile('Observation.value', {model}).evaluateAsync(weighed, {output:'typed'});
    equal(node.value, weighed.valueQuantity);
    equal(evaluate(node, "$this.value = 72.5 and %resource.status = 'final'", {model}), [true]);
  }
  const [birthDate] = evaluate({resourceType:'Patient',birthDate:'1974-12'}, 'Patient.birthDate', {model:r4, output:'typed'});
  const date = birthDate.systemValue();
  if (!(date instanceof DateValue)) throw new Error('typed date identity');
  equal(date.precision, 'month');
  equal(codeOf(() => evaluate(null, '1', {output:'typed', decimalOutput:'string'})), 'eval/invalid-argument');
  // T0038c: syntax trees and the compile cache with each packed provider. One cache never gives
  // an expression compiled with another model: triggeredBy is an element of R5 and R6 only.
  const tree = parse('Patient.deceased');
  if (!Object.isFrozen(tree) || !Object.isFrozen(tree.target)) throw new Error('mutable syntax tree');
  const cache = createCompileCache({maxSize: 4});
  for (const [model, known] of [[r4,false],[r5,true],[r6,true]]) {
    equal(compile(tree, {model}).evaluate(person), [false]);
    equal(compile(JSON.parse(JSON.stringify(tree)), {model}).evaluate(person), [false]);
    equal(evaluate(person, compile(tree, {model})), [false]);
    equal(evaluate(person, 'Patient.deceased', {model, cache}), [false]);
    const triggered = () => evaluate(observed, 'triggeredBy', {model, inputType:'Observation', cache});
    if (known) equal(triggered(), []); else equal(codeOf(triggered), 'semantic/unknown-element');
  }
  // Five expressions compiled; the cache keeps the four used last.
  equal(cache.size, 4);
  equal(codeOf(() => compile('%limt', {model:r4, knownVariables:['limit']})), 'semantic/undefined-variable');
  equal(compile('%limit', {model:r4, knownVariables:['limit']}).evaluate(null, {variables:{limit:1}}), [1]);
  return '${success}';
}
`;
  writeFileSync(join(consumer, 'contract.mjs'), contract);
  writeFileSync(
    join(consumer, 'node.mjs'),
    "import { check } from './contract.mjs'; console.log(await check());",
  );
  run(process.execPath, ['--enable-source-maps', 'node.mjs'], consumer);
  // T0038f: the examples, and the snippets of the READMEs and the guide, run in a new project with
  // the packages installed, as examples/README.md says. local-packages.ts is for a clone only.
  // packages/core/test/examples.test.ts checks what each one prints.
  const examples = readdirSync(join(root, 'examples')).filter(
    (name) => name.endsWith('.ts') && name !== 'local-packages.ts',
  );
  assert.ok(examples.includes('plain-json.ts') && examples.includes('public-api.ts'));
  for (const name of examples) {
    cpSync(join(root, 'examples', name), join(consumer, name));
    const printed = run(process.execPath, [name], consumer);
    assert.ok(name === 'public-api.ts' || printed !== '', `${name}: printed nothing`);
  }
  writeFileSync(
    join(consumer, 'types.mts'),
    `
import { compile, createCompileCache, evaluate, evaluateAsync, isFhirPathNode, parse, type CompileCache, type CompiledExpression, type CompileOptions, type EvaluationHooks, type ExpressionNode, type FhirPathNode, type FhirPathValue, type LenientOptions, type ModelProvider, type UnitSystem } from '@callis/core';
import { ucum } from '@callis/ucum';
import { r4 } from '@callis/fhir-r4';
import { r5 } from '@callis/fhir-r5';
import { r6 } from '@callis/fhir-r6';
const models: readonly ModelProvider[] = [r4, r5, r6];
const units: UnitSystem = ucum;
const result: unknown[] = evaluate(null, '1', {units, decimalOutput:'string'});
const lenient: LenientOptions = {choiceSuffix: true};
const options: CompileOptions = {model: r4, inputType: ['Patient', 'Observation'], lenient, units, strict: true};
const typed: unknown[] = compile('id', options).evaluate({resourceType: 'Patient', id: 'p1'});
const r6Result: unknown[] = evaluate({resourceType: 'DeviceAlert'}, 'label', {model: r6, inputType: 'DeviceAlert'});
const hooks: EvaluationHooks = {resolve: async (reference) => ({resourceType: 'Patient', id: reference})};
const asyncResults: Promise<unknown[]>[] = models.map((model) =>
  evaluateAsync(null, "'Patient/1'.resolve().id", {model, hooks, concurrency: 4, limits: {maxCollectionSize: 100}}));
const compiledAsync: Promise<unknown[]> = compile('id', {model: r6}).evaluateAsync({resourceType: 'DeviceAlert'}, {now: new Date(0)});
const typedResults: FhirPathValue[][] = models.map((model) =>
  evaluate({resourceType: 'Patient', id: 'p1'}, 'Patient.id', {model, output: 'typed'}));
const typedAsync: Promise<FhirPathValue[]> = compile('value', {model: r5}).evaluateAsync(null, {output: 'typed'});
function typeOf(value: FhirPathValue): string | undefined {
  if (!isFhirPathNode(value)) return undefined;
  const node: FhirPathNode = value;
  return node.type?.name;
}
const tree: ExpressionNode = parse('Patient.id');
const compiledTrees: CompiledExpression[] = models.map((model) => compile(tree, {model, knownVariables: ['limit']}));
const cache: CompileCache = createCompileCache({maxSize: 10});
const cachedResults: unknown[][] = models.map((model) => evaluate(null, 'Patient.id', {model, cache}));
const fromCompiled: Promise<FhirPathValue[]> = evaluateAsync(null, compiledTrees[0] ?? compile(tree), {output: 'typed'});
// @ts-expect-error the regex hook is synchronous
evaluate(null, '1', {hooks: {regex: async () => /x/}});
// @ts-expect-error inputType is a type name or an array of them
compile('id', {model: r5, inputType: 1});
// @ts-expect-error lenient has no other relaxations
compile('id', {model: r5, lenient: {other: true}});
// @ts-expect-error the custom function registry is not public (#222)
compile('id', {functions: {}});
`,
  );
  run(
    process.execPath,
    [
      join(root, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      'types.mts',
    ],
    consumer,
  );
  writeFileSync(
    join(consumer, 'index.html'),
    '<!doctype html><title>Packed release smoke</title><p id="result">Loading</p><script type="module" src="/browser.mjs"></script>',
  );
  writeFileSync(
    join(consumer, 'browser.mjs'),
    "import {check} from './contract.mjs'; check().then((text) => { document.querySelector('#result').textContent = text; }, (error) => { console.error(error); });",
  );
  await build({ root: consumer, configFile: false, logLevel: 'warn' });
  const server = await preview({
    root: consumer,
    configFile: false,
    preview: { host: '127.0.0.1', port: 0 },
  });
  try {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      const url = server.resolvedUrls?.local[0];
      assert.ok(url);
      await page.goto(url);
      await page.locator('#result').filter({ hasText: success }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.httpServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
  console.log(
    `${names.length} tarballs: offline strict-peer install, full licenses/notices, Node ESM, ${examples.length} examples, TypeScript and production Vite/Chromium PASS.`,
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
