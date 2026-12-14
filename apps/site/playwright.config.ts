import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineConfig } from '@playwright/test';

/** A port on 127.0.0.1 that nothing listens on at the moment. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === 'object') {
          resolve(address.port);
        } else {
          reject(new Error('The system did not assign a port.'));
        }
      });
    });
  });
}

// Every run serves its own build on a port of its own, so runs in two worktrees at the same time
// never test each other's build. The runner picks the port once and leaves it in the environment;
// the workers it starts inherit the environment and load this file with the same port. Set
// CALLIS_SITE_TEST_PORT to choose the port yourself.
process.env.CALLIS_SITE_TEST_PORT ??= String(await freePort());
const port = process.env.CALLIS_SITE_TEST_PORT;
const origin = `http://127.0.0.1:${port}`;

// Every run also writes its results to a directory of its own: Playwright deletes the output
// directory when a run starts, so in a shared one a run deletes what another is still writing. The
// runner names the directory once, and its workers inherit the name. A passed run removes it; a
// failed run keeps it, because its traces and error contexts explain the failure.
if (process.env.CALLIS_SITE_TEST_OUTPUT === undefined) {
  const directory = join(tmpdir(), `callis-site-test-${randomUUID()}`);
  process.env.CALLIS_SITE_TEST_OUTPUT = directory;
  process.on('exit', (code) => {
    if (code === 0) {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

export default defineConfig({
  testDir: './test/browser',
  outputDir: process.env.CALLIS_SITE_TEST_OUTPUT,
  use: { baseURL: origin },
  webServer: {
    command: `pnpm exec vite preview --config test/browser/preview.config.ts --host 127.0.0.1 --port ${port} --strictPort --outDir build/client`,
    url: `${origin}/playground/`,
    // A server that already listens on the port is not this run's: fail rather than test it.
    reuseExistingServer: false,
  },
});
