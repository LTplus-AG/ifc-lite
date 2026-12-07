/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import type { Action } from '../../src/core/world.js';
import { BOT_COMMENT_MARKER, executeAction, prepareActions, type ExecuteContext } from '../../src/github/apply.js';
import { recoverAction } from '../../src/github/apply-recover.js';
import type { PreparedAction } from '../../src/github/apply-types.js';
import { API, REPO, harness, sha, type FakeGitHub } from '../github/fake-github.js';
import { MAIN, admitted, batch, memory, pr, world } from '../helpers.js';

const MERGED = sha('merged');

function ctx(h: ReturnType<typeof harness>, controlIssue = 0): ExecuteContext {
  return { client: h.client, repo: REPO, controlIssue };
}

function writes(gh: FakeGitHub) {
  return gh.apiRequests.filter((r) => r.method !== 'GET');
}

describe('prepareActions', () => {
  it('keys mutating actions by (batchId, pr, headSha, kind) and resolves their inputs', () => {
    const p = pr(42);
    const m = memory((x) => {
      admitted(x, p);
      x.batches.push(batch('b-0001', p));
    });
    const w = world({ prs: [p], memory: m });
    const actions: Action[] = [
      { kind: 'mergeEntry', batchId: 'b-0001', pr: 42, headSha: p.headSha, expectTree: 'tree-b-0001' },
      { kind: 'buildBatch', batchId: 'b-0002', ref: 'queue/main/b-0002', base: MAIN, prs: [42] },
      { kind: 'eject', pr: 42, reason: 'ci-failure', evidence: 'Node tests' },
      { kind: 'deleteRef', name: 'queue/main/b-0000' },
      { kind: 'queueCheck', pr: 42, headSha: p.headSha, status: 'testing', title: 't', summary: 's' },
    ];
    const prepared = prepareActions(actions, w, new Map([[42, { title: 'feat: x', body: 'b', author: 'dev' }]]), m);
    expect(prepared.map((x) => x.key)).toEqual([
      `b-0001|42|${p.headSha}|mergeEntry`,
      `b-0002|42|${p.headSha}|buildBatch`,
      `b-0001|42|${p.headSha}|eject:ci-failure`,
      '-|-|queue/main/b-0000|deleteRef',
      null,
    ]);
    expect(prepared[0]).toMatchObject({ expectedBaseSha: MAIN, ref: 'queue/main/b-0001' });
    expect(prepared[1]).toMatchObject({ entries: [{ pr: 42, headSha: p.headSha, title: 'feat: x', body: 'b' }] });
    expect('anchorBaseSha' in prepared[1]).toBe(false);
  });

  it('sets anchorBaseSha to real main only when stacking onto a chain whose bottom batch sits on an older base', () => {
    const p1 = pr(1);
    const p2 = pr(2);
    const p3 = pr(3);
    const tip1 = sha('tip-b-0001');
    const tip2 = sha('tip-b-0002');
    const buildOnTip2: Action = { kind: 'buildBatch', batchId: 'b-0003', ref: 'queue/main/b-0003', base: tip2, prs: [3] };

    // Bottom batch sits on an older base (survived via baseEquivalent): stacked build must anchor on MAIN.
    const divergedMem = memory((x) => {
      x.baseSha = MAIN;
      x.batches.push(batch('b-0002', p2, { baseSha: tip1, refSha: tip2 }));
      x.batches.push(batch('b-0003', p3, { baseSha: tip2, refSha: null, status: 'building' }));
    });
    const [anchored] = prepareActions([buildOnTip2], world({ prs: [p2, p3], memory: divergedMem }), new Map(), divergedMem);
    expect(anchored).toMatchObject({ anchorBaseSha: MAIN });

    // Bottom batch still sits directly on MAIN: stacked build shares history with MAIN, no anchor needed.
    const rootedMem = memory((x) => {
      x.baseSha = MAIN;
      x.batches.push(batch('b-0001', p1, { baseSha: MAIN, refSha: tip1 }));
      x.batches.push(batch('b-0002', p2, { baseSha: tip1, refSha: tip2 }));
      x.batches.push(batch('b-0003', p3, { baseSha: tip2, refSha: null, status: 'building' }));
    });
    const [unanchored] = prepareActions([buildOnTip2], world({ prs: [p1, p2, p3], memory: rootedMem }), new Map(), rootedMem);
    expect('anchorBaseSha' in unanchored).toBe(false);

    // Building directly on MAIN itself never sets anchorBaseSha.
    const onMainMem = memory((x) => {
      x.baseSha = MAIN;
      x.batches.push(batch('b-0001', p1, { baseSha: MAIN, refSha: null, status: 'building' }));
    });
    const [direct] = prepareActions(
      [{ kind: 'buildBatch', batchId: 'b-0001', ref: 'queue/main/b-0001', base: MAIN, prs: [1] }],
      world({ prs: [p1], memory: onMainMem }),
      new Map(),
      onMainMem,
    );
    expect('anchorBaseSha' in direct).toBe(false);
  });
});

