/**
 * Keeps the reference parts of `docs/guide.md` complete: a function, error code or export that is
 * added or removed has to be added or removed there too, in the same PR
 * (docs/tasks/T0038f-phase-1-documentation.md, #199). The spec notes list every phase-1 conformance
 * test that does not pass, and the same holds there.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createRegistry } from '../src/functions/registry.ts';

const root = new URL('../../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const guide = read('docs/guide.md');

/** The text under a `##` heading of the guide. */
function section(heading: string): string {
  const start = guide.indexOf(`\n## ${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = guide.indexOf('\n## ', start + 1);
  return guide.slice(start, end === -1 ? undefined : end);
}

/** The code spans in the table that starts with `header`. */
function tableCode(text: string, header: string): string[] {
  const start = text.indexOf(header);
  expect(start, header).toBeGreaterThan(-1);
  const end = text.indexOf('\n\n', start);
  const table = text.slice(start, end === -1 ? undefined : end);
  return [...table.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
}

describe('the reference parts of the guide', () => {
  it('list every built-in function, and no other', () => {
    const functions = tableCode(section('Operators and functions'), '| Group | Functions |');
    expect(functions.sort()).toEqual(
      createRegistry()
        .names()
        .map((name) => `${name}()`),
    );
  });

  it('list every error code, and no other', () => {
    const source = read('packages/core/src/errors/error-codes.ts').replace(/\/\*[\s\S]*?\*\//g, '');
    const codes = [...source.matchAll(/'((?:syntax|semantic|eval)\/[a-z-]+)'/g)].map(
      (match) => match[1] ?? '',
    );
    expect(codes.length).toBeGreaterThan(20);
    const documented = tableCode(section('Errors'), '| Code | Raised for |').filter((code) =>
      /^(?:syntax|semantic|eval)\//.test(code),
    );
    expect(documented.sort()).toEqual(codes.sort());
  });

  it('list every export of @callis/core, and no other', () => {
    const source = read('packages/core/src/index.ts');
    const exported = [...source.matchAll(/^export (?:type )?\{([^}]*)\}/gm)]
      .flatMap((match) => (match[1] ?? '').split(','))
      .map((name) => name.trim())
      .filter((name) => name !== '');
    expect(exported.length).toBeGreaterThan(50);
    expect(tableCode(section('API reference'), '| Exports | |').sort()).toEqual(exported.sort());
  });
});

describe('the spec notes', () => {
  it('give a reason for every conformance exception, and link its entry', () => {
    const notes = read('docs/spec-notes.md');
    const start = notes.indexOf('\n### Phase-1 tests that do not pass\n');
    expect(start).toBeGreaterThan(-1);
    const entry = notes.slice(start, notes.indexOf('\n### ', start + 1));
    const source = read('tools/conformance/src/exceptions.ts');
    const tests = [...source.matchAll(/'(test\w+)'/g)].map((match) => match[1] ?? '');
    expect(tests.length).toBeGreaterThan(0);
    const listed = [...entry.matchAll(/`(test\w+)`/g)].map((match) => match[1] ?? '');
    expect(listed.sort()).toEqual(tests.sort());
    for (const [, note = ''] of source.matchAll(/note: '([^']+)'/g)) {
      expect(entry).toContain(`](#${note})`);
    }
  });
});

describe('the documented snippets', () => {
  const declaration = /^export (?:async )?(?:const|function) (\w+)/gm;
  const names = [...read('examples/public-api.ts').matchAll(declaration)].map(
    (match) => match[1] ?? '',
  );

  // A reader who copies the blocks of a page in order has every value they use.
  it.each(['README.md', 'packages/core/README.md', 'docs/guide.md'])(
    '%s declares the values its snippets use',
    (path) => {
      const declared = new Set<string>();
      const missing: string[] = [];
      for (const [, block = ''] of read(path).matchAll(/```ts\n([\s\S]*?)```/g)) {
        for (const match of block.matchAll(declaration)) declared.add(match[1] ?? '');
        const code = block.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''");
        for (const name of names) {
          // Not a property (`x.name`), an object key (`name:`) or an option (`{ name }`) of it.
          const isUsed = new RegExp(`(?<![\\w$.])${name}(?![\\w$:?])`).test(code);
          if (isUsed && !declared.has(name)) missing.push(name);
        }
      }
      expect(missing).toEqual([]);
    },
  );
});
