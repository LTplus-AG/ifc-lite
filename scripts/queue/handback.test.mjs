/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Cutover / rollback handback (scripts/queue/handback.mjs) against a fake GitHub and Worker.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  HandbackError,
  assertSafeBypass,
  findMainRuleset,
  inFlight,
  parseActor,
  planCutover,
  planRollback,
  previousFromSnapshot,
  runHandback,
  tickConfirms,
  verifyReadback,
} from './lib/handback.mjs';

const QUEUE = { actor_id: 6010683, actor_type: 'Integration', bypass_mode: 'always' };
const MERGIFY = { actor_id: 10562, actor_type: 'Integration', bypass_mode: 'exempt' };
const RULES = [
  { type: 'deletion', parameters: null },
  { type: 'update', parameters: null },
  { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'ci', integration_id: 15368 }], strict_required_status_checks_policy: false } },
];

function ruleset(bypass) {
  return {
    id: 42,
    name: 'main',
    target: 'branch',
    source_type: 'Repository',
    enforcement: 'active',
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: structuredClone(RULES),
    bypass_actors: structuredClone(bypass),
  };
}

/** A fake repo + Worker. The Worker ticks on every status() read and reads the variable then. */
function world({ bypass = [MERGIFY], queueEnabled = 'false', batches = [], prs = {}, ignorePut = false, workerDown = false, statusFailOnce = false, mergifyPaused, workerRepo = 'o/r', pause = { manual: null, safety: null }, labelled = 1, staleWorkerOnce = false, failGetAfterPuts = Infinity, failPutAt = 0 } = {}) {
  const w = { rs: ruleset(bypass), vars: queueEnabled === null ? {} : { QUEUE_ENABLED: queueEnabled }, calls: [], files: [], logs: [], t: 1_000_000, history: [] };
  w.history.push(structuredClone(w.rs.bypass_actors));
  const io = {
    now: () => w.t,
    sleep: async (ms) => {
      w.t += ms;
    },
    log: (l) => w.logs.push(l),
    writeJson: async (name, value) => {
      w.files.push({ name, value: structuredClone(value), afterCalls: w.calls.length });
      return `/out/${name}.json`;
    },
    status: async () => {
      if (workerDown) throw new Error('GET /status answered 404');
      if (statusFailOnce) {
        statusFailOnce = false;
        throw new Error('GET /status answered 503');
      }
      w.t += 1000;
      const repoField = workerRepo === null ? {} : { repo: workerRepo };
      if (staleWorkerOnce) {
        // The last tick predates a variable change: it still read the old value.
        staleWorkerOnce = false;
        return { ...repoField, configured: true, queueEnabled: w.vars.QUEUE_ENABLED !== 'true', pause, lastTick: { at: w.t - 500_000, ok: true, error: null }, batches, prs: [] };
      }
      return { ...repoField, configured: true, queueEnabled: w.vars.QUEUE_ENABLED === 'true', pause, lastTick: { at: w.t, ok: true, error: null }, batches, prs: [] };
    },
    gh: async (method, path, body) => {
      w.calls.push({ method, path, body: structuredClone(body) });
      w.t += 10;
      if (method === 'GET' && path === 'repos/o/r') return { default_branch: 'main' };
      if (method === 'GET' && path.startsWith('repos/o/r/rulesets?')) return [{ id: 42, target: 'branch' }];
      if (method === 'GET' && path === 'repos/o/r/rulesets/42') {
        if (w.history.length - 1 >= failGetAfterPuts) throw new Error('gh api GET rulesets/42: HTTP 502');
        return structuredClone(w.rs);
      }
      if (method === 'PUT' && path === 'repos/o/r/rulesets/42') {
        if (w.history.length === failPutAt) throw new Error('gh api PUT rulesets/42: Validation Failed (HTTP 422)');
        if (!ignorePut) w.rs.bypass_actors = structuredClone(body.bypass_actors);
        w.history.push(structuredClone(w.rs.bypass_actors));
        return structuredClone(w.rs);
      }
      if (path === 'repos/o/r/actions/variables/QUEUE_ENABLED') {
        if (!('QUEUE_ENABLED' in w.vars)) throw new Error('gh api: Not Found (HTTP 404)');
        if (method === 'GET') return { name: 'QUEUE_ENABLED', value: w.vars.QUEUE_ENABLED };
        w.vars.QUEUE_ENABLED = body.value;
        return null;
      }
      if (method === 'POST' && path === 'repos/o/r/actions/variables') {
        w.vars[body.name] = body.value;
        return null;
      }
      if (method === 'GET' && path === 'repos/o/r/commits/main') return { sha: 'a'.repeat(40) };
      if (method === 'GET' && path.startsWith('repos/o/r/issues?')) {
        const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1);
        const label = new URL(path, 'https://api.github.com/').searchParams.get('labels');
        const groups = Array.isArray(labelled) ? labelled : Array.from({ length: labelled }, () => ['queue']);
        const all = groups
          .map((names, i) => ({ number: 7 + i, title: `pr ${7 + i}`, labels: names.map(name => ({ name })), pull_request: {} }))
          .filter(issue => issue.labels.some(item => item.name === label));
        return all.slice((page - 1) * 100, page * 100);
      }
      const pr = /^repos\/o\/r\/pulls\/(\d+)$/.exec(path);
      if (method === 'GET' && pr) return prs[pr[1]] ?? { state: 'open', merged_at: null, title: `#${pr[1]}`, head: { sha: 'h' } };
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
  if (mergifyPaused !== undefined) {
    w.mergifyPaused = mergifyPaused;
    io.mergify = async (method, path) => {
      w.calls.push({ method: `MERGIFY ${method}`, path });
      if (method === 'PUT') w.mergifyPaused = true;
      if (method === 'DELETE') w.mergifyPaused = false;
      return { paused: w.mergifyPaused };
    };
  }
  return { w, io };
}

const writes = (w) => w.calls.filter((c) => c.method !== 'GET');
const base = { repo: 'o/r', queueActor: QUEUE, tickTimeoutMs: 30_000 };

test('parseActor accepts only GitHub App actors', () => {
  assert.deepEqual(parseActor('Integration:10562:exempt'), MERGIFY);
  assert.deepEqual(parseActor('Integration:6010683'), QUEUE);
  assert.equal(parseActor('none'), null);
  assert.throws(() => parseActor('User:123'), HandbackError);
  assert.throws(() => parseActor('RepositoryRole:5'), HandbackError);
});

test('assertSafeBypass refuses two actors, non-Apps and denied Apps', () => {
  assert.doesNotThrow(() => assertSafeBypass([QUEUE], { queueActor: QUEUE }));
  assert.doesNotThrow(() => assertSafeBypass([], { queueActor: QUEUE }));
  assert.throws(() => assertSafeBypass([QUEUE, MERGIFY], { queueActor: QUEUE }), /simultaneous/);
  assert.throws(() => assertSafeBypass([{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }], { queueActor: QUEUE }), /only GitHub Apps/);
  assert.throws(() => assertSafeBypass([{ actor_id: null, actor_type: 'OrganizationAdmin', bypass_mode: 'always' }], { queueActor: QUEUE }), /only GitHub Apps/);
  assert.throws(() => assertSafeBypass([MERGIFY], { queueActor: QUEUE, deniedAppIds: [10562] }), /deny list/);
});

test('findMainRuleset picks the one active repository ruleset on the default branch', () => {
  const push = { ...ruleset([]), id: 1, target: 'push' };
  const queue = { ...ruleset([]), id: 2, conditions: { ref_name: { include: ['refs/heads/queue/**'] } } };
  const off = { ...ruleset([]), id: 3, enforcement: 'disabled' };
  assert.equal(findMainRuleset([push, queue, off, ruleset([])]).id, 42);
  assert.throws(() => findMainRuleset([push, queue]), /found 0/);
  assert.throws(() => findMainRuleset([ruleset([]), { ...ruleset([]), id: 43 }]), /found 2/);
});

test('planCutover swaps the previous actor for the queue App in one list', () => {
  assert.deepEqual(planCutover([MERGIFY], QUEUE), { noop: false, previous: [MERGIFY], next: [QUEUE] });
  assert.deepEqual(planCutover([], QUEUE).next, [QUEUE]);
  assert.equal(planCutover([QUEUE], QUEUE).noop, true);
  assert.throws(() => planCutover([QUEUE, MERGIFY], QUEUE), /already lists the queue App/);
  assert.throws(() => planCutover([MERGIFY, { ...MERGIFY, actor_id: 1 }], QUEUE), /2 bypass actors/);
});

test('planRollback fences first and never plans both actors', () => {
  assert.deepEqual(planRollback([QUEUE], QUEUE, [MERGIFY]), { noop: false, fence: [], restore: [MERGIFY] });
  assert.deepEqual(planRollback([QUEUE], QUEUE, []), { noop: false, fence: [], restore: [] });
  assert.equal(planRollback([MERGIFY], QUEUE, [MERGIFY]).noop, true);
  assert.equal(planRollback([], QUEUE, []).noop, true);
  assert.deepEqual(planRollback([], QUEUE, [MERGIFY]), { noop: false, fence: [], restore: [MERGIFY] }, 'resumes after a failed restore');
  assert.throws(() => planRollback([QUEUE, MERGIFY], QUEUE, [MERGIFY]), /simultaneous/);
  assert.throws(() => planRollback([QUEUE], QUEUE, [QUEUE]), /queue App itself/);
  assert.throws(() => planRollback([{ ...MERGIFY, actor_id: 99 }], QUEUE, [MERGIFY]), /neither/);
});

test('verifyReadback ignores rule order and nulls, catches rule and bypass drift', () => {
  const before = ruleset([MERGIFY]);
  const after = ruleset([QUEUE]);
  after.rules.reverse();
  after.rules[after.rules.findIndex((r) => r.type === 'deletion')] = { type: 'deletion' };
  assert.deepEqual(verifyReadback(before, after, [QUEUE]), []);
  assert.match(verifyReadback(before, after, [MERGIFY])[0], /bypass is Integration:6010683/);
  const changed = ruleset([QUEUE]);
  changed.rules = changed.rules.filter((r) => r.type !== 'update');
  assert.deepEqual(verifyReadback(before, changed, [QUEUE]), ['rules changed']);
});

test('tickConfirms needs a fresh, healthy tick that read the expected switch', () => {
  const s = (at, ok, q) => ({ lastTick: { at, ok }, queueEnabled: q });
  assert.equal(tickConfirms(s(10, true, true), 5, true), true);
  assert.equal(tickConfirms(s(4, true, true), 5, true), false, 'tick before the switch');
  assert.equal(tickConfirms(s(10, false, true), 5, true), false, 'failed tick');
  assert.equal(tickConfirms(s(10, true, false), 5, true), false, 'read the old value');
  assert.equal(tickConfirms(null, 5, true), false);
});

test('inFlight joins Worker batches with GitHub PR state', () => {
  const status = { batches: [{ id: 'b1', ref: 'queue/main/b1', status: 'testing', prs: [3, 4] }], prs: [{ pr: 9, status: 'queued', title: '' }, { pr: 10, status: 'waiting', title: '' }] };
  const prs = new Map([
    [3, { state: 'closed', merged_at: '2026-12-04T00:00:00Z', merge_commit_sha: 'b'.repeat(40) }],
    [4, { state: 'open', merged_at: null }],
    [9, { state: 'closed', merged_at: null }],
  ]);
  const rows = inFlight(status, prs, 'c'.repeat(40), { handingBack: true });
  assert.deepEqual(rows.map((r) => [r.pr, r.batch, r.state]), [[3, 'b1', 'merged'], [4, 'b1', 'open'], [9, null, 'closed']]);
  assert.match(rows[1].action, /requeue/);
  assert.match(inFlight(status, prs, 'c'.repeat(40))[1].action, /still in the queue/);
});

test('inFlight keeps one row per batch when a PR sits in two batches', () => {
  const status = { batches: [{ id: 'b4', ref: 'r4', status: 'testing', prs: [18] }, { id: 'b6', ref: 'r6', status: 'failed', prs: [18] }], prs: [{ pr: 18, status: 'testing', title: '' }] };
  const rows = inFlight(status, new Map([[18, { state: 'open', merged_at: null }]]), 'c'.repeat(40), { handingBack: true });
  assert.deepEqual(rows.map((r) => [r.pr, r.batch, r.batchStatus]), [[18, 'b4', 'testing'], [18, 'b6', 'failed']]);
});

test('previousFromSnapshot takes the pre-cutover bypass and refuses other files', () => {
  const snap = (command, bypass, repo = 'o/r') => ({ command, repo, ruleset: ruleset(bypass) });
  assert.deepEqual(previousFromSnapshot(snap('cutover', [MERGIFY]), QUEUE, 'o/r'), [MERGIFY]);
  assert.deepEqual(previousFromSnapshot(snap('cutover', []), QUEUE, 'O/R'), []);
  assert.throws(() => previousFromSnapshot(snap('rollback', [QUEUE]), QUEUE, 'o/r'), /cutover snapshot/);
  assert.throws(() => previousFromSnapshot(snap('cutover', [QUEUE]), QUEUE, 'o/r'), /not a pre-cutover/);
  assert.throws(() => previousFromSnapshot(snap('cutover', [], 'o/sandbox'), QUEUE, 'o/r'), /snapshot of o\/sandbox, not o\/r/);
  assert.throws(() => previousFromSnapshot({ command: 'cutover', ruleset: ruleset([]) }, QUEUE, 'o/r'), /\(no repo\)/);
});

test('a dry run writes the snapshot and changes nothing', async () => {
  const { w, io } = world();
  const r = await runHandback(io, { ...base, command: 'cutover' });
  assert.deepEqual(writes(w), []);
  assert.equal(w.files[0].name, 'cutover-snapshot');
  assert.deepEqual(w.files[0].value.ruleset.bypass_actors, [MERGIFY]);
  assert.deepEqual(r.plan.next, [QUEUE]);
  assert.match(r.notes[0], /Mergify: pause/);
});

test('cutover: snapshot first, one ruleset update, switch on, active tick confirmed', async () => {
  const { w, io } = world({ queueEnabled: null });
  const r = await runHandback(io, { ...base, command: 'cutover', apply: true });
  assert.equal(w.files[0].name, 'cutover-snapshot');
  assert.equal(w.files[0].afterCalls <= w.calls.findIndex((c) => c.method !== 'GET'), true, 'snapshot before the first write');
  const puts = w.calls.filter((c) => c.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.deepEqual(puts[0].body, { bypass_actors: [QUEUE] });
  assert.deepEqual(w.rs.bypass_actors, [QUEUE]);
  assert.equal(w.vars.QUEUE_ENABLED, 'true', 'created when unset');
  assert.ok(r.steps.some((s) => s.step === 'tick reads QUEUE_ENABLED=true'));
  assert.ok(w.history.every((h) => h.length <= 1));
});

test('rollback: fence, report-only tick, in-flight listed, then restore; never two actors', async () => {
  const batches = [{ id: 'b9', ref: 'queue/main/b9', status: 'testing', prs: [7] }];
  const { w, io } = world({ bypass: [QUEUE], queueEnabled: 'true', batches });
  const r = await runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true });
  const puts = w.calls.filter((c) => c.method === 'PUT').map((c) => c.body.bypass_actors);
  assert.deepEqual(puts, [[], [MERGIFY]]);
  assert.deepEqual(w.history, [[QUEUE], [], [MERGIFY]]);
  const fenceAt = w.calls.findIndex((c) => c.method === 'PUT');
  const switchAt = w.calls.findIndex((c) => c.method === 'PATCH');
  const restoreAt = w.calls.findLastIndex((c) => c.method === 'PUT');
  assert.ok(fenceAt < switchAt && switchAt < restoreAt, 'fence, then switch off, then restore');
  assert.equal(w.vars.QUEUE_ENABLED, 'false');
  assert.deepEqual(r.inFlight.map((x) => [x.pr, x.batch, x.state]), [[7, 'b9', 'open']]);
  assert.ok(r.steps.some((s) => s.step === 'tick reads QUEUE_ENABLED=false'));
});

