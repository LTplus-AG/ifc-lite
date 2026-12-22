/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tick journal: a Worker restarted at any point resumes without repeating
 * a side effect. "Redeploy" here is a fresh `runTick` over the same storage
 * after the previous one died on a storage write.
 */

import { describe, expect, it } from 'vitest';

import type { DoMemory, World } from '../../src/core/world.js';
import { readWorld, type ReadWorldOptions, type ReadWorldResult } from '../../src/github/read-world.js';
import type { Journal, LedgerEntry, StatusSnapshot } from '../../src/runtime/state.js';
import { runTick, type TickDeps, type TickReport } from '../../src/runtime/tick.js';
import { API, REPO, harness, sha, type FakeGitHub } from '../github/fake-github.js';
import { failFastPolicy } from '../fixtures/fail-fast-jobs.js';
import { MAIN, POLICY_TEXT, REQUIRED, T0, admitted, batch, greenRun, job, memory, pr, run, world } from '../helpers.js';
import { MemoryStorage } from './doubles.js';
import { MAIN_SHA, rawPr, scriptRepo } from './github-fixture.js';

const P = pr(42);
const MERGED = 'merged'.padEnd(40, '0');

/** A `readWorld` stub: the scenario's World with the memory the tick passed in. */
function stubRead(make: (opts: ReadWorldOptions) => Partial<World>) {
  return async (opts: ReadWorldOptions): Promise<ReadWorldResult> => ({
    world: world({ ...make(opts), memory: opts.memory, now: opts.now }),
    meta: new Map([[42, { title: 'feat: forty-two', body: '', author: 'dev' }]]),
    grokCommits: [],
    requests: 0,
  });
}

/** Batch b-0001 holding #42 is green on main: the planner emits mergeEntry. */
function greenBatchMemory(): DoMemory {
  return memory((m) => {
    admitted(m, P);
    m.batches.push(batch('b-0001', P));
  });
}

function snapshotOk(): StatusSnapshot {
  return { at: T0 - 60_000, ok: true, error: null, requests: 0, switches: null, baseSha: null, pause: { manual: null, safety: null }, batches: [], checks: {}, actions: 0, shadowed: 0, holdLabel: 'queue:hold' };
}

function seed(storage: MemoryStorage, m: DoMemory) {
  storage.data.set('memory', m);
  storage.data.set('cursor', { since: T0 - 1, seen: [] });
}

function scriptMerge(gh: FakeGitHub, opts: { merged?: boolean; mergeStatus?: number; tree?: string } = {}) {
  gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: opts.merged ? MERGED : MAIN } } });
  gh.on('GET', `${API}/pulls/42`, {
    status: 200,
    body: { number: 42, state: opts.merged ? 'closed' : 'open', merged: !!opts.merged, merge_commit_sha: opts.merged ? MERGED : null, title: 't', body: '', user: { login: 'dev' }, head: { sha: P.headSha, ref: P.headRef }, base: { ref: 'main' } },
  });
  gh.on('GET', `${API}/pulls/42/commits`, { status: 200, body: [] });
  gh.on('PUT', `${API}/pulls/42/merge`, opts.mergeStatus ? { status: opts.mergeStatus, body: { message: 'not mergeable' } } : { status: 200, body: { sha: MERGED, merged: true } });
  gh.on('GET', `${API}/git/commits/${MERGED}`, { status: 200, body: { sha: MERGED, tree: { sha: opts.tree ?? 'tree-b-0001' }, parents: [{ sha: MAIN }] } });
  gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
  gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
  gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });
}

function deps(storage: MemoryStorage, h: ReturnType<typeof harness>, read: TickDeps['readWorld'], reports: TickReport[] = []): TickDeps {
  let n = 0;
  return {
    storage,
    client: h.client,
    repo: REPO,
    now: () => T0,
    grokManagerEnabled: true,
    budget: 100,
    readWorld: read,
    newId: () => `t-${++n}`,
    telemetry: { write: async (r) => void reports.push(r) },
  };
}

const merges = (gh: FakeGitHub) => gh.calls('PUT', `${API}/pulls/42/merge`).length;