describe('executeAction', () => {
  it('never executes a shadow action', async () => {
    const h = harness();
    const p: PreparedAction = { key: null, action: { kind: 'shadow', would: { kind: 'mergeEntry', batchId: 'b', pr: 1, headSha: 'h', expectTree: 't' } } };
    const out = await executeAction(p, ctx(h));
    expect(out.status).toBe('skipped');
    expect(out.detail).toContain('shadow: would merge #1');
    expect(h.gh.requests).toHaveLength(0);
  });

  it('posts the Queue check as neutral, never blocking', async () => {
    const h = harness();
    h.gh.on('POST', `${API}/check-runs`, { status: 201, body: { id: 1 } });
    await executeAction({ key: null, action: { kind: 'queueCheck', pr: 3, headSha: 'abc', status: 'waiting', title: 'Waiting: draft', summary: 's' } }, ctx(h));
    expect(h.gh.calls('POST', `${API}/check-runs`)[0].body).toMatchObject({ name: 'Queue', head_sha: 'abc', status: 'completed', conclusion: 'neutral', output: { title: 'Waiting: draft' } });
  });

  it('comments on eject with the bot marker and evidence', async () => {
    const h = harness();
    h.gh.on('POST', `${API}/issues/7/comments`, { status: 201, body: {} });
    const out = await executeAction({ key: 'k', action: { kind: 'eject', pr: 7, reason: 'ci-failure', evidence: 'Node tests (step: Run)' }, batchId: 'b-0001', headSha: 'h' }, ctx(h));
    expect((h.gh.calls('POST', `${API}/issues/7/comments`)[0].body as { body: string }).body).toContain(BOT_COMMENT_MARKER);
    expect(out.facts).toEqual([{ kind: 'ejection', pr: 7, headSha: 'h', batchId: 'b-0001', reason: 'ci-failure', evidence: 'Node tests (step: Run)' }]);
  });

  it('posts alerts to the control issue only when one is configured', async () => {
    const none = harness();
    await executeAction({ key: null, action: { kind: 'alert', severity: 'page', text: 'x' } }, ctx(none));
    expect(none.gh.requests).toHaveLength(0);
    const some = harness();
    some.gh.on('POST', `${API}/issues/77/comments`, { status: 201, body: {} });
    await executeAction({ key: null, action: { kind: 'alert', severity: 'page', text: 'main moved' } }, ctx(some, 77));
    expect(some.gh.calls('POST', `${API}/issues/77/comments`)).toHaveLength(1);
  });

  it('records decisions and events without calling GitHub (relay is D-7)', async () => {
    const h = harness();
    const d = await executeAction({ key: 'k', action: { kind: 'requestDecision', decisionId: 'd-0001', hook: 'admit', subject: 4, deadline: 1, default: 'admit' } }, ctx(h));
    const e = await executeAction({ key: null, action: { kind: 'emitEvent', event: { kind: 'pr.ready', pr: 4 } } }, ctx(h));
    expect(d.facts?.[0]).toMatchObject({ kind: 'decision', decisionId: 'd-0001' });
    expect(e.facts?.[0]).toMatchObject({ kind: 'grok', event: { kind: 'pr.ready' } });
    expect(h.gh.requests).toHaveLength(0);
  });

  it('applies label changes, treating an absent label as removed', async () => {
    const h = harness();
    h.gh.on('POST', `${API}/issues/5/labels`, { status: 200, body: [] });
    h.gh.on('DELETE', `${API}/issues/5/labels/grok-budget`, { status: 404, body: { message: 'Label does not exist' } });
    const out = await executeAction({ key: null, action: { kind: 'label', pr: 5, add: ['queue:hold'], remove: ['grok-budget'] } }, ctx(h));
    expect(out.status).toBe('done');
    expect(h.gh.calls('POST', `${API}/issues/5/labels`)[0].body).toEqual({ labels: ['queue:hold'] });
  });

  it('never executes a shadowed label change', async () => {
    const h = harness();
    const out = await executeAction({ key: null, action: { kind: 'shadow', would: { kind: 'label', pr: 5, add: ['queue:hold'], remove: [] } } }, ctx(h));
    expect(out.status).toBe('skipped');
    expect(h.gh.requests).toHaveLength(0);
  });

  it('posts command replies with the bot marker; control replies need a control issue', async () => {
    const h = harness();
    h.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    await executeAction({ key: 'k', action: { kind: 'comment', target: 5, inReplyTo: 11, body: '#5 is on hold.' } }, ctx(h));
    expect((h.gh.calls('POST', `${API}/issues/5/comments`)[0].body as { body: string }).body).toBe(`${BOT_COMMENT_MARKER}\n#5 is on hold.`);
    const none = await executeAction({ key: null, action: { kind: 'comment', target: 'control', inReplyTo: 12, body: 'x' } }, ctx(harness()));
    expect(none.status).toBe('skipped');
  });

  it('keys a command reply by the comment it answers, so it is posted once', () => {
    const w = world();
    const [p] = prepareActions([{ kind: 'comment', target: 5, inReplyTo: 11, body: 'x' }], w, new Map(), w.memory);
    expect(p.key).toBe('-|5|11|comment');
  });

  it('does not start release trains (C-9 not built)', async () => {
    const h = harness();
    const out = await executeAction({ key: null, action: { kind: 'startTrain', train: 'weekly' } }, ctx(h));
    expect(out.status).toBe('skipped');
    expect(h.gh.requests).toHaveLength(0);
  });
});