test('rollback refuses when main already lists both actors, before any write', async () => {
  const { w, io } = world({ bypass: [QUEUE, MERGIFY], queueEnabled: 'true' });
  await assert.rejects(runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true }), /simultaneous/);
  assert.deepEqual(writes(w), []);
  assert.equal(w.files.at(-1).name, 'rollback-report');
  assert.match(w.files.at(-1).value.error, /simultaneous/);
  assert.equal(w.files[0].name, 'rollback-snapshot');
});

test('a read-back that differs from the plan stops the run', async () => {
  const { w, io } = world({ ignorePut: true });
  await assert.rejects(runHandback(io, { ...base, command: 'cutover', apply: true }), /read-back differs/);
  assert.equal(w.vars.QUEUE_ENABLED, 'false', 'switch left alone');
});

test('cutover with an unreadable /status writes nothing', async () => {
  const { w, io } = world({ workerDown: true });
  await assert.rejects(runHandback(io, { ...base, command: 'cutover', apply: true }), /unreadable.*writes nothing/);
  assert.deepEqual(writes(w), []);
});

test('a restore GitHub refuses leaves main fenced, ready to rerun', async () => {
  const { w, io } = world({ bypass: [QUEUE], queueEnabled: 'true', failPutAt: 2 });
  await assert.rejects(runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true }), /422/);
  const rep = w.files.at(-1).value;
  assert.equal(rep.leftFenced, true);
  assert.equal(rep.restoreUnknown, undefined);
  assert.deepEqual(w.rs.bypass_actors, []);
});

