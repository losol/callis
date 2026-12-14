import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { expect, test } from 'vitest';

// Playwright deletes its output directory when a run starts, so runs that share one delete each
// other's traces and error contexts (#206).

const config = new URL('../playwright.config.ts', import.meta.url).href;

/**
 * Loads the config as a runner does, in a process of its own that writes a result and exits with
 * `exitCode`. A worker of the runner is another process that inherits its environment.
 */
function run(exitCode: number): { directory: string; worker: string } {
  const load = `const { default: config } = await import(${JSON.stringify(config)});`;
  const worker = `${load} console.log(config.outputDir);`;
  const runner = `
    import { execFileSync } from 'node:child_process';
    import { mkdirSync, writeFileSync } from 'node:fs';
    ${load}
    mkdirSync(config.outputDir, { recursive: true });
    writeFileSync(config.outputDir + '/error-context.md', 'result');
    const worker = execFileSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(worker)}], { encoding: 'utf8' });
    console.log(JSON.stringify({ directory: config.outputDir, worker: worker.trim() }));
    process.exit(${exitCode});
  `;
  const env = { ...process.env };
  delete env.CALLIS_SITE_TEST_OUTPUT;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
  expect(result.stderr).toBe('');
  expect(result.status).toBe(exitCode);
  return JSON.parse(result.stdout);
}

test('gives every run an output directory of its own, and keeps only a failed one', () => {
  const failed = run(1);
  const passed = run(0);
  try {
    expect(failed.worker).toBe(failed.directory);
    expect(passed.worker).toBe(passed.directory);
    expect(passed.directory).not.toBe(failed.directory);
    expect(existsSync(failed.directory)).toBe(true);
    expect(existsSync(passed.directory)).toBe(false);
  } finally {
    rmSync(failed.directory, { recursive: true, force: true });
  }
}, 60_000);