function scriptBuild(gh: FakeGitHub, opts: { conflict?: boolean; failMerge?: boolean } = {}) {
  const base = sha('base');
  gh.on('GET', `${API}/git/commits/${base}`, { status: 200, body: { sha: base, tree: { sha: sha('basetree') } } });
  gh.on('POST', `${API}/git/refs`, { status: 201, body: {} });
  if (opts.conflict) gh.on('POST', `${API}/merges`, { status: 409, body: { message: 'Merge conflict' } });
  else if (opts.failMerge) gh.on('POST', `${API}/merges`, { status: 500, body: { message: 'boom' } });
  else gh.on('POST', `${API}/merges`, { status: 201, body: { sha: sha('trial'), commit: { tree: { sha: sha('t1') } } } });
  gh.on('POST', `${API}/git/commits`, { status: 201, body: { sha: sha('squash'), tree: { sha: sha('t1') } } });
  gh.on('PATCH', /\/git\/refs\/heads\//, { status: 200, body: {} });
  gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });
  return base;
}

function buildPrepared(base: string): PreparedAction {
  return {
    key: 'k',
    action: { kind: 'buildBatch', batchId: 'b-0003', ref: 'queue/main/b-0003', base, prs: [5] },
    entries: [{ pr: 5, headSha: sha('h5'), title: 'feat: five', body: null }],
  };
}