test('status is read-only', async () => {
  const { w, io } = world({ batches: [{ id: 'b', ref: 'r', status: 'testing', prs: [7] }] });
  const r = await runHandback(io, { ...base, command: 'status', apply: true });
  assert.deepEqual(writes(w), []);
  assert.equal(r.inFlight.length, 1);
});

test('rollback whose ruleset is already handed back still turns the queue off and resumes Mergify', async () => {
  const { w, io } = world({ bypass: [MERGIFY], queueEnabled: 'true', mergifyPaused: true });
  const r = await runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true, mergify: true });
  assert.equal(r.plan.noop, true);
  assert.deepEqual(w.calls.filter((c) => c.method === 'PUT'), [], 'ruleset not rewritten');
  assert.equal(w.vars.QUEUE_ENABLED, 'false');
  assert.ok(r.steps.some((s) => s.step === 'tick reads QUEUE_ENABLED=false'));
  assert.equal(w.mergifyPaused, false);
});

test('an unreadable /status at the snapshot reports the pre-fence queue as unknown, not empty', async () => {
  const { io } = world({ bypass: [QUEUE], queueEnabled: 'true', statusFailOnce: true });
  const r = await runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true });
  assert.equal(r.inFlightBefore, null);
  assert.ok(r.notes.some((n) => /unknown/.test(n)));
  assert.deepEqual(r.inFlight, []);
});