describe('runTick', () => {
  it('fails fast on an early real failure: ejects, deletes the ref and cancels its runs; a refused cancel does not fail the tick', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const h = harness();
    scriptMerge(h.gh);
    const tip = batch('b-0001', P).refSha ?? '';
    h.gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 77, head_sha: tip, head_branch: 'queue/main/b-0001', status: 'in_progress' }] } });
    h.gh.on('POST', `${API}/actions/runs/77/cancel`, { status: 403, body: { message: 'Resource not accessible by integration' } });
    const early = job('Perf ratchet ceilings', 'failure', { failedStep: 'Check ceilings', logExcerpt: 'ceiling exceeded' });
    const runs = [run(tip, [job(REQUIRED[0], null), job(REQUIRED[1], 'success'), job(REQUIRED[2], null), early], { runId: 77, status: 'in_progress' })];
    // Fail fast on (whatever the committed policy says) and the kill switch on: classify_unknown's default (pr) applies at once.
    const { report } = await runTick({ ...deps(storage, h, stubRead(() => ({ policy: failFastPolicy(), prs: [P], runs }))), grokManagerEnabled: false });
    expect(report.ok).toBe(true);
    const kinds = report.actions.map((a) => `${a.kind}:${a.status}`);
    expect(kinds).toEqual(expect.arrayContaining(['eject:done', 'deleteRef:done', 'cancelRuns:failed']));
    expect(h.gh.calls('POST', `${API}/actions/runs/77/cancel`)).toHaveLength(1);
    const ledger = storage.data.get('ledger') as Record<string, LedgerEntry>;
    expect(ledger[`b-0001|-|${tip}|cancelRuns`]).toMatchObject({ status: 'failed' });
    expect((storage.data.get('memory') as DoMemory).batches).toEqual([]);
  });

  it('merges a green batch and records it', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const h = harness();
    scriptMerge(h.gh);
    const read = stubRead(() => ({ prs: [P], runs: [greenRun(batch('b-0001', P).refSha ?? '')] }));
    const { report } = await runTick(deps(storage, h, read));
    expect(report.ok).toBe(true);
    expect(merges(h.gh)).toBe(1);
    const m = storage.data.get('memory') as DoMemory;
    expect(m.baseSha).toBe(MERGED);
    expect(m.batches).toEqual([]);
    expect(storage.data.get('journal')).toBeNull();
    expect((storage.data.get('ledger') as Record<string, LedgerEntry>)[`b-0001|42|${P.headSha}|mergeEntry`]).toMatchObject({ status: 'done' });
    expect(report.facts).toContainEqual(expect.objectContaining({ kind: 'merge', outcome: 'merged', mergeSha: MERGED }));
  });

  it('survives a redeploy right after the merge landed: recovered, not resent, no base-moved pause', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const first = harness();
    scriptMerge(first.gh);
    const read = stubRead(() => ({ prs: [P], runs: [greenRun(batch('b-0001', P).refSha ?? '')] }));
    // Puts: 1 journal written, 2 mergeEntry started, 3 mergeEntry done <- dies here.
    storage.crashOnPut(3);
    const dead = await runTick(deps(storage, first, read));
    expect(dead.report.ok).toBe(false);
    expect(merges(first.gh)).toBe(1);
    const journal = storage.data.get('journal') as Journal;
    expect(journal.items.find((i) => i.prepared.action.kind === 'mergeEntry')?.state).toBe('started');

    // New instance: GitHub now shows the PR merged and main at the merge commit.
    const second = harness();
    scriptMerge(second.gh, { merged: true });
    const afterMerge = stubRead(() => ({ base: { ref: 'main', sha: MERGED, tree: 'tree-b-0001' }, prs: [] }));
    const { report } = await runTick(deps(storage, second, afterMerge));
    expect(report.recovered).toBe(true);
    expect(report.ok).toBe(true);
    expect(merges(second.gh)).toBe(0);
    const m = storage.data.get('memory') as DoMemory;
    expect(m.baseSha).toBe(MERGED);
    expect(m.pause).toEqual({ manual: null, safety: null });
    expect(m.batches).toEqual([]);
  });

  it('resends a merge that was in flight but never landed, once, through the checked path', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const first = harness();
    scriptMerge(first.gh, { mergeStatus: 502 }); // ambiguous answer, then the Worker dies
    const read = stubRead(() => ({ prs: [P], runs: [greenRun(batch('b-0001', P).refSha ?? '')] }));
    storage.crashOnPut(3);
    await runTick(deps(storage, first, read));

    const second = harness();
    scriptMerge(second.gh); // PR still open at the tested head, main unmoved
    const { report } = await runTick(deps(storage, second, stubRead(() => ({ base: { ref: 'main', sha: MERGED, tree: 'x' }, prs: [] }))));
    expect(report.recovered).toBe(true);
    expect(merges(second.gh)).toBe(1);
    expect((storage.data.get('memory') as DoMemory).baseSha).toBe(MERGED);
  });

  it('resumes a journal after the last finished action without repeating earlier ones', async () => {
    const storage = new MemoryStorage();
    // Two stray queue refs: the planner deletes both.
    seed(storage, memory());
    const first = harness();
    first.gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });
    const read = stubRead(() => ({ queueRefs: [{ name: 'queue/main/b-0007', sha: 'a' }, { name: 'queue/main/b-0008', sha: 'b' }] }));
    // Puts: 1 journal, 2 started(b-0007), 3 done(b-0007), 4 started(b-0008) <- dies.
    storage.crashOnPut(4);
    await runTick(deps(storage, first, read));
    expect(first.gh.calls('DELETE', /b-0007$/)).toHaveLength(1);
    expect(first.gh.calls('DELETE', /b-0008$/)).toHaveLength(0);

    const second = harness();
    second.gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });
    await runTick(deps(storage, second, stubRead(() => ({}))));
    expect(second.gh.calls('DELETE', /b-0007$/)).toHaveLength(0);
    expect(second.gh.calls('DELETE', /b-0008$/)).toHaveLength(1);
  });

  it('a refused merge is handed to the planner, which waits out its backoff instead of replaying the key', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const h = harness();
    scriptMerge(h.gh, { mergeStatus: 405 });
    const read = stubRead(() => ({ prs: [P], runs: [greenRun(batch('b-0001', P).refSha ?? '')] }));
    const reports: TickReport[] = [];
    await runTick(deps(storage, h, read, reports));
    expect(reports[0].actions.find((a) => a.kind === 'mergeEntry')).toMatchObject({ status: 'failed' });
    // Not left finished in the ledger (it would block every later tick until the batch timeout) ...
    expect((storage.data.get('ledger') as Record<string, LedgerEntry>)[`b-0001|42|${P.headSha}|mergeEntry`]).toBeUndefined();
    // ... but recorded on the entry, so the planner spaces the retry.
    expect((storage.data.get('memory') as DoMemory).batches[0].entries[0].mergeRefused).toMatchObject({ count: 1, at: T0 });
    await runTick(deps(storage, h, read, reports));
    expect(merges(h.gh)).toBe(1);
    expect(reports[1].actions.filter((a) => a.kind === 'mergeEntry')).toEqual([]);
    // One refusal pages nobody; the planner alerts when it gives up (test/runtime/batch-merge.test.ts).
    expect(reports.flatMap((r) => r.actions).filter((a) => a.kind === 'alert')).toEqual([]);
  });

  it('a rate-limited merge is asked again on the next tick, not left finished in the ledger', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const h = harness();
    h.gh.on('PUT', `${API}/pulls/42/merge`, { status: 429, body: { message: 'rate limited' }, headers: { 'retry-after': '30' } }, { status: 200, body: { sha: MERGED, merged: true } });
    scriptMerge(h.gh);
    const read = stubRead(() => ({ prs: [P], runs: [greenRun(batch('b-0001', P).refSha ?? '')] }));
    const reports: TickReport[] = [];
    await runTick(deps(storage, h, read, reports));
    expect(reports[0].actions.find((a) => a.kind === 'mergeEntry')).toMatchObject({ status: 'failed' });
    // Asked again next tick, so no "GitHub refused to merge" alert for each rate-limited attempt.
    expect(reports[0].actions.filter((a) => a.kind === 'alert')).toEqual([]);
    await runTick(deps(storage, h, read, reports));
    expect(merges(h.gh)).toBe(2);
    expect(reports[1].actions.find((a) => a.kind === 'mergeEntry')).toMatchObject({ status: 'done' });
  });

  it('pauses, pages and merges nothing more on a tree mismatch', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const h = harness();
    scriptMerge(h.gh, { tree: 'tree-poisoned' });
    const read = stubRead(() => ({ prs: [P], runs: [greenRun(batch('b-0001', P).refSha ?? '')] }));
    const reports: TickReport[] = [];
    await runTick(deps(storage, h, read, reports));
    const m = storage.data.get('memory') as DoMemory;
    expect(m.pause.safety?.cause).toBe('tree-mismatch');
    expect(reports[0].actions).toContainEqual(expect.objectContaining({ kind: 'alert', status: 'done' }));
    await runTick(deps(storage, h, read, reports));
    expect(merges(h.gh)).toBe(1);
  });

  it('a restart after a halting merge outcome runs no later merge from the same journal', async () => {
    const storage = new MemoryStorage();
    const p2 = pr(43);
    // The first merge of this journal hit a tree mismatch: failed, safety pause written; then the Worker died.
    const halted = memory((m) => {
      m.pause.safety = { kind: 'safety', cause: 'tree-mismatch', reason: 'tree mismatch after merging #42', since: T0 };
    });
    const mergeItem = (batchId: string, p: typeof P, state: Journal['items'][number]['state']): Journal['items'][number] => ({
      prepared: { key: `${batchId}|${p.number}|${p.headSha}|mergeEntry`, action: { kind: 'mergeEntry', batchId, pr: p.number, headSha: p.headSha, expectTree: `tree-${batchId}` }, expectedBaseSha: MAIN, ref: `queue/main/${batchId}` },
      state,
    });
    seed(storage, halted);
    storage.data.set('journal', { tickId: 't-0', startedAt: T0, controlIssue: 0, memory: halted, items: [mergeItem('b-0001', P, 'failed'), mergeItem('b-0002', p2, 'pending')] } satisfies Journal);
    const h = harness();
    scriptMerge(h.gh);
    const { report } = await runTick(deps(storage, h, stubRead(() => ({ prs: [] }))));
    expect(report.recovered).toBe(true);
    expect(h.gh.calls('PUT', `${API}/pulls/43/merge`)).toHaveLength(0);
    expect(report.actions.find((a) => a.pr === 43)).toMatchObject({ kind: 'mergeEntry', status: 'skipped' });
  });

  it('report-only mode writes nothing but Queue checks', async () => {
    const storage = new MemoryStorage();
    seed(storage, memory());
    const h = harness();
    h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const read = stubRead(() => ({ prs: [P], switches: { queueEnabled: false, grokKill: 'off' } }));
    const reports: TickReport[] = [];
    // Admission defaults at once with the kill switch on, so the shadow build happens on tick one.
    const d = { ...deps(storage, h, read, reports), grokManagerEnabled: false };
    await runTick(d);
    const kinds = reports[0].actions.map((a) => `${a.kind}:${a.status}`);
    expect(kinds).toContain('shadow:skipped');
    const writes = h.gh.apiRequests.filter((r) => r.method !== 'GET');
    expect(writes.every((r) => r.path === `${API}/check-runs`)).toBe(true);
    expect(writes.length).toBeGreaterThan(0);
  });

  it('forces the kill switch on when the Worker flag is off', async () => {
    const storage = new MemoryStorage();
    seed(storage, memory());
    const h = harness();
    h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const reports: TickReport[] = [];
    await runTick({ ...deps(storage, h, stubRead(() => ({ prs: [P] })), reports), grokManagerEnabled: false });
    expect(reports[0].grokKill).toBe('on');
    expect(reports[0].actions.some((a) => a.kind === 'emitEvent' || a.kind === 'requestDecision')).toBe(false);
  });

  it('records a failed read in the status snapshot and keeps memory', async () => {
    const storage = new MemoryStorage();
    seed(storage, greenBatchMemory());
    const h = harness();
    const { report, pendingWork } = await runTick(deps(storage, h, async () => Promise.reject(new Error('policy missing'))));
    expect(report.ok).toBe(false);
    expect(pendingWork).toBe(false);
    expect(storage.data.get('status')).toMatchObject({ ok: false, error: 'policy missing' });
    expect((storage.data.get('memory') as DoMemory).batches).toHaveLength(1);
  });

  it('fails the tick cleanly when QUEUE_ENABLED returns 500 without flapping into report-only checks or shadows', async () => {
    const storage = new MemoryStorage();
    const pr42 = rawPr(42);
    const pr43 = rawPr(43);
    const tip = sha('tip-b1');
    const priorMemory = memory((m) => {
      m.baseSha = MAIN_SHA;
      m.entries['42'] = { readySince: T0 - 60_000, headSha: pr42.headRefOid, admitted: true, admitDecisionId: null, ejectedHead: null };
      m.batches.push({
        id: 'b-0001',
        ref: 'queue/main/b-0001',
        baseSha: MAIN_SHA,
        status: 'testing',
        entries: [{ pr: 42, headSha: pr42.headRefOid, tree: sha('tree-b1'), merged: false }],
        refSha: tip,
        createdAt: T0 - 60_000,
        testingSince: T0 - 60_000,
        singleton: false,
        conflict: null,
      });
      m.lastCheck['42'] = { headSha: pr42.headRefOid, status: 'testing', title: 'Testing in queue/main/b-0001' };
    });
    seed(storage, priorMemory);
    const priorStatus: StatusSnapshot = {
      at: T0 - 5_000,
      ok: true,
      error: null,
      requests: 9,
      switches: { queueEnabled: true, grokKill: 'off' },
      baseSha: MAIN_SHA,
      pause: { manual: null, safety: null },
      batches: [{ id: 'b-0001', ref: 'queue/main/b-0001', status: 'testing', prs: [42], testingSince: T0 - 60_000 }],
      checks: { '42': { status: 'testing', title: 'Testing in queue/main/b-0001' } },
      actions: 0,
      shadowed: 0,
      holdLabel: 'queue:hold',
    };
    storage.data.set('status', priorStatus);

    const h = harness();
    scriptRepo(h.gh, {
      main: MAIN_SHA,
      prs: [pr42, pr43],
      queueRefs: [{ name: 'queue/main/b-0001', sha: tip }],
      queueEnabled: { status: 500, body: { message: 'Internal Server Error' } },
    });
    h.gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [] } });
    h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });

    const { report, pendingWork } = await runTick(deps(storage, h, readWorld));

    expect(report.ok).toBe(false);
    expect(report.error).toContain('QUEUE_ENABLED');
    expect(report.queueEnabled).toBeNull();
    expect(report.actions).toEqual([]);
    expect(pendingWork).toBe(false);
    expect(h.gh.calls('POST', `${API}/check-runs`)).toHaveLength(0);
    const status = storage.data.get('status') as StatusSnapshot;
    expect(status).toMatchObject({
      ok: false,
      switches: null,
      baseSha: MAIN_SHA,
      batches: priorStatus.batches,
      checks: priorStatus.checks,
      actions: 0,
      shadowed: 0,
      holdLabel: 'queue:hold',
    });
    expect(JSON.stringify(status)).not.toContain('report-only');
    expect(JSON.stringify(status)).not.toContain('merges suspended (queue disabled)');
    expect((storage.data.get('memory') as DoMemory).lastCheck['42']).toEqual(priorMemory.lastCheck['42']);
  });

  it('advances the command cursor so a comment is handed over once', async () => {
    const storage = new MemoryStorage();
    seed(storage, memory());
    const h = harness();
    const command = { commentId: 99, target: 42 as const, author: 'm', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: T0 };
    await runTick(deps(storage, h, stubRead(() => ({ commands: [command] }))));
    expect(storage.data.get('cursor')).toEqual({ since: T0 - 1, seen: [99] });
  });
  it('keeps a command on a PR read in part as pending, with only its command line, so no re-read is needed (#13724)', async () => {
    const storage = new MemoryStorage();
    seed(storage, memory());
    const body = `Context first.\n\n/queue release\n<!-- grok-bot-run: r-7 -->\n${'x'.repeat(5000)}`;
    const release = { commentId: 99, target: 42 as const, author: 'm', authorCanWrite: true, body, grokRun: null, createdAt: T0 };
    const hold = { ...release, commentId: 98, target: 'control' as const, body: '/queue pause' };
    const read = stubRead(() => ({ prs: [pr(42, { readIncomplete: true })], commands: [hold, release] }));
    const { report } = await runTick(deps(storage, harness(), async (o) => ({ ...(await read(o)), readAt: T0 - 300_000 })));
    expect(storage.data.get('cursor')).toEqual({ since: T0 - 1, seen: [98], readAt: T0 - 300_000, pending: [{ ...release, body: '/queue release', grokRun: 'r-7' }] });
    expect(report.commands.map((c) => c.commentId)).toEqual([98]); // the pending one is reported once, when it applies
    const long = { ...release, body: `/queue hold ${'y'.repeat(600)}` }; // a hold takes a reason
    await runTick(deps(storage, harness(), stubRead(() => ({ prs: [pr(42, { readIncomplete: true })], commands: [long] }))));
    expect((storage.data.get('cursor') as { pending: { body: string }[] }).pending[0].body).toHaveLength(500);
  });

  it('keeps a pending command whose comment could not be read as pending, unapplied and unreported (#13768 review)', async () => {
    const storage = new MemoryStorage();
    seed(storage, memory());
    const hold = { commentId: 97, target: 42 as const, author: 'm', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: T0 };
    const read = stubRead(() => ({ prs: [pr(42)] }));
    const { report } = await runTick(deps(storage, harness(), async (o) => ({ ...(await read(o)), held: [hold] })));
    expect(storage.data.get('cursor')).toMatchObject({ seen: [], pending: [hold] });
    expect(report.commands).toEqual([]);
  });

  it('stores the held floors of PRs whose comments REST did not reach, and drops them once read', async () => {
    const storage = new MemoryStorage();
    seed(storage, memory());
    const read = stubRead(() => ({ prs: [pr(42)] }));
    await runTick(deps(storage, harness(), async (o) => ({ ...(await read(o)), floors: { '42': T0 - 600_000 } })));
    expect(storage.data.get('cursor')).toMatchObject({ floors: { '42': T0 - 600_000 } });
    await runTick(deps(storage, harness(), async (o) => ({ ...(await read(o)), floors: {} })));
    expect((storage.data.get('cursor') as { floors?: unknown }).floors).toBeUndefined();
  });

  it('a failed read fails the tick with its message, moving no cursor and applying nothing', async () => {
    const storage = new MemoryStorage();
    seed(storage, memory());
    const message = '#42 has 1000 or more comments since 2026-12-01T11:00:00.000Z; the tick stops rather than skip one (#13724)';
    const { report } = await runTick(deps(storage, harness(), async () => { throw new Error(message); }));
    expect(report).toMatchObject({ ok: false, error: message, actions: [] });
    expect(storage.data.get('cursor')).toEqual({ since: T0 - 1, seen: [] });
    expect(storage.data.get('status')).toMatchObject({ ok: false, error: message });
  });

  // #13724: a long stop pages once, naming when it began and the decisions whose deadline passed meanwhile.
  describe('a stretch of failing ticks', () => {
    const COMMENTS = `${API}/issues/77/comments`;
    async function failingTicks(minutes: number[], opts: { post?: { status: number; body?: unknown }[]; decision?: boolean } = {}) {
      const storage = new MemoryStorage();
      seed(storage, memory((m) => {
        if (opts.decision) m.decisions.push({ id: 'd-0001', hook: 'admit', subject: 42, headSha: P.headSha, requestedAt: T0, deadline: T0 + 60_000, default: 'admit', answer: null });
      }));
      storage.data.set('status', { ...snapshotOk(), controlIssue: 77 });
      const h = harness();
      const posts = [...(opts.post ?? [])];
      h.gh.on('POST', COMMENTS, () => posts.shift() ?? { status: 201, body: {} });
      for (const m of minutes) {
        const d = { ...deps(storage, h, async () => { throw new Error('GitHub is down'); }), now: () => T0 + m * 60_000 };
        await runTick(d);
      }
      const bodies = h.gh.calls('POST', COMMENTS).map((r) => (r.body as { body: string }).body);
      return { storage, h, bodies, status: storage.data.get('status') as StatusSnapshot };
    }

    it('pages the control issue once, after 30 minutes, and records when the stretch began', async () => {
      const early = await failingTicks([0, 29]);
      expect(early.bodies).toEqual([]);
      expect(early.status).toMatchObject({ ok: false, failingSince: T0, stopPaged: false });
      const { bodies, status } = await failingTicks([0, 15, 30, 31, 60]);
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain(`**page**: Every tick since ${new Date(T0).toISOString()} failed, the last with: GitHub is down.`);
      expect(bodies[0]).not.toContain('decision');
      expect(status).toMatchObject({ failingSince: T0, stopPaged: true });
    });

    it('counts the decisions whose deadline passed while ticks failed', async () => {
      const { bodies } = await failingTicks([0, 30], { decision: true });
      expect(bodies[0]).toContain('1 decision(s) passed the deadline meanwhile: an answer written before it still counts');
    });

    it('tries a refused page again on the next failing tick', async () => {
      const { bodies, status } = await failingTicks([0, 30, 31], { post: [{ status: 500, body: { message: 'down' } }] });
      expect(bodies.length).toBeGreaterThanOrEqual(2);
      expect(status.stopPaged).toBe(true);
    });

    it('pages even when the failing ticks spent their whole request budget', async () => {
      const storage = new MemoryStorage();
      seed(storage, memory());
      storage.data.set('status', { ...snapshotOk(), controlIssue: 77 });
      const h = harness();
      h.gh.on('POST', COMMENTS, { status: 201, body: {} });
      for (const m of [0, 30]) await runTick({ ...deps(storage, h, async () => { throw new Error('budget spent'); }), budget: 0, now: () => T0 + m * 60_000 });
      expect(h.gh.calls('POST', COMMENTS)).toHaveLength(1);
    });

    it('pages a stretch that began before any read finished, taking the control issue from the policy read', async () => {
      const storage = new MemoryStorage();
      seed(storage, memory());
      const h = harness();
      scriptRepo(h.gh, { policy: { status: 200, body: POLICY_TEXT.replace('control_issue: 0', 'control_issue: 77') }, queueEnabled: { status: 500, body: { message: 'down' } } });
      h.gh.on('POST', COMMENTS, { status: 201, body: {} });
      for (const m of [0, 30]) await runTick({ ...deps(storage, h, readWorld), now: () => T0 + m * 60_000 });
      expect(h.gh.calls('POST', COMMENTS)).toHaveLength(1);
    });

    it('starts a new stretch after an ok tick', async () => {
      const { storage, h } = await failingTicks([0, 30]);
      await runTick({ ...deps(storage, h, stubRead(() => ({ policy: { ...world().policy, controlIssue: 78 } }))), now: () => T0 + 40 * 60_000 });
      expect(storage.data.get('status')).toMatchObject({ ok: true, failingSince: null, stopPaged: false, controlIssue: 78 }); // the next stop pages #78
      await runTick({ ...deps(storage, h, async () => { throw new Error('again'); }), now: () => T0 + 50 * 60_000 });
      expect(storage.data.get('status')).toMatchObject({ ok: false, failingSince: T0 + 50 * 60_000, stopPaged: false });
    });
  });

  describe('/queue release replies only after the hold label is gone (#13224)', () => {
    const HELD = pr(42, { labels: ['queue', 'queue:hold'] });
    const release = { commentId: 99, target: 42 as const, author: 'm', authorCanWrite: true, body: '/queue release', grokRun: null, createdAt: T0 };
    const HOLD_URL = `${API}/issues/42/labels/queue%3Ahold`;

    async function releaseTick(deleteResponse: { status: number; body?: unknown }) {
      const storage = new MemoryStorage();
      seed(storage, memory());
      const h = harness();
      h.gh.on('DELETE', HOLD_URL, deleteResponse);
      h.gh.on('POST', `${API}/issues/42/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const { report } = await runTick(deps(storage, h, stubRead(() => ({ prs: [HELD], commands: [release] }))));
      const replies = h.gh.calls('POST', `${API}/issues/42/comments`).map((r) => (r.body as { body: string }).body);
      return { report, replies, deletes: h.gh.calls('DELETE', HOLD_URL).length };
    }

    it('reports the failure, not a release, when removing the label fails', async () => {
      const { report, replies, deletes } = await releaseTick({ status: 502, body: { message: 'Server Error' } });
      expect(deletes).toBe(1);
      expect(report.actions.find((a) => a.kind === 'label')).toMatchObject({ status: 'failed' });
      expect(replies).toHaveLength(1);
      expect(replies[0]).not.toContain('released from hold');
      expect(replies[0]).toContain('`/queue release` outcome could not be verified');
      expect(replies[0]).toContain('502');

      const rejected = await releaseTick({ status: 422, body: { message: 'Validation Failed' } });
      expect(rejected.replies[0]).toContain('`/queue release` did not take effect');
      expect(rejected.replies[0]).toContain('422');
    });

    it('a command whose action a pause kept from starting does not claim it started', async () => {
      const storage = new MemoryStorage();
      seed(storage, memory());
      const h = harness();
      h.gh.on('POST', `${API}/issues/7/comments`, { status: 201, body: {} });
      const train = { commentId: 98, target: 'control' as const, author: 'm', authorCanWrite: true, body: '/queue train weekly', grokRun: null, createdAt: T0 };
      const read = stubRead(() => ({ policy: { ...world().policy, controlIssue: 7 }, commands: [train] }));
      const { report } = await runTick({ ...deps(storage, h, read), pauseRequested: () => true });
      expect(report.actions.find((a) => a.kind === 'startTrain')).toMatchObject({ status: 'skipped' });
      const replies = h.gh.calls('POST', `${API}/issues/7/comments`).map((r) => (r.body as { body: string }).body);
      expect(replies).toHaveLength(1);
      expect(replies[0]).not.toContain('Starting the weekly release train');
      expect(replies[0]).toContain('`/queue train weekly` did not take effect: queue paused after this tick was planned: not started');
    });

    it('says released once the label is removed, and treats an already-removed label as removed', async () => {
      for (const status of [204, 404]) {
        const { report, replies } = await releaseTick({ status });
        expect(report.actions.find((a) => a.kind === 'label')).toMatchObject({ status: 'done' });
        expect(replies).toHaveLength(1);
        expect(replies[0]).toContain('#42 is released from hold.');
      }
    });
  });

  it('a pause accepted mid-tick stops new batches but lets a green batch merge (manual pause semantics)', async () => {
    const storage = new MemoryStorage();
    const h = harness();
    scriptMerge(h.gh);
    const p2 = pr(43);
    seed(storage, admitted(greenBatchMemory(), p2));
    const reports: TickReport[] = [];
    const d = { ...deps(storage, h, stubRead(() => ({ prs: [P, p2], runs: [greenRun(batch('b-0001', P).refSha ?? '')] })), reports), pauseRequested: () => true };
    await runTick(d);
    expect(merges(h.gh)).toBe(1);
    const build = reports[0].actions.find((a) => a.kind === 'buildBatch');
    expect(build).toMatchObject({ status: 'skipped', detail: 'queue paused after this tick was planned: not started' });
    expect(h.gh.calls('POST', /\/git\/refs$/)).toHaveLength(0);
    const m = storage.data.get('memory') as DoMemory;
    expect(m.batches.some((b) => b.entries.some((e) => e.pr === 43))).toBe(false);
    expect(m.entries['43']).toMatchObject({ admitted: true });
  });

  it('anchors a stacked batch onto real main when the bottom batch survived via baseEquivalent', async () => {
    const storage = new MemoryStorage();
    const p2 = pr(43);
    const prevTip = sha('tip-b-0001');
    const bottomTip = sha('tip-b-0002');
    const anchorSha = sha('anchor-commit');
    const squashSha = sha('squash-43');
    const initial = memory((x) => {
      x.baseSha = MAIN;
      x.baseEquivalent = prevTip;
      x.counters.batchSeq = 2;
      x.batches.push(batch('b-0002', P, { baseSha: prevTip, refSha: bottomTip }));
      admitted(x, p2);
    });
    seed(storage, initial);

    const h = harness();
    let commitN = 0;
    h.gh.on('GET', `${API}/git/commits/${bottomTip}`, { status: 200, body: { sha: bottomTip, tree: { sha: sha('tree-b2') } } });
    h.gh.on('POST', `${API}/git/refs`, { status: 201, body: {} });
    h.gh.on('POST', `${API}/merges`, { status: 201, body: { sha: sha('merge43'), commit: { tree: { sha: sha('tree-b2-43') } } } });
    h.gh.on('POST', `${API}/git/commits`, (req) => {
      const { tree } = req.body as { tree: string };
      commitN += 1;
      return { status: 201, body: { sha: commitN === 1 ? anchorSha : squashSha, tree: { sha: tree } } };
    });
    h.gh.on('PATCH', /\/git\/refs\/heads\//, { status: 200, body: {} });
    h.gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });
    h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });

    const { report } = await runTick(deps(storage, h, stubRead(() => ({ prs: [P, p2] }))));

    expect(report.ok).toBe(true);
    const commits = h.gh.calls('POST', `${API}/git/commits`).map((c) => c.body as { tree: string; parents: string[] });
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ tree: sha('tree-b2'), parents: [MAIN] });
    expect(commits[1]).toMatchObject({ tree: sha('tree-b2-43'), parents: [anchorSha] });
    const after = storage.data.get('memory') as DoMemory;
    expect(after.batches.find((b) => b.id === 'b-0003')).toMatchObject({ baseSha: bottomTip, refSha: squashSha, status: 'testing' });
  });
});