describe('cancelRuns', () => {
  const REF = 'queue/main/b-0007';
  const TIP = sha('tip7');
  const cancel: PreparedAction = { key: `b-0007|-|${TIP}|cancelRuns`, action: { kind: 'cancelRuns', batchId: 'b-0007', ref: REF, sha: TIP } };
  const runsAt = (runs: Array<{ id: number; head_branch: string | null; status: string; head_sha?: string }>) => ({
    status: 200,
    body: { workflow_runs: runs.map((r) => ({ head_sha: TIP, ...r })) },
  });

  it('is keyed per batch tip, so a restart or a later tick never repeats it', () => {
    const [p] = prepareActions([cancel.action], world(), new Map(), memory());
    expect(p.key).toBe(cancel.key);
  });

  it('cancels only the unfinished runs on the discarded ref at its tip', async () => {
    const h = harness();
    h.gh.on(
      'GET',
      `${API}/actions/runs`,
      runsAt([
        { id: 1, head_branch: REF, status: 'in_progress' },
        { id: 2, head_branch: REF, status: 'queued' },
        { id: 3, head_branch: REF, status: 'completed' },
        { id: 4, head_branch: 'main', status: 'in_progress' },
        { id: 5, head_branch: 'feat/pr-7', status: 'in_progress' },
        { id: 6, head_branch: REF, status: 'in_progress', head_sha: sha('other') },
      ]),
    );
    h.gh.on('POST', /\/actions\/runs\/\d+\/cancel$/, { status: 202, body: {} });
    const out = await executeAction(cancel, ctx(h));
    expect(h.gh.calls('GET', `${API}/actions/runs`)[0].url).toContain(`head_sha=${TIP}`);
    expect(writes(h.gh).map((r) => r.path)).toEqual([`${API}/actions/runs/1/cancel`, `${API}/actions/runs/2/cancel`]);
    expect(out).toMatchObject({ status: 'done', detail: `${REF}: cancelled 2 of 2 unfinished run(s) (1, 2)` });
  });

  it('treats a run that finished meanwhile (409) as nothing left to cancel', async () => {
    const h = harness();
    h.gh.on('GET', `${API}/actions/runs`, runsAt([{ id: 1, head_branch: REF, status: 'in_progress' }]));
    h.gh.on('POST', `${API}/actions/runs/1/cancel`, { status: 409, body: { message: 'Cannot cancel a workflow run that is completed.' } });
    expect(await executeAction(cancel, ctx(h))).toMatchObject({ status: 'done' });
  });

  it('is best-effort without actions: write: a 403 is reported as failed, never thrown, never retried', async () => {
    const h = harness();
    h.gh.on('GET', `${API}/actions/runs`, runsAt([{ id: 1, head_branch: REF, status: 'in_progress' }, { id: 2, head_branch: REF, status: 'queued' }]));
    h.gh.on('POST', `${API}/actions/runs/1/cancel`, { status: 403, body: { message: 'Resource not accessible by integration' } });
    h.gh.on('POST', `${API}/actions/runs/2/cancel`, { status: 202, body: {} });
    const out = await executeAction(cancel, ctx(h));
    expect(out.status).toBe('failed');
    expect(out.retryable).toBeUndefined();
    expect(out.effects).toBeUndefined();
    expect(out.detail).toContain('actions: write');
    expect(h.gh.calls('POST', `${API}/actions/runs/2/cancel`)).toHaveLength(1);
  });

  it('reports a failed run listing as failed without throwing', async () => {
    const h = harness({ maxRetries: 0 });
    h.gh.on('GET', `${API}/actions/runs`, { status: 404, body: { message: 'Not Found' } });
    expect(await executeAction(cancel, ctx(h))).toMatchObject({ status: 'failed' });
    expect(writes(h.gh)).toEqual([]);
  });

  it('also cancels a run GitHub reports with no branch once the ref is gone, when it carries the tip sha', async () => {
    const h = harness();
    h.gh.on('GET', `${API}/actions/runs`, runsAt([{ id: 7, head_branch: null, status: 'in_progress' }, { id: 8, head_branch: null, status: 'queued', head_sha: sha('other') }]));
    h.gh.on('POST', /\/actions\/runs\/\d+\/cancel$/, { status: 202, body: {} });
    await executeAction(cancel, ctx(h));
    expect(writes(h.gh).map((r) => r.path)).toEqual([`${API}/actions/runs/7/cancel`]);
  });

  it('pages past the first 50 runs via Link rel="next" so later-page unfinished runs are cancelled too', async () => {
    const h = harness();
    h.gh.on(
      'GET',
      `${API}/actions/runs`,
      {
        status: 200,
        headers: { link: `<https://api.github.com${API}/actions/runs?head_sha=${TIP}&per_page=50&page=2>; rel="next"` },
        body: { workflow_runs: [{ id: 1, head_sha: TIP, head_branch: REF, status: 'completed' }] },
      },
      {
        status: 200,
        body: { workflow_runs: [{ id: 2, head_sha: TIP, head_branch: REF, status: 'in_progress' }] },
      },
    );
    h.gh.on('POST', `${API}/actions/runs/2/cancel`, { status: 202, body: {} });
    const out = await executeAction(cancel, ctx(h));
    expect(h.gh.calls('GET', `${API}/actions/runs`)).toHaveLength(2);
    expect(writes(h.gh).map((r) => r.path)).toEqual([`${API}/actions/runs/2/cancel`]);
    expect(out).toMatchObject({ status: 'done', detail: `${REF}: cancelled 1 of 1 unfinished run(s) (2)` });
  });

  it('is never executed in report-only mode', async () => {
    const h = harness();
    const out = await executeAction({ key: null, action: { kind: 'shadow', would: cancel.action as Extract<Action, { kind: 'cancelRuns' }> } }, ctx(h));
    expect(out.detail).toBe(`shadow: would cancel the CI of ${REF} at ${TIP.slice(0, 7)}`);
    expect(h.gh.requests).toHaveLength(0);
  });
});