test('the Worker repo check is case-insensitive', async () => {
  const { io } = world({ workerRepo: 'O/R' });
  const r = await runHandback(io, { ...base, command: 'cutover', apply: true });
  assert.ok(r.steps.some((s) => s.step === 'tick reads QUEUE_ENABLED=true'));
});

test('a Worker that serves another repo stops the run before any write', async () => {
  const { w, io } = world({ workerRepo: 'o/sandbox' });
  await assert.rejects(runHandback(io, { ...base, command: 'cutover', apply: true }), /serves o\/sandbox/);
  assert.deepEqual(writes(w), []);
  assert.equal(w.files[0].name, 'cutover-snapshot');
  assert.match(w.files.at(-1).value.error, /check --worker-url/);
});

test('a Worker that does not name its repo stops a rollback before the fence', async () => {
  const { w, io } = world({ bypass: [QUEUE], queueEnabled: 'true', workerRepo: null });
  await assert.rejects(runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true }), /does not name/);
  assert.deepEqual(writes(w), []);
});

test('a dead Worker still lets a rollback fence main', async () => {
  const { w, io } = world({ bypass: [QUEUE], queueEnabled: 'true', workerDown: true });
  await assert.rejects(runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true }), /no healthy Worker tick/);
  assert.deepEqual(w.rs.bypass_actors, [], 'fenced, not restored');
  assert.equal(w.files.at(-1).value.leftFenced, true);
});

