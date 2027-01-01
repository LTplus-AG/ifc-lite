#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `.github/workflows/issue-queue.yml`: when it fires, and what its steps run.
 * The gate's own policy is tested in scripts/check-issue-queue.test.mjs, which
 * that workflow runs without installing packages and so cannot parse YAML.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = parse(readFileSync(join(ROOT, '.github/workflows/issue-queue.yml'), 'utf8'));

test('the workflow has NO `paths:` or `branches:` filter, and that is asserted rather than intended', () => {
  // The same claim pr-review-signal.yml makes and the same reason: #3305's gate
  // could not fire on the file it guarded, because that file was in no path
  // filter. A steering gate is worse — the config naming who may steer lives
  // under scripts/, so a path filter would let the PR that edits it dodge the
  // job that runs it.
  assert.deepEqual(Object.keys(WORKFLOW.on), ['pull_request']);
  assert.deepEqual(Object.keys(WORKFLOW.on.pull_request), ['types'], 'a trigger filter lets a PR dodge the gate');
});

test('the workflow re-evaluates on edit and on (un)labelling', () => {
  // `edited` fires on a retarget AND on a body edit that adds `Closes #N`;
  // `labeled`/`unlabeled` are the events that change this gate's answer without
  // changing a single line of code. GitHub's DEFAULT type list is
  // opened/synchronize/reopened and carries none of the three.
  const named = new Set(WORKFLOW.on.pull_request.types);
  for (const t of ['opened', 'synchronize', 'reopened', 'edited', 'labeled', 'unlabeled']) {
    assert.ok(named.has(t), `missing pull_request type \`${t}\` (found: ${[...named].join(', ')})`);
  }
});

/** Runs every shell step with a `node` double and returns each call's arguments. */
function nodeCalls(t) {
  const dir = mkdtempSync(join(tmpdir(), 'issue-queue-workflow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'calls');
  writeFileSync(join(dir, 'node'), '#!/bin/sh\necho "$*" >> "$NODE_LOG"\n', { mode: 0o755 });
  writeFileSync(log, '');
  for (const { name, run: script } of WORKFLOW.jobs['issue-queue'].steps) {
    if (script === undefined) continue;
    // Actions fills in `${{ … }}` before the shell sees the script.
    const step = spawnSync('bash', ['-e', '-c', script.replace(/\$\{\{.*?\}\}/g, '1')], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: `${dir}${delimiter}/usr/bin${delimiter}/bin`, NODE_LOG: log, RUNNER_TEMP: dir },
    });
    assert.equal(step.status, 0, `${name}: ${step.stderr}`);
  }
  return readFileSync(log, 'utf8').trim().split('\n').map((line) => line.split(' '));
}

test('the workflow runs the gate, and its harness first', (t) => {
  const calls = nodeCalls(t);
  const harness = calls.findIndex((args) => args[0] === '--test' && new Set(args).has('scripts/check-issue-queue.test.mjs'));
  const gate = calls.findIndex(([script]) => script === 'scripts/check-issue-queue.mjs');
  assert.notEqual(harness, -1, 'the gate must not be the only thing checked');
  assert.ok(gate > harness, 'the gate must run, after its harness');
});