describe('buildBatch', () => {
  it('builds on queue-build/, publishes queue/ once and records the trees', async () => {
    const h = harness();
    const base = scriptBuild(h.gh);
    const out = await executeAction(buildPrepared(base), ctx(h));
    expect(out.effects).toEqual([{ kind: 'build', batchId: 'b-0003', result: { ok: true, refSha: sha('squash'), trees: [sha('t1')], tipTree: sha('t1') } }]);
    const created = h.gh.calls('POST', `${API}/git/refs`).map((r) => (r.body as { ref: string }).ref);
    expect(created).toEqual(['refs/heads/queue-build/main/b-0003', 'refs/heads/queue/main/b-0003']);
  });

  it('reports a conflict for the planner to eject', async () => {
    const h = harness();
    const out = await executeAction(buildPrepared(scriptBuild(h.gh, { conflict: true })), ctx(h));
    expect(out.effects).toEqual([{ kind: 'build', batchId: 'b-0003', result: { ok: false, conflictPr: 5, detail: 'Merge conflict' } }]);
  });

  it('does not publish queue/ (or trigger CI) when a multi-PR batch conflicts on entry 2', async () => {
    const h = harness();
    const base = sha('base');
    h.gh.on('GET', `${API}/git/commits/${base}`, { status: 200, body: { sha: base, tree: { sha: sha('basetree') } } });
    h.gh.on('POST', `${API}/git/refs`, { status: 201, body: {} });
    let mergeCalls = 0;
    h.gh.on('POST', `${API}/merges`, () => {
      mergeCalls += 1;
      return mergeCalls === 1
        ? { status: 201, body: { sha: sha('m1'), commit: { tree: { sha: sha('t1') } } } }
        : { status: 409, body: { message: 'Merge conflict' } };
    });
    h.gh.on('POST', `${API}/git/commits`, { status: 201, body: { sha: sha('squash1'), tree: { sha: sha('t1') } } });
    h.gh.on('PATCH', /\/git\/refs\/heads\//, { status: 200, body: {} });
    h.gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });

    const out = await executeAction(
      {
        key: 'k',
        action: { kind: 'buildBatch', batchId: 'b-0004', ref: 'queue/main/b-0004', base, prs: [5, 6] },
        entries: [
          { pr: 5, headSha: sha('h5'), title: 'feat: five', body: null },
          { pr: 6, headSha: sha('h6'), title: 'feat: six', body: null },
        ],
      },
      ctx(h),
    );
    expect(out.effects).toEqual([{ kind: 'build', batchId: 'b-0004', result: { ok: false, conflictPr: 6, detail: 'Merge conflict' } }]);
    expect(h.gh.calls('POST', `${API}/git/refs`).map((r) => (r.body as { ref: string }).ref)).toEqual(['refs/heads/queue-build/main/b-0004']);
    expect(h.gh.calls('DELETE', /queue-build\/main\/b-0004$/)).toHaveLength(1);
  });

  it('cleans up and abandons the batch when the build fails part-way', async () => {
    const h = harness();
    const out = await executeAction(buildPrepared(scriptBuild(h.gh, { failMerge: true })), ctx(h));
    expect(out.status).toBe('failed');
    expect(out.effects).toEqual([{ kind: 'abandonBatch', batchId: 'b-0003' }]);
    expect(h.gh.calls('DELETE', /queue-build\/main\/b-0003$/)).toHaveLength(1);
  });

  it('recovers an interrupted build by deleting both refs and building again', async () => {
    const h = harness();
    const base = scriptBuild(h.gh);
    const out = await recoverAction(buildPrepared(base), ctx(h));
    expect(out.status).toBe('done');
    const deletes = h.gh.calls('DELETE', /\/git\/refs\/heads\//).map((r) => r.path.replace(`${API}/git/refs/heads/`, ''));
    expect(deletes.slice(0, 2)).toEqual(['queue-build/main/b-0003', 'queue/main/b-0003']);
  });

  it('forwards anchorBaseSha into buildBatch so stacked builds anchor on main', async () => {
    const h = harness();
    const base = scriptBuild(h.gh);
    const prepared = { ...buildPrepared(base), anchorBaseSha: MAIN } as Extract<PreparedAction, { anchorBaseSha?: string }>;
    const out = await executeAction(prepared, ctx(h));
    expect(out.status).toBe('done');
    const commits = h.gh.calls('POST', `${API}/git/commits`).map((r) => r.body as { tree: string; parents: string[] });
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ tree: sha('basetree'), parents: [MAIN] });
    expect(commits[1]).toMatchObject({ tree: sha('t1'), parents: [sha('squash')] });
  });
});