test('the tick timeout must be whole seconds from 30 to 3600', async () => {
  for (const ok of [30_000, 180_000, 3_600_000]) await runHandback(world().io, { ...base, command: 'cutover', tickTimeoutMs: ok });
  for (const bad of [0, 29_000, 3_601_000, 1500, Number.NaN, -60_000]) {
    const { w, io } = world();
    await assert.rejects(runHandback(io, { ...base, command: 'cutover', apply: true, tickTimeoutMs: bad }), /tick timeout must be whole seconds/);
    assert.deepEqual(w.calls, [], 'refused before any call');
  }
});

test('findMainRuleset skips a ruleset that excludes main', () => {
  const excl = { ...ruleset([]), id: 5, conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: ['refs/heads/main'] } } };
  assert.throws(() => findMainRuleset([excl]), /found 0/);
  assert.equal(findMainRuleset([excl, ruleset([])]).id, 42);
  const globExcl = { ...ruleset([]), id: 7, conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: ['refs/heads/ma*'] } } };
  assert.throws(() => findMainRuleset([globExcl]), /found 0/);
  const globInc = { ...ruleset([]), id: 8, conditions: { ref_name: { include: ['refs/heads/**'], exclude: ['refs/heads/queue/**'] } } };
  assert.equal(findMainRuleset([globInc]).id, 8);
  const embedded = { ...ruleset([]), id: 9, conditions: { ref_name: { include: ['refs/heads**'], exclude: [] } } };
  assert.throws(() => findMainRuleset([embedded]), /found 0/, 'an embedded ** does not cross /');
  const all = { ...ruleset([]), id: 6, conditions: { ref_name: { include: ['~ALL'], exclude: [] } } };
  assert.equal(findMainRuleset([all]).id, 6);
});

