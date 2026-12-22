/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import type { Action } from '../../src/core/world.js';
import { BOT_COMMENT_MARKER, executeAction, prepareActions, type ExecuteContext } from '../../src/github/apply.js';
import { GitHubClient } from '../../src/github/client.js';
import { GitHubApiError, isTokenAcquisitionError } from '../../src/github/errors.js';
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

it('#14086 restart replans an unlanded release even when the journal predates freshness', async () => {
  const h = harness();
  const head = sha('h42');
  h.gh.on('GET', `${API}/pulls/42`, { status: 200, body: {
    number: 42, state: 'open', merged: false, draft: false, labels: [{ name: 'queue' }],
    title: 'Version Packages', body: '', user: { login: 'dev' },
    head: { sha: head, ref: 'changeset-release/main' }, base: { ref: 'main' },
  } });
  scriptMerge(h.gh);
  const out = await recoverAction(mergePrepared(head), { ...ctx(h), holdLabel: 'queue:hold' });
  expect(h.gh.calls('PUT', `${API}/pulls/42/merge`)).toHaveLength(0);
  expect(out).toMatchObject({ status: 'skipped', retryable: true });
});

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

describe('recoverAction reply comments', () => {
  const T = Date.parse('2026-06-01T12:00:00Z');
  const tagged = 'No action was taken: expired.\n<!-- queue-bot:reply-to=77 -->';
  const prep = (body: string): PreparedAction => ({
    key: '-|5|77|comment',
    action: { kind: 'comment', target: 5, inReplyTo: 77, body },
  });

  it('sends an in-flight reply when GitHub comments confirm it never landed', async () => {
    const h = harness();
    h.gh.on('GET', `${API}/issues/5/comments`, { status: 200, body: [] });
    h.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    const out = await recoverAction(prep(tagged), { ...ctx(h), journalStartedAt: T });
    expect(out.status).toBe('done');
    expect(h.gh.calls('POST', `${API}/issues/5/comments`)).toHaveLength(1);
  });

  it('does not duplicate a reply already posted before restart and ignores spoofed non-bot or wrong-bot copies', async () => {
    const h = harness();
    h.gh.on('GET', `${API}/issues/5/comments`, {
      status: 200,
      body: [{ body: `${BOT_COMMENT_MARKER}\n${tagged}`, created_at: new Date(T).toISOString(), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    h.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    const out = await recoverAction(prep(tagged), { ...ctx(h), journalStartedAt: T, botLogin: 'queue-bot' });
    expect(out.status).toBe('done');
    expect(h.gh.calls('POST', `${API}/issues/5/comments`)).toHaveLength(0);

    for (const fakeUser of [{ login: 'mallory', type: 'User' }, { login: 'other-bot[bot]', type: 'Bot' }] as const) {
      const hSpoof = harness();
      hSpoof.gh.on('GET', `${API}/issues/5/comments`, {
        status: 200,
        body: [{ body: `${BOT_COMMENT_MARKER}\n${tagged}`, created_at: new Date(T).toISOString(), user: fakeUser }],
      });
      hSpoof.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
      const outSpoof = await recoverAction(prep(tagged), { ...ctx(hSpoof), journalStartedAt: T, botLogin: 'queue-bot' });
      expect([outSpoof.status, hSpoof.gh.calls('POST', `${API}/issues/5/comments`).length]).toEqual(['done', 1]);
    }
  });

  it('stops tagged reply recovery at the time floor on deep threads and persists pagination progress when capped', async () => {
    const baseUrl = 'https://api.github.com';
    // 11-page thread where oldest comment on page 11 predates journalStartedAt - 15m -> stops in 2 GETs and sends reply.
    const hDeep = harness();
    hDeep.gh.on('GET', `${API}/issues/5/comments`, (req) => {
      const page = new URL(req.url).searchParams.get('page');
      if (!page) {
        return { status: 200, body: [], headers: { link: `<${baseUrl}${API}/issues/5/comments?per_page=100&page=11>; rel="last"` } };
      }
      return {
        status: 200,
        body: [{ body: 'old comment', created_at: new Date(T - 30 * 60_000).toISOString(), user: { login: 'dev', type: 'User' } }],
        headers: { link: `<${baseUrl}${API}/issues/5/comments?per_page=100&page=10>; rel="prev"` },
      };
    });
    hDeep.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    const outDeep = await recoverAction(prep(tagged), { ...ctx(hDeep), journalStartedAt: T, botLogin: 'queue-bot' });
    expect([outDeep.status, hDeep.gh.calls('GET', `${API}/issues/5/comments`).length, hDeep.gh.calls('POST', `${API}/issues/5/comments`).length]).toEqual(['done', 2, 1]);

    // 12-page burst within 1m of T -> caps at 10 pages with recoveryResumeUrl=page 2, then resumes on next attempt and sends reply.
    const hBurst = harness();
    hBurst.gh.on('GET', `${API}/issues/5/comments`, (req) => {
      const sp = new URL(req.url).searchParams;
      if (!sp.has('page')) {
        return { status: 200, body: [], headers: { link: `<${baseUrl}${API}/issues/5/comments?per_page=100&page=12>; rel="last"` } };
      }
      const p = Number(sp.get('page'));
      const links: string[] = [];
      if (p > 1) links.push(`<${baseUrl}${API}/issues/5/comments?per_page=100&page=${p - 1}>; rel="prev"`);
      if (p < 12) links.push(`<${baseUrl}${API}/issues/5/comments?per_page=100&page=${p + 1}>; rel="next"`);
      const headers: Record<string, string> = links.length ? { link: links.join(', ') } : {};
      return {
        status: 200,
        body: [{ body: `burst-${p}`, created_at: new Date(T - 30_000).toISOString(), user: { login: 'dev', type: 'User' } }],
        headers,
      };
    });
    hBurst.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    const pass1 = await recoverAction(prep(tagged), { ...ctx(hBurst), journalStartedAt: T, botLogin: 'queue-bot' });
    expect(pass1).toMatchObject({ status: 'failed', retryable: true, recoveryResumeUrl: `${baseUrl}${API}/issues/5/comments?per_page=100&page=2` });
    expect(hBurst.gh.calls('POST', `${API}/issues/5/comments`)).toHaveLength(0);

    let clearedBeforePost = false;
    const pass2 = await recoverAction(prep(tagged), {
      ...ctx(hBurst),
      journalStartedAt: T,
      botLogin: 'queue-bot',
      recoveryResumeUrl: pass1.recoveryResumeUrl,
      beforeReplyPost: async () => {
        expect(hBurst.gh.calls('POST', `${API}/issues/5/comments`)).toHaveLength(0);
        clearedBeforePost = true;
      },
    });
    expect([pass2.status, clearedBeforePost, hBurst.gh.calls('POST', `${API}/issues/5/comments`).length]).toEqual(['done', true, 1]);

    // Token acquisition 404 on label DELETE must throw (never falsely report 'done'), and token 404 on recovery GET must stay retryable.
    const hTokLbl = harness();
    hTokLbl.client.delete = async () => {
      throw new GitHubApiError({ status: 404, method: 'POST', path: '/app/installations/42/access_tokens', githubMessage: 'Not Found' });
    };
    await expect(
      executeAction({ key: null, action: { kind: 'label', pr: 5, add: [], remove: ['queue:hold'] } }, ctx(hTokLbl)),
    ).rejects.toThrow(/access_tokens/);

    const hTokGet = harness();
    hTokGet.client.get = async () => {
      throw new GitHubApiError({ status: 404, method: 'POST', path: '/app/installations/42/access_tokens', githubMessage: 'Not Found' });
    };
    expect(await recoverAction(prep(tagged), { ...ctx(hTokGet), journalStartedAt: T, botLogin: 'queue-bot' })).toMatchObject({ status: 'failed', retryable: true });

    // Astra R3 #1: recovered `started` mergeEntry defers (skipped + retryable, 0 PUTs) when queue:hold was added while down.
    const hHold = harness();
    const head42 = sha('h42');
    hHold.gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: MAIN } } });
    hHold.gh.on('GET', `${API}/pulls/42`, {
      status: 200,
      body: { number: 42, state: 'open', merged: false, merge_commit_sha: null, head: { sha: head42 }, labels: [{ name: 'queue' }, { name: 'queue:hold' }] },
    });
    hHold.gh.on('PUT', `${API}/pulls/42/merge`, { status: 200, body: { sha: MERGED, merged: true } });
    const outHold = await recoverAction(mergePrepared(head42), { ...ctx(hHold), holdLabel: 'queue:hold' });
    expect([outHold.status, outHold.retryable, hHold.gh.calls('PUT', `${API}/pulls/42/merge`).length]).toEqual(['skipped', true, 0]);

    // Astra R5 #1: legacy journal lacking `holdLabel` defers an unlanded `started` merge to fresh planning (0 PUTs).
    const outLegacy = await recoverAction(mergePrepared(head42), ctx(hHold));
    expect([outLegacy.status, outLegacy.retryable, hHold.gh.calls('PUT', `${API}/pulls/42/merge`).length]).toEqual(['skipped', true, 0]);

    // Astra R4 #1: when recovery's first GET is clean but mergeEntry's second GET sees queue:hold, draft, or 100 labels, defer before PUT.
    const cleanPull = { number: 42, state: 'open', merged: false, merge_commit_sha: null, draft: false, title: 'T', body: null, user: { login: 'u' }, head: { sha: head42, ref: 'feat/ordinary' }, base: { ref: 'main' }, labels: [{ name: 'queue' }] };
    for (const secondPatch of [
      { labels: [{ name: 'queue' }, { name: 'queue:hold' }] },
      { draft: true },
      { labels: Array.from({ length: 100 }, (_, i) => ({ name: `l-${i}` })) },
    ]) {
      const h2 = harness();
      let prReads = 0;
      h2.gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: MAIN } } });
      h2.gh.on('GET', `${API}/pulls/42`, () => ({ status: 200, body: ++prReads === 1 ? cleanPull : { ...cleanPull, ...secondPatch } }));
      h2.gh.on('PUT', `${API}/pulls/42/merge`, { status: 200, body: { sha: MERGED, merged: true } });
      const out2 = await recoverAction(mergePrepared(head42), { ...ctx(h2), holdLabel: 'queue:hold' });
      expect([prReads, out2.status, out2.retryable, h2.gh.calls('PUT', `${API}/pulls/42/merge`).length]).toEqual([2, 'skipped', true, 0]);
    }

    // Astra R3 #2: installation-token 200 whose res.text() stream throws is wrapped as GitHubTransportError and matched by isTokenAcquisitionError.
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const tokClient = new GitHubClient({
      auth: { kind: 'app', appId: '1', installationId: 42, privateKeyPem: pem },
      fetch: async () => Object.assign(new Response('', { status: 200 }), { text: async () => { throw new Error('stream reset'); } }),
    });
    tokClient.beginTick(10);
    let caught: unknown;
    try { await tokClient.post(`${API}/issues/5/comments`, { body: 'hi' }); } catch (e) { caught = e; }
    expect(isTokenAcquisitionError(caught)).toBe(true);
  });

  it('ignores an older identical untagged reply and fails retryably when comments cannot be read', async () => {
    for (const prior of [
      { id: 50, created_at: new Date(T - 3_600_000).toISOString() },
      { id: 50, created_at: new Date(T - 120_000).toISOString() }, // within 15 min for an earlier command (#13786)
      { id: 80, created_at: new Date(T - 120_000).toISOString() }, // timestamp older than journalStartedAt
      { id: 50, created_at: new Date(T).toISOString() }, // comment id <= inReplyTo (77)
    ]) {
      const hOld = harness();
      hOld.gh.on('GET', `${API}/issues/5/comments`, {
        status: 200,
        body: [{ ...prior, body: `${BOT_COMMENT_MARKER}\n#5 is on hold.`, user: { login: 'queue-bot[bot]', type: 'Bot' } }],
      });
      hOld.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
      const outOld = await recoverAction(prep('#5 is on hold.'), { ...ctx(hOld), journalStartedAt: T });
      expect([outOld.status, hOld.gh.calls('POST', `${API}/issues/5/comments`).length]).toEqual(['done', 1]);
    }
    // Same-tick earlier identical untagged reply (priorSameReplyCount: 1) does not suppress the second reply.
    const hSame = harness();
    hSame.gh.on('GET', `${API}/issues/5/comments`, {
      status: 200,
      body: [{ id: 80, body: `${BOT_COMMENT_MARKER}\n#5 is on hold.`, created_at: new Date(T).toISOString(), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    hSame.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    const outSame = await recoverAction(prep('#5 is on hold.'), { ...ctx(hSame), journalStartedAt: T, priorSameReplyCount: 1 });
    expect([outSame.status, hSame.gh.calls('POST', `${API}/issues/5/comments`).length]).toEqual(['done', 1]);

    // Interrupted pagination across two pages with two landed identical legacy replies preserves matched IDs across resume (0 duplicate POSTs) and deduplicates overlapping pages.
    const baseUrl = 'https://api.github.com';
    const hSplit = harness();
    let failPage1 = true;
    hSplit.gh.on('GET', `${API}/issues/5/comments`, (req) => {
      const p = new URL(req.url).searchParams.get('page');
      if (!p) return { status: 200, body: [], headers: { link: `<${baseUrl}${API}/issues/5/comments?per_page=100&page=2>; rel="last"` } };
      if (p === '2') {
        return {
          status: 200,
          body: [{ id: 82, body: `${BOT_COMMENT_MARKER}\n#5 is on hold.`, created_at: new Date(T).toISOString(), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
          headers: { link: `<${baseUrl}${API}/issues/5/comments?per_page=100&page=1>; rel="prev"` },
        };
      }
      if (failPage1) { failPage1 = false; return { status: 502, body: { message: 'transient' } }; }
      return { status: 200, body: [{ id: 80, body: `${BOT_COMMENT_MARKER}\n#5 is on hold.`, created_at: new Date(T).toISOString(), user: { login: 'queue-bot[bot]', type: 'Bot' } }] };
    });
    hSplit.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    const split1 = await recoverAction(prep('#5 is on hold.'), { ...ctx(hSplit), journalStartedAt: T, priorSameReplyCount: 1 });
    expect(split1).toMatchObject({ status: 'failed', retryable: true, recoveryResumeUrl: `${baseUrl}${API}/issues/5/comments?per_page=100&page=1`, recoveryMatchedIds: [82] });
    const split2 = await recoverAction(prep('#5 is on hold.'), { ...ctx(hSplit), journalStartedAt: T, priorSameReplyCount: 1, recoveryResumeUrl: split1.recoveryResumeUrl, recoveryMatchedIds: split1.recoveryMatchedIds });
    expect([split2.status, hSplit.gh.calls('POST', `${API}/issues/5/comments`).length]).toEqual(['done', 0]);
    // Overlapping page repeating the same id (82) does not double-count as 2 distinct replies.
    const hOverlap = harness();
    hOverlap.gh.on('GET', `${API}/issues/5/comments`, { status: 200, body: [{ id: 82, body: `${BOT_COMMENT_MARKER}\n#5 is on hold.`, created_at: new Date(T).toISOString(), user: { login: 'queue-bot[bot]', type: 'Bot' } }] });
    hOverlap.gh.on('POST', `${API}/issues/5/comments`, { status: 201, body: {} });
    const outOverlap = await recoverAction(prep('#5 is on hold.'), { ...ctx(hOverlap), journalStartedAt: T, priorSameReplyCount: 1, recoveryResumeUrl: `${baseUrl}${API}/issues/5/comments?per_page=100&page=1`, recoveryMatchedIds: [82] });
    expect([outOverlap.status, hOverlap.gh.calls('POST', `${API}/issues/5/comments`).length]).toEqual(['done', 1]);
    // Malformed single-page response still preserves matched IDs seen before the null element on unread exit.
    const hNull = harness();
    hNull.gh.on('GET', `${API}/issues/5/comments`, {
      status: 200,
      body: [null, { id: 82, body: `${BOT_COMMENT_MARKER}\n#5 is on hold.`, created_at: new Date(T).toISOString(), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    expect(await recoverAction(prep('#5 is on hold.'), { ...ctx(hNull), journalStartedAt: T, priorSameReplyCount: 1 })).toMatchObject({ status: 'failed', retryable: true, recoveryMatchedIds: [82] });

    const hErr = harness();
    hErr.gh.on('GET', `${API}/issues/5/comments`, { status: 502, body: { message: 'err' } });
    expect(await recoverAction(prep(tagged), { ...ctx(hErr), journalStartedAt: T })).toMatchObject({ status: 'failed', retryable: true });

    const h404 = harness();
    h404.gh.on('GET', `${API}/issues/5/comments`, { status: 404, body: { message: 'Not Found' } });
    const out404 = await recoverAction(prep(tagged), { ...ctx(h404), journalStartedAt: T });
    expect(out404.status).toBe('failed');
    expect(out404.retryable).toBeUndefined();
  });
});