function scriptMerge(gh: FakeGitHub, opts: { tree?: string; mergeStatus?: number } = {}) {
  const head = sha('h42');
  gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: MAIN } } });
  gh.on('GET', `${API}/pulls/42`, { status: 200, body: { number: 42, state: 'open', title: 'feat: x', body: '', user: { login: 'dev' }, head: { sha: head }, base: { ref: 'main' } } });
  gh.on('GET', `${API}/pulls/42/commits`, { status: 200, body: [] });
  gh.on('PUT', `${API}/pulls/42/merge`, opts.mergeStatus ? { status: opts.mergeStatus, body: { message: 'Pull Request is not mergeable' } } : { status: 200, body: { sha: MERGED, merged: true } });
  gh.on('GET', `${API}/git/commits/${MERGED}`, { status: 200, body: { sha: MERGED, tree: { sha: opts.tree ?? 'tree-ok' }, parents: [{ sha: MAIN }] } });
  gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
  return head;
}

function mergePrepared(head: string): PreparedAction {
  return { key: 'k', action: { kind: 'mergeEntry', batchId: 'b-0001', pr: 42, headSha: head, expectTree: 'tree-ok' }, expectedBaseSha: MAIN, ref: 'queue/main/b-0001' };
}

describe('mergeEntry', () => {
  it('records a verified merge and posts the final Queue check', async () => {
    const h = harness();
    const out = await executeAction(mergePrepared(scriptMerge(h.gh)), ctx(h));
    expect(out.status).toBe('done');
    expect(out.effects).toEqual([{ kind: 'merge', batchId: 'b-0001', pr: 42, mergeSha: MERGED }]);
    expect(h.gh.calls('PUT', `${API}/pulls/42/merge`)).toHaveLength(1);
    expect(h.gh.calls('POST', `${API}/check-runs`)[0].body).toMatchObject({ conclusion: 'neutral' });
  });

  it('pauses and halts later merges on a tree mismatch', async () => {
    const h = harness();
    const out = await executeAction(mergePrepared(scriptMerge(h.gh, { tree: 'tree-poisoned' })), ctx(h));
    expect(out.haltMerges).toBe(true);
    expect(out.effects?.[0]).toMatchObject({ kind: 'pause', cause: 'tree-mismatch' });
  });

  it('treats a refusal as failed without pausing', async () => {
    const h = harness();
    const out = await executeAction(mergePrepared(scriptMerge(h.gh, { mergeStatus: 405 })), ctx(h));
    expect(out).toMatchObject({ status: 'failed' });
    expect(out.haltMerges).toBeUndefined();
    expect(writes(h.gh).map((r) => r.method)).toEqual(['PUT']);
  });
});
