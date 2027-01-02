/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The package exposes the Node-only Rattle adapter on `./rattle` while keeping
 * the browser main entry point completely free of Node built-ins and `/rattle/`.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('exposes the ./rattle Node subpath in package.json', () => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
    exports?: Record<string, { types?: string; import?: string; default?: string }>;
  };
  expect(pkg.exports?.['./rattle']).toEqual({
    types: './dist/rattle/index.d.ts',
    import: './dist/rattle/index.js',
    default: './dist/rattle/index.js',
  });
});

it('keeps child_process, Docker transport, manifest installer, and the adapter out of the main entry', async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'esm', metafile: true, logLevel: 'silent',
  });
  expect(Object.keys(result.metafile.inputs).filter(file => file.includes('/rattle/'))).toEqual([]);
  expect(result.outputFiles[0].text).not.toMatch(/child_process|node:/);
}, 60_000);
