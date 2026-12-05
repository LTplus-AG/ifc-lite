/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

import {
  BATCH_REF_EXPRESSION, QUEUE_PUSH_EXPRESSION, QUEUE_REF_PREFIXES, isMergifyBatchRef, isQueueBotPushRun, isQueueBotRef, isQueuePush, isQueueRef,
  queueBotLogin, queueRefExpression,
} from './queue-ref.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('the prefix list is exactly Mergify\'s and the queue bot\'s', () => {
  assert.deepEqual(QUEUE_REF_PREFIXES, ['mergify/merge-queue/', 'queue/']);
});

test('isQueueRef accepts both prefixes and nothing else', () => {
  for (const ok of ['mergify/merge-queue/abc123', 'queue/main/42', 'queue/x']) assert.equal(isQueueRef(ok), true, ok);
  for (const no of ['main', 'fix/queue/x', 'fix/mergify/merge-queue/x', 'queue', 'mergify/merge-queue', 'queued/x', '', null, undefined]) {
    assert.equal(isQueueRef(no), false, String(no));
  }
});

test('isQueueRef ignores case, like Actions startsWith', () => {
  // Actions `startsWith` is case-insensitive, so `Queue/x` is a batch in the
  // workflows; the JS lane decision must reach the same verdict.
  for (const ok of ['Queue/x', 'QUEUE/main/1', 'Mergify/Merge-Queue/abc']) assert.equal(isQueueRef(ok), true, ok);
  assert.equal(isQueueRef('queue/x'), true);
});

test('queueRefExpression spells both prefixes for a workflow', () => {
  assert.equal(
    queueRefExpression('github.head_ref'),
    "(startsWith(github.head_ref, 'mergify/merge-queue/') || startsWith(github.head_ref, 'queue/'))",
  );
});

