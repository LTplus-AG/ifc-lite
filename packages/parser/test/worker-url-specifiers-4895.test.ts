/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';

let workspace: string;
let dist: string;
let caller: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'parser package '));
  dist = join(workspace, 'dist');
  mkdirSync(join(dist, 'nested'), { recursive: true });
  caller = join(dist, 'nested', 'client.mjs');
});

afterEach(() => rmSync(workspace, { recursive: true, force: true }));

function run(script: string, ...flags: string[]) {
  const entry = fileURLToPath(new URL('../../../scripts/' + script + '.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [entry, dist, ...flags], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('#4895 published module loads both emitted worker URLs and preserves literal examples', () => {
  writeFileSync(join(dist, 'parse.js'), '');
  writeFileSync(join(dist, 'nested', 'index.js'), '');
  const example = "new URL('../parse.ts', import.meta.url)";
  writeFileSync(caller, [
    'import { existsSync } from "node:fs";',
    'const first = new URL( /* worker */ "../parse.ts?pool=2#init", import.meta.url);',
    "const second = new URL('./index.ts', import.meta.url);",
    'if (!existsSync(first) || !existsSync(second)) process.exit(2);',
    'console.log(first.search, first.hash, "' + example + '", new URL("./index.ts", "https://example.org").pathname);',
  ].join('\n'));

  const rewrite = run('rewrite-worker-urls');
  expect(rewrite.status, rewrite.stderr).toBe(0);
  const execute = spawnSync(process.execPath, [caller], { encoding: 'utf8' });
  expect(execute.status, execute.stderr).toBe(0);
  expect(execute.stdout.trim()).toBe('?pool=2 #init ' + example + ' /index.ts');
  const once = readFileSync(caller, 'utf8');
  expect(run('rewrite-worker-urls').status).toBe(0);
  expect(readFileSync(caller, 'utf8')).toBe(once);
  const verify = run('verify-dist-worker-urls');
  expect(verify.status, verify.stderr).toBe(0);
  expect(verify.stdout).toMatch(/\b2\b/);
  rmSync(join(dist, 'parse.js'));
  const broken = run('verify-dist-worker-urls', '--scripts-only');
  expect(broken.status).toBe(1);
  expect(broken.stderr).toContain('../parse.js');
});

test('#4895 verifier reports every invalid destination even when a sibling exists outside dist', () => {
  writeFileSync(join(workspace, 'external.js'), '');
  mkdirSync(join(dist, 'directory.js'));
  const invalid = ['../../external.ts', '../directory.js', './missing.cjs', '../'];
  writeFileSync(join(dist, 'nested', 'caller.cjs'),
    invalid.map(path => 'new URL("' + path + '", import.meta.url);').join('\n'));
  expect(run('rewrite-worker-urls').status).toBe(0);
  const verify = run('verify-dist-worker-urls');
  expect(verify.status).toBe(1);
  for (const path of invalid) expect(verify.stderr).toContain(path);
});

test('scripts-only packages may resolve non-script assets through dependencies', () => {
  writeFileSync(caller, 'new URL("./engine.wasm", import.meta.url);');
  expect(run('verify-dist-worker-urls', '--scripts-only').status).toBe(0);
  expect(run('verify-dist-worker-urls').status).toBe(1);
});
