/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const viewerRequire = createRequire(new URL('../apps/viewer/package.json', import.meta.url));
const { build } = await import(pathToFileURL(viewerRequire.resolve('vite')).href);

test('the lazy operation catalogue ships within its JavaScript budget (#12922)', async () => {
  const entry = fileURLToPath(new URL('../apps/viewer/src/lib/agent-tools/operations/generated/contracts.ts', import.meta.url));
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    build: {
      target: 'esnext',
      write: false,
      minify: 'oxc',
      reportCompressedSize: false,
      rollupOptions: {
        input: entry,
        preserveEntrySignatures: 'strict',
      },
    },
  });
  assert.ok(!Array.isArray(result) && 'output' in result, 'expected one Rollup build output');
  const chunk = result.output.find(asset => asset.type === 'chunk' && asset.isEntry);
  assert.ok(chunk?.type === 'chunk' && chunk.exports.includes('operationContracts'));

  const bytes = Buffer.byteLength(chunk.code);
  assert.ok(bytes <= 210 * 1024, `operation catalogue built to ${bytes} bytes, over 210 KiB`);
});
