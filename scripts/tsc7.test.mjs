/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsc7 = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/tsc7.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' });

test('root tsc stays TypeScript 6 and tsc7.mjs runs TypeScript 7', () => {
  // Without the patch, TS7 (also named `typescript`) wins root `.bin/tsc`, and builds would emit with it.
  const ts7 = JSON.parse(readFileSync(path.join(ROOT, 'node_modules/typescript-7/package.json'), 'utf8'));
  assert.equal(ts7.bin, undefined, 'patches/typescript@7.0.2.patch must drop the TS7 bin entry');
  assert.doesNotMatch(readFileSync(path.join(ROOT, 'node_modules/.bin/tsc'), 'utf8'), /typescript-7/);
  const r = tsc7('--version');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Version 7\./);
});

test('a failing program fails the wrapper', () => {
  const r = tsc7('-p', 'does-not-exist/tsconfig.json', '--noEmit');
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /error TS\d+/);
});
