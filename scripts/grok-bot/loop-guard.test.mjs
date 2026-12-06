/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loopGuard } from './loop-guard.mjs';

const SCRIPT = fileURLToPath(new URL('./loop-guard.mjs', import.meta.url));
const LOUIS = { login: 'louistrue', type: 'User' };

const push = (message, sender = LOUIS) => ({ ref: 'refs/heads/feat/x', head_commit: { id: 'abc', message }, sender });
const comment = (body, sender = LOUIS) => ({ action: 'created', issue: { number: 7 }, comment: { id: 1, body }, sender });

test('a Louis-authored push without the trailer is NOT skipped', () => {
  assert.deepEqual(loopGuard(push('fix(viewer): thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>')), { skip: false });
});

test('a push whose head commit has the Grok-Bot-Run trailer is skipped, even as Louis', () => {
  const v = loopGuard(push('fix: ci\n\nGrok-Bot-Run: run-17\n'));
  assert.equal(v.skip, true);
  assert.match(v.reason, /Grok-Bot-Run trailer/);
});

test('the trailer key is case-insensitive, like git trailers', () => {
  assert.equal(loopGuard(push('fix\n\ngrok-bot-run: r')).skip, true);
});

test('a trailer mentioned mid-line, or with no value, does not count', () => {
  assert.equal(loopGuard(push('docs: describe the Grok-Bot-Run: trailer')).skip, false);
  assert.equal(loopGuard(push('fix\n\nGrok-Bot-Run:   \n')).skip, false);
});

test('workflow_run and check_suite head commits are read too', () => {
  assert.equal(loopGuard({ workflow_run: { head_commit: { message: 'x\n\nGrok-Bot-Run: r' } }, sender: LOUIS }).skip, true);
  assert.equal(loopGuard({ check_suite: { head_commit: { message: 'x\n\nGrok-Bot-Run: r' } }, sender: LOUIS }).skip, true);
  assert.equal(loopGuard({ workflow_run: { head_commit: { message: 'x' } }, sender: LOUIS }).skip, false);
});

test('any event sent by cursor[bot] is skipped', () => {
  const v = loopGuard(push('fix: no trailer', { login: 'cursor[bot]', type: 'Bot' }));
  assert.deepEqual(v, { skip: true, reason: 'sender is cursor[bot]' });
  assert.equal(loopGuard({ action: 'opened', pull_request: { number: 1 }, sender: { login: 'cursor[bot]' } }).skip, true);
});

test('another bot is not mistaken for Grok', () => {
  assert.equal(loopGuard(push('chore', { login: 'coderabbitai[bot]', type: 'Bot' })).skip, false);
  assert.equal(loopGuard(push('chore', { login: 'cursor', type: 'User' })).skip, false);
});

test('a comment carrying the marker is skipped, even as Louis', () => {
  const v = loopGuard(comment('Looked at it.\n<!-- grok-bot-run: run-9 -->'));
  assert.equal(v.skip, true);
  assert.match(v.reason, /run-9/);
});

test('a review body carrying the marker is skipped', () => {
  assert.equal(loopGuard({ action: 'submitted', review: { body: '<!--grok-bot-run:r1-->' }, sender: LOUIS }).skip, true);
});

test('a Louis comment without the marker is not skipped, even when it mentions Grok', () => {
  assert.deepEqual(loopGuard(comment('Grok, please look at the grok-bot-run trailer here')), { skip: false });
});

test('a marker in the PR body, not the triggering comment, does not skip a comment event', () => {
  const e = { ...comment('/queue status'), issue: { number: 7, body: '<!-- grok-bot-run: r -->' } };
  assert.deepEqual(loopGuard(e), { skip: false });
});

test('an event with none of the fields is not skipped', () => {
  assert.deepEqual(loopGuard({}), { skip: false });
});

test('a non-object event throws', () => {
  assert.throws(() => loopGuard(null), TypeError);
});

function cli(event) {
  const dir = mkdtempSync(join(tmpdir(), 'loop-guard-'));
  const file = join(dir, 'event.json');
  writeFileSync(file, typeof event === 'string' ? event : JSON.stringify(event));
  return spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
}

test('CLI: exit 0 and skip:false for a Louis push', () => {
  const r = cli(push('fix'));
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), { skip: false });
});

test('CLI: exit 3 for a Grok push', () => {
  const r = cli(push('fix\n\nGrok-Bot-Run: r'));
  assert.equal(r.status, 3);
  assert.equal(JSON.parse(r.stdout).skip, true);
});

test('CLI: exit 2 and skip:true for an unreadable event (fail closed)', () => {
  const r = cli('{not json');
  assert.equal(r.status, 2);
  assert.equal(JSON.parse(r.stdout).skip, true);
});

test('CLI: exit 2 without an event path', () => {
  const env = { ...process.env };
  delete env.GITHUB_EVENT_PATH;
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env });
  assert.equal(r.status, 2);
});