test('every workflow that names the Mergify prefix names the queue/ prefix on the same ref', () => {
  // Exact per-file counts of paired guards: a guard dropped (or added) in any
  // workflow fails here, not only an unpaired prefix.
  const expected = {
    'claude-review.yml': 1,
    'issue-queue.yml': 1,
    'pr-agent-review.yml': 2,
    'pr-review-signal.yml': 1,
    'pr-risk-label.yml': 1,
    'pr-unresolved-threads.yml': 1,
    'test.yml': 8,
  };
  const dir = join(ROOT, '.github', 'workflows');
  const seen = {};
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      for (const m of line.matchAll(/startsWith\(([^,()]+), 'mergify\/merge-queue\/'\)/g)) {
        seen[f] = (seen[f] ?? 0) + 1;
        assert.ok(line.includes(`startsWith(${m[1]}, 'queue/')`), `${f}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(seen, expected);
});

test('PR gates exempt only Mergify-authored batch PRs, never a branch name alone', () => {
  // A skipped required job reads as passed. A fork or any write-access
  // contributor can name a branch `queue/...`, so the gate exemption must also
  // require the PR author to be Mergify (the queue bot pushes refs, no PRs).
  for (const f of ['issue-queue.yml', 'pr-review-signal.yml', 'pr-risk-label.yml']) {
    const text = readFileSync(join(ROOT, '.github', 'workflows', f), 'utf8');
    const guards = text.split('\n').filter((l) => l.includes("'mergify/merge-queue/'"));
    assert.equal(guards.length, 1, f);
    assert.ok(guards[0].includes("github.event.pull_request.user.login == 'mergify[bot]'"), `${f}: ${guards[0].trim()}`);
  }
});

test('isMergifyBatchRef is exactly Mergify\'s prefix, for trust decisions', () => {
  assert.equal(isMergifyBatchRef('mergify/merge-queue/abc'), true);
  for (const no of ['queue/main/1', 'Queue/x', 'Mergify/Merge-Queue/abc', 'fix/mergify/merge-queue/x', '', null, undefined]) {
    assert.equal(isMergifyBatchRef(no), false, String(no));
  }
});

// ------------------------------------------------------------ queue/** pushes (B-5, B-7)

test('isQueuePush is a push to refs/heads/queue/ and nothing else', () => {
  for (const ref of ['refs/heads/queue/main/42', 'refs/heads/Queue/x']) assert.equal(isQueuePush('push', ref), true, ref);
  for (const ref of ['refs/heads/main', 'refs/heads/queue-build/main/42', 'refs/heads/queue', 'refs/tags/queue/x', 'queue/x', 'refs/heads/fix/queue/x', '', undefined]) {
    assert.equal(isQueuePush('push', ref), false, String(ref));
  }
  for (const event of ['pull_request', 'merge_group', 'workflow_dispatch', undefined]) assert.equal(isQueuePush(event, 'refs/heads/queue/x'), false, String(event));
  assert.equal(QUEUE_PUSH_EXPRESSION, "(github.event_name == 'push' && startsWith(github.ref, 'refs/heads/queue/'))");
  assert.equal(BATCH_REF_EXPRESSION, `(${queueRefExpression('github.head_ref')} || ${QUEUE_PUSH_EXPRESSION})`);
});

test('queue-bot trust needs the exact namespace AND an App login that started and triggered the run', () => {
  assert.equal(isQueueBotRef('queue/main/1'), true);
  for (const no of ['Queue/main/1', 'queue-build/main/1', 'mergify/merge-queue/x', 'fix/queue/x', '', null]) assert.equal(isQueueBotRef(no), false, String(no));
  const BOT = 'example-queue-bot[bot]';
  assert.equal(queueBotLogin(BOT), BOT);
  for (const no of [undefined, null, '', 'example-queue-bot', ' example-queue-bot[bot]', 'example-queue-bot[bot] ', '[bot]', 'a/b[bot]']) assert.equal(queueBotLogin(no), null, JSON.stringify(no));
  const run = (over = {}) => ({ event: 'push', head_branch: 'queue/main/1', actor: { login: BOT }, triggering_actor: { login: BOT }, ...over });
  assert.equal(isQueueBotPushRun(run(), BOT), true);
  for (const [what, r, login] of [
    ['unset login', run(), undefined],
    ['another actor', run({ actor: { login: 'someone' } }), BOT],
    ['another triggering actor', run({ triggering_actor: { login: 'someone' } }), BOT],
    ['a pull_request', run({ event: 'pull_request' }), BOT],
    ['the staging namespace', run({ head_branch: 'queue-build/main/1' }), BOT],
    ['a human login configured', run({ actor: { login: 'someone' }, triggering_actor: { login: 'someone' } }), 'someone'],
  ]) assert.equal(isQueueBotPushRun(r, login), false, what);
});

const TEST_YML = join(ROOT, '.github', 'workflows', 'test.yml');
const testText = () => readFileSync(TEST_YML, 'utf8');
const ifOf = (job) => String(job.if ?? '').replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/\s+/g, ' ').trim();

test('test.yml runs on queue/** pushes, and no workflow names the queue-build staging namespace', () => {
  const wf = parse(testText());
  assert.deepEqual(wf.on.push.branches, ['main', 'queue/**']);
  const dir = join(ROOT, '.github', 'workflows');
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    const yaml = parse(readFileSync(join(dir, f), 'utf8'));
    // Only the parsed triggers and expressions: a comment may explain why CI ignores it.
    assert.ok(!JSON.stringify(yaml).includes('queue-build'), `${f} must ignore queue-build/**`);
  }
});

test('QUEUE_REF_CI off: changes and the aggregate skip, one no-op job reports, nothing else can run', () => {
  const wf = parse(testText());
  const queuePush = "github.event_name == 'push' && startsWith(github.ref, 'refs/heads/queue/')";
  assert.equal(ifOf(wf.jobs.changes), "github.event_name != 'push' || !startsWith(github.ref, 'refs/heads/queue/') || vars.QUEUE_REF_CI == 'on'");
  assert.equal(ifOf(wf.jobs.test), "!cancelled() && needs.changes.result != 'skipped'");
  const off = wf.jobs['queue-ref-ci-off'];
  assert.equal(ifOf(off), `${queuePush} && vars.QUEUE_REF_CI != 'on'`);
  assert.equal(off.needs, undefined, 'the no-op job needs nothing and is needed by nothing');
  assert.ok(!/needs\.[\w-]+|tested-tree|upload-artifact/.test(JSON.stringify(off.steps)), 'the no-op job records no evidence');
  for (const [id, job] of Object.entries(wf.jobs)) {
    if (id === 'changes' || id === 'queue-ref-ci-off') continue;
    assert.ok([].concat(job.needs ?? []).includes('changes'), `${id} must need changes, so the off switch skips it`);
    assert.ok(!(job.needs ?? []).includes?.('queue-ref-ci-off'), `${id} must not need the no-op job`);
    // A job that survives a skipped need must still be false once `changes` is skipped.
    const cond = ifOf(job);
    if (/!cancelled\(\)|always\(\)/.test(cond)) {
      assert.ok(
        ["needs.changes.result != 'skipped'", "needs.build.result == 'success'", "needs.changes.outputs.batch == 'true'", "github.event_name == 'pull_request'"].some((t) => cond.includes(t)),
        `${id} runs on a skipped need; its if: must also fail when changes is skipped: ${cond}`,
      );
    }
  }
});

test('QUEUE_REF_CI on: a queue/** push is a batch, cancels only its own ref, and never replays', () => {
  const text = testText();
  const wf = parse(text);
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(wf.concurrency.group, "${{ github.workflow }}-${{ github.ref }}-${{ github.event_name == 'push' && !startsWith(github.ref, 'refs/heads/queue/') && github.sha || 'pull_request' }}");
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(wf.concurrency['cancel-in-progress'], "${{ (github.event_name == 'pull_request' && github.event.action != 'edited' && !(startsWith(github.head_ref, 'mergify/merge-queue/') || startsWith(github.head_ref, 'queue/'))) || (github.event_name == 'push' && startsWith(github.ref, 'refs/heads/queue/')) }}");
  // Every place `changes` reads the lane step's batch signal falls back on a queue push too.
  const batchLines = text.split('\n').filter((l) => l.includes('steps.lane.outputs.batch'));
  assert.ok(batchLines.length >= 6, String(batchLines.length));
  for (const l of batchLines) assert.ok(l.includes(QUEUE_PUSH_EXPRESSION), l.trim());
  const steps = wf.jobs.changes.steps;
  assert.equal(steps.find((s) => s.id === 'pushreplay').if, "github.event_name == 'push' && github.ref == 'refs/heads/main'");
  assert.ok(steps.find((s) => s.id === 'tree').if.includes(`steps.lane.outputs.batch == 'true' && ${QUEUE_PUSH_EXPRESSION}`), 'a queue push records its tree');
  assert.equal(wf.jobs.changes.outputs.queue_push, `\${{ ${QUEUE_PUSH_EXPRESSION} && 'true' || 'false' }}`);
  assert.ok(ifOf(wf.jobs['viewer-e2e']).includes("|| needs.changes.outputs.queue_push == 'true'"), 'viewer-e2e runs on a queue push');
  assert.ok(ifOf(wf.jobs['typecheck-native']).includes("needs.changes.outputs.queue_push != 'true'"), 'the TS7 shadow skips there, as on merge_group');
  // The release and publish gates fail a queue push (it has not landed). The
  // late-changeset base is the entries ahead (`--queue-ref`), as on a queue PR.
  const late = steps.find((s) => s.name === 'Refuse a release commit that still carries changesets');
  const queueCase = late.run.slice(late.run.indexOf('push:refs/heads/queue/*)'), late.run.indexOf('push:*)'));
  assert.ok(queueCase.includes('CONTEXT=merge') && queueCase.includes(`QUEUE=(--queue-ref "\${REF#refs/heads/}" --queue-head "\${SHA}")`), queueCase);
  assert.ok(late.run.indexOf('push:refs/heads/queue/*)') < late.run.indexOf('push:*)'), 'the queue case precedes the landed-push case');
  assert.equal(late.env.SHA, `\${{ github.sha }}`);
  assert.ok(late.run.includes(`if [ "\${CONTEXT}" = push ]`), late.run);
  const guards = steps.find((s) => s.name?.startsWith('Check publish guards'));
  assert.ok(guards.run.includes(`[[ "\${REF}" != refs/heads/queue/* ]]`), guards.run);
  // Trust: every reader of queue-push evidence gets the App login, and nothing else sets it.
  const loginSteps = Object.values(wf.jobs).flatMap((j) => j.steps ?? []).filter((s) => s.env && 'QUEUE_BOT_LOGIN' in s.env);
  assert.deepEqual(loginSteps.map((s) => s.run.trim()).sort(), [
    'node scripts/ci-push-replay.mjs --probe',
    'node scripts/ci-push-replay.mjs --verify --run "$REPLAY_RUN"',
    'node scripts/native-adapter-reuse.mjs --decide',
    'node scripts/native-adapter-reuse.mjs --decide',
  ]);
  // eslint-disable-next-line no-template-curly-in-string
  for (const s of loginSteps) assert.equal(s.env.QUEUE_BOT_LOGIN, '${{ vars.QUEUE_BOT_LOGIN }}');
});
