/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { Console } from 'node:console';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { build, preview, version } from 'vite';

globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
// The test driver uses the workspace's Playwright. Only the isolated npm
// consumer supplies Vite and the packages bundled into the browser.
const { prepareExamples, runExamples } = await import(process.argv[2]);
const started = performance.now();
const examples = prepareExamples();
await build({ configFile: false, logLevel: 'silent', worker: { format: 'es' },
  build: { target: 'esnext', outDir: 'browser-dist', minify: false } });
const files = readdirSync('browser-dist', { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry =>
    relative('browser-dist', join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
assert.ok(files.some(file => /geometry\.worker[^/]*\.js$/.test(file)), 'Browser build must emit the geometry worker');
assert.ok(files.some(file => file.endsWith('.wasm')), 'Browser build must emit the real WASM artifact');
const server = await preview({ configFile: false, logLevel: 'silent', build: { outDir: 'browser-dist' },
  preview: { host: '127.0.0.1', port: 0, headers: {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
  } } });
try {
  const receipt = await runExamples(server.resolvedUrls.local[0], examples);
  const elapsedMs = Math.round(performance.now() - started);
  process.stdout.write(JSON.stringify({ viteVersion: version, files, ...receipt, elapsedMs }) + '\n');
} finally {
  await server.close();
}
