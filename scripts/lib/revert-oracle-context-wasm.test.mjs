/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The oracle job has no wasm-pack, so tests guarded by `skipWithoutContextWasm`
// throw there unless the oracle says the missing WASM is expected (#14445).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

import { runPlan } from './revert-oracle-run-plan.mjs';

const VARIABLE = 'IFC_LITE_ALLOW_MISSING_CONTEXT_WASM';
const NOT_BUILT = /context WASM is not built in this checkout/;

/** Run a plan whose stand-in vitest skips everything if the variable is 1, else passes. */
function runFakePlan({ source, wasm }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oracle-context-wasm-')));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write('node_modules/vitest/package.json', JSON.stringify({ name: 'vitest', bin: { vitest: 'cli.mjs' } }));
  write('node_modules/vitest/cli.mjs', [
    `if (process.argv[2] === '--version') console.log('vitest/5.1.2');`,
    `else if (process.argv[2] === 'list') console.log('src/a.test.ts');`,
    `else if (process.env.${VARIABLE} === '1') console.log(' Test Files  1 skipped (1)\\n      Tests  2 skipped (2)');`,
    `else console.log(' Test Files  1 passed (1)\\n      Tests  2 passed (2)');`,
  ].join('\n'));
  write('src/a.test.ts', source);
  if (wasm) write('packages/tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm', '');
  const inherited = process.env[VARIABLE];
  delete process.env[VARIABLE];
  const lines = [];
  try {
    const parsed = runPlan({
      dir: root, file: 'src/a.test.ts', relFiles: ['src/a.test.ts'], files: ['src/a.test.ts'],
      runner: { family: 'vitest', bin: 'vitest', args: ['run', '--reporter=default', 'src/a.test.ts'] },
    }, root, 'baseline', (line) => lines.push(line));
    return { parsed, log: lines.join('\n') };
  } finally {
    if (inherited !== undefined) process.env[VARIABLE] = inherited;
    rmSync(root, { recursive: true, force: true });
  }
}

const guarded = 'const skip = skipWithoutContextWasm();';

test('a guarded file skips without the WASM and the evidence says why', () => {
  const { parsed, log } = runFakePlan({ source: guarded, wasm: false });
  assert.equal(parsed.kind, 'all-skipped');
  assert.match(parsed.evidence[0], NOT_BUILT);
  assert.match(log, NOT_BUILT);
});

test('a guarded file runs when the WASM is built', () => {
  const { parsed, log } = runFakePlan({ source: guarded, wasm: true });
  assert.equal(parsed.kind, 'pass');
  assert.doesNotMatch(log, NOT_BUILT);
});

test('a file that does not use the guard is untouched', () => {
  const { parsed, log } = runFakePlan({ source: '', wasm: false });
  assert.equal(parsed.kind, 'pass');
  assert.doesNotMatch(log, NOT_BUILT);
});
