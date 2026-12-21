/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// A package whose vitest config defines `projects` lists its files as
// `[project] path`. The oracle must still attribute the run to the selected
// file; otherwise every change in that package is BASELINE-BROKEN (#14380).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { runPlan } from './revert-oracle-run-plan.mjs';

/** A package with a stand-in vitest that lists files the way vitest does. */
function fakeVitestPackage(listing) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oracle-vitest-projects-')));
  const bin = join(root, 'node_modules', 'vitest');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'package.json'), JSON.stringify({ name: 'vitest', bin: { vitest: 'cli.mjs' } }));
  writeFileSync(join(bin, 'cli.mjs'), [
    `if (process.argv[2] === '--version') console.log('vitest/5.1.2');`,
    `else if (process.argv[2] === 'list') console.log(${JSON.stringify(listing)});`,
    `else console.log(' Test Files  1 passed (1)\\n      Tests  1 passed (1)');`,
  ].join('\n'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.test.ts'), '');
  return root;
}

function runFakePlan(listing) {
  const root = fakeVitestPackage(listing);
  try {
    return runPlan({
      dir: root, file: 'src/a.test.ts', relFiles: ['src/a.test.ts'], files: ['src/a.test.ts'],
      runner: { family: 'vitest', bin: 'vitest', args: ['run', '--reporter=default', 'src/a.test.ts'] },
    }, root, 'baseline', () => {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('attributes a vitest run whose listing carries a [project] label', () => {
  const parsed = runFakePlan('[durable] src/a.test.ts');
  assert.equal(parsed.kind, 'pass');
  assert.equal(parsed.attributed, true, `listed ${JSON.stringify(parsed.executionFiles)}`);
});

test('still attributes a vitest run listed without a project label', () => {
  const parsed = runFakePlan('src/a.test.ts');
  assert.equal(parsed.kind, 'pass');
  assert.equal(parsed.attributed, true, `listed ${JSON.stringify(parsed.executionFiles)}`);
});