test('an explicit ruleset id that does not protect main is refused before any write', async () => {
  const { w, io } = world();
  w.rs.conditions = { ref_name: { include: ['refs/heads/queue/**'], exclude: [] } };
  await assert.rejects(runHandback(io, { ...base, command: 'cutover', apply: true, rulesetId: 42 }), /found 0/);
  assert.deepEqual(writes(w), []);
});

test('a bypass mode change is a write, not a no-op', () => {
  const exemptQueue = { ...QUEUE, bypass_mode: 'exempt' };
  assert.deepEqual(planCutover([exemptQueue], QUEUE), { noop: false, previous: [], next: [QUEUE] });
  assert.throws(() => planCutover([exemptQueue], QUEUE, { deniedAppIds: [QUEUE.actor_id] }), /deny list/);
  const alwaysMergify = { ...MERGIFY, bypass_mode: 'always' };
  assert.deepEqual(planRollback([alwaysMergify], QUEUE, [MERGIFY]), { noop: false, fence: [], restore: [MERGIFY] });
});

test('#13367 rollback snapshots and lists PRs from either queue exactly once', async () => {
  const { w, io } = world({
    bypass: [QUEUE], queueEnabled: 'true',
    labelled: [['queue'], ['mergify-trial'], ['queue', 'mergify-trial'], ['unrelated']],
  });
  const report = await runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true });
  assert.deepEqual(w.files[0].value.queueLabelled.map(p => p.pr), [7, 8, 9]);
  assert.deepEqual(report.requeue.map(p => p.pr), [7, 8, 9]);
});

test('every page of queue-labelled PRs reaches the snapshot', async () => {
  const { w, io } = world({ labelled: 150 });
  await runHandback(io, { ...base, command: 'status' });
  assert.equal(w.files[0].value.queueLabelled.length, 150);
});

test('cutover refuses a Worker with a retained pause before any write', async () => {
  const { w, io } = world({ pause: { manual: { by: 'ops' }, safety: null } });
  await assert.rejects(runHandback(io, { ...base, command: 'cutover', apply: true }), /manual pause.*"command":"resume"\}/);
  assert.deepEqual(writes(w), []);
  const safety = world({ pause: { manual: null, safety: { reason: 'main moved' } } });
  await assert.rejects(runHandback(safety.io, { ...base, command: 'cutover', apply: true }), /"scope":"safety".*adopts the current main/);
});

test('a fence whose read-back differs is not reported as a fence', async () => {
  const { w, io } = world({ bypass: [QUEUE], queueEnabled: 'true', ignorePut: true });
  await assert.rejects(runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true }), /read-back differs/);
  const rep = w.files.at(-1).value;
  assert.equal(rep.fenceVerified, false);
  assert.equal(rep.leftFenced, undefined);
  assert.ok(w.logs.some((l) => /may STILL list the queue App/.test(l)));
});

test('a restore sent but not read back is reported as unknown, not as not restored', async () => {
  const { w, io } = world({ bypass: [QUEUE], queueEnabled: 'true', failGetAfterPuts: 2 });
  await assert.rejects(runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true }), /502/);
  const rep = w.files.at(-1).value;
  assert.equal(rep.restoreUnknown, true);
  assert.equal(rep.leftFenced, undefined);
  assert.deepEqual(w.rs.bypass_actors, [MERGIFY], 'the restore did apply');
});

test('a handed-back rollback with the switch already off still waits for a report-only tick', async () => {
  const { io } = world({ bypass: [MERGIFY], queueEnabled: 'false', staleWorkerOnce: true });
  const r = await runHandback(io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true });
  assert.ok(r.steps.some((s) => s.step === 'tick reads QUEUE_ENABLED=false'));
  assert.deepEqual(r.inFlight, []);
  // queueEnabled:false with no tick recorded is not a confirmed report-only tick either.
  const fresh = world({ bypass: [MERGIFY], queueEnabled: 'false' });
  const status = fresh.io.status;
  let first = true;
  fresh.io.status = async () => {
    const s = await status();
    if (first) {
      first = false;
      return { ...s, lastTick: null };
    }
    return s;
  };
  const r2 = await runHandback(fresh.io, { ...base, command: 'rollback', previous: [MERGIFY], apply: true });
  assert.ok(r2.steps.some((s) => s.step === 'tick reads QUEUE_ENABLED=false'));
});
