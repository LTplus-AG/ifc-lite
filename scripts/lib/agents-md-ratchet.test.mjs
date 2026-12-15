/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The AGENTS.md budget classification, extracted from check-agents-md-size.mjs
// in #13376. The CLI's own spawn tests stay in scripts/check-agents-md-size.test.mjs.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_BUDGET, auditBudgets, longLines, planUpdate, trackedAgentsFiles,
} from './agents-md-ratchet.mjs';

// Each test file runs in its own process, so these need no restoring. The
// GIT_DIR family is dropped so a run from inside a git hook still targets the
// throwaway repo, and the user's git config is shut out, as in
// git-lfs-usage.test.mjs.
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete process.env[k];
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'agents-md-ratchet-')));
const globalConfig = join(sandbox, 'gitconfig');
writeFileSync(globalConfig, '');
process.env.GIT_CONFIG_GLOBAL = globalConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.XDG_CONFIG_HOME = join(sandbox, 'xdg');
process.env.HOME = join(sandbox, 'home');
process.env.USERPROFILE = process.env.HOME; // os.homedir() on Windows

after(() => rmSync(sandbox, { recursive: true, force: true }));

const budgets = (rows) => new Map(Object.entries(rows));

test('planUpdate records an empty file as 1 byte and does not call that a lowering', () => {
  const plan = planUpdate([{ rel: 'AGENTS.md', bytes: 0 }], budgets({ 'AGENTS.md': 1 }));
  assert.equal(plan.next.get('AGENTS.md'), 1);
  assert.deepEqual([plan.raised, plan.added, plan.lowered, plan.removed], [[], [], [], []]);
});

test('planUpdate splits new rows at the default: over it loosens, under it tightens', () => {
  const plan = planUpdate(
    [
      { rel: 'a/AGENTS.md', bytes: DEFAULT_BUDGET + 1 },
      { rel: 'b/AGENTS.md', bytes: DEFAULT_BUDGET },
    ],
    budgets({}),
  );
  assert.deepEqual(plan.added, [`  a/AGENTS.md: ${DEFAULT_BUDGET + 1} bytes (new row, over the 6000-byte default)`]);
  assert.deepEqual(plan.lowered, [`  b/AGENTS.md: ${DEFAULT_BUDGET} bytes (new row, was the 6000-byte default)`]);
});

test('planUpdate reports raises, lowerings and rows whose file is gone', () => {
  const plan = planUpdate(
    [
      { rel: 'up/AGENTS.md', bytes: 120 },
      { rel: 'down/AGENTS.md', bytes: 80 },
    ],
    budgets({ 'up/AGENTS.md': 100, 'down/AGENTS.md': 100, 'gone/AGENTS.md': 50 }),
  );
  assert.deepEqual(plan.raised, ['  up/AGENTS.md: 120 bytes, budget 100 (+20)']);
  assert.deepEqual(plan.lowered, ['  down/AGENTS.md: 80 bytes, budget 100 (-20)']);
  assert.deepEqual(plan.removed, ['  gone/AGENTS.md (budget 50) is no longer a tracked file']);
  assert.deepEqual([...plan.next], [['up/AGENTS.md', 120], ['down/AGENTS.md', 80]]);
});

test('auditBudgets gives no headroom note for an empty file at its clamped budget', () => {
  const audit = auditBudgets([{ rel: 'AGENTS.md', bytes: 0 }], budgets({ 'AGENTS.md': 1 }));
  assert.deepEqual(audit.slack, []);
});

test('auditBudgets sorts each file into exactly one bucket', () => {
  const audit = auditBudgets(
    [
      { rel: 'grew/AGENTS.md', bytes: 101 },
      { rel: 'big/AGENTS.md', bytes: DEFAULT_BUDGET + 5 },
      { rel: 'small/AGENTS.md', bytes: 10 },
      { rel: 'slack/AGENTS.md', bytes: 90 },
      { rel: 'exact/AGENTS.md', bytes: 100 },
    ],
    budgets({ 'grew/AGENTS.md': 100, 'slack/AGENTS.md': 100, 'exact/AGENTS.md': 100, 'gone/AGENTS.md': 7 }),
  );
  assert.deepEqual(audit, {
    grew: ['  grew/AGENTS.md: 101 bytes, budget 100 (+1)'],
    newOverDefault: [`  big/AGENTS.md: ${DEFAULT_BUDGET + 5} bytes (default 6000, +5)`],
    unrecorded: ['  small/AGENTS.md: 10 bytes, no row'],
    slack: ['  slack/AGENTS.md: 90 bytes, budget 100 (10 bytes of headroom)'],
    missing: ['  gone/AGENTS.md (budget 7)'],
  });
});

test('longLines counts characters, not bytes, and numbers lines from 1', () => {
  // 'ééé' is 6 bytes but 3 characters, so it stays under a 4-character limit.
  assert.deepEqual(longLines('ééé\nabcde\nfine', 4), [{ line: 2, chars: 5 }]);
});

test('trackedAgentsFiles lists tracked AGENTS.md by exact name and refuses a root below the top', () => {
  const repo = join(sandbox, 'repo');
  for (const rel of ['AGENTS.md', 'sub/AGENTS.md', 'sub/FOO-AGENTS.md', 'untracked/AGENTS.md']) {
    mkdirSync(join(repo, rel, '..'), { recursive: true });
    writeFileSync(join(repo, rel), '# rules\n');
  }
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', repo, 'add', 'AGENTS.md', 'sub']);
  assert.deepEqual(trackedAgentsFiles(repo), ['AGENTS.md', 'sub/AGENTS.md']);
  assert.throws(() => trackedAgentsFiles(join(repo, 'sub')), /is not the top of its git worktree/);
});
