/**
 * Runs the scripts in `examples/` as a reader runs them from a clone, one Node process each, and
 * compares what they print (docs/tasks/T0038f-phase-1-documentation.md). The packed release check
 * (`scripts/check-release-packages.ts`) runs the same files against the installed tarballs.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** What each example prints, line by line. */
const OUTPUT: Readonly<Record<string, readonly string[]>> = {
  'plain-json.ts': [
    "[ 'Ada', 'King', 'Countess' ]",
    "[ 'Ada' ]",
    "[ 'LOVELACE', 2 ]",
    '[]',
    'Ada [ true ]',
    'Grace [ false ]',
    "[ '0.30' ]",
    '[ 3.33 ]',
    'syntax/unexpected-token',
    'FhirPathSyntaxError [syntax/unexpected-token]: Expected an expression but found end of input',
    '  name.where(use = ',
    '                   ^',
  ],
  'fhir-r4.ts': [
    "[ 'kg' ]",
    '[ true ]',
    '[ true ]',
    "[ 'day' ]",
    '[ true ]',
    'semantic/unknown-element - value.ofType(Quantity)',
  ],
  'fhir-r5.ts': ["[ 'reflex' ]", "4.0.1 [ 'semantic/unknown-element' ]", '5.0.0 []', '[ 128 ]'],
  'fhir-r6.ts': [
    '6.0.0-snapshot1',
    "[ 'SpO2 low' ]",
    '[ true ]',
    "5.0.0 [ 'semantic/unknown-type' ]",
    '6.0.0-snapshot1 []',
  ],
  'async-hooks.ts': [
    "[ { family: 'Hopper' }, 'Acme Hospital' ]",
    "[ 'Hopper' ]",
    "trace gender: [ 'female' ]",
    '[ true ]',
    '3',
  ],
  'typed-output.ts': [
    "FHIR.Quantity holding Quantity 72.50 'kg'",
    'FHIR.dateTime holding DateTime 2026-03 (month)',
    'FHIR.code holding string final',
    'Decimal 0.30',
    'Date 2026-03-01 (day)',
    '["0.30"]',
    '[ true ]',
  ],
};

/** Files in `examples/` that are not scripts to run: the guide's snippets and the loader. */
const SUPPORT = ['local-packages.ts', 'public-api.ts'];

/** The environment without FORCE_COLOR, which makes `console.log` add colour codes to a pipe too. */
const { FORCE_COLOR: _, ...env } = process.env;

describe('the runnable examples', () => {
  it.each(Object.entries(OUTPUT))(
    '%s prints what it documents',
    (name, lines) => {
      const stdout = execFileSync(
        process.execPath,
        ['--import', './examples/local-packages.ts', `examples/${name}`],
        { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      expect(stdout.trimEnd().split('\n')).toEqual(lines);
    },
    30_000,
  );

  it('covers every example, and the README lists each one', () => {
    const scripts = readdirSync(`${root}/examples`).filter((name) => name.endsWith('.ts'));
    expect(scripts.sort()).toEqual([...Object.keys(OUTPUT), ...SUPPORT].sort());
    const readme = readFileSync(`${root}/examples/README.md`, 'utf8');
    for (const name of scripts) expect(readme).toContain(`](${name})`);
  });
});
