/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { emptyMemory } from '../../src/core/world.js';
import { isQueueLabelled } from '../../src/core/order.js';
import { evaluateRuns } from '../../src/core/plan-batches.js';
import { step } from '../../src/core/plan.js';
import { readiness } from '../../src/core/readiness.js';
import { GitHubApiError, RateLimitError } from '../../src/github/errors.js';
import { MAX_JOB_PAGES, readRuns } from '../../src/github/read-runs.js';
import { QUEUE_ACTION_REQUEST_RESERVE } from '../../src/github/workflow-approval.js';
import { MAX_CONTEXT_PAGES, PolicyUnavailableError, readWorld } from '../../src/github/read-world.js';
import type { RawContexts, RawPr } from '../../src/github/read-world-query.js';
import { FAIL_FAST_JOBS } from '../fixtures/fail-fast-jobs.js';
import { POLICY, POLICY_TEXT } from '../helpers.js';
import { API, REPO, harness, sha, type FakeGitHub, type FakeResponse, type RecordedRequest } from '../github/fake-github.js';
import { MAIN_SHA, MAIN_TREE_SHA, headCommit, rawPr, scriptRepo } from './github-fixture.js';

let appKeyPem: string | undefined;
/** An App private key for the tests that need App auth, generated on first use (keygen takes about a second). */
const testAppKeyPem = (): string =>
  (appKeyPem ??= generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
const NOW = Date.parse('2026-12-01T12:00:00Z');
const CURSOR = { since: NOW - 3_600_000, seen: [] };

/** Page one has no `Review posted`; the follow-up page has to supply it. */
function armNextPage(pr: RawPr, cursor: string): void {
  const contexts = headCommit(pr).statusCheckRollup?.contexts;
  if (!contexts) throw new Error('fixture');
  contexts.pageInfo = { hasNextPage: true, endCursor: cursor };
  contexts.nodes = [{ __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'SUCCESS' }];
}

function finalContextPage(): RawContexts {
  return {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [{ __typename: 'CheckRun', name: 'Review posted', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  };
}

function contextQueries(gh: { calls(method: string, path: string): RecordedRequest[] }): RecordedRequest[] {
  return gh.calls('POST', '/graphql').filter((c) => (c.body as { query: string }).query.includes('QueueContexts'));
}

function contextCursors(gh: { calls(method: string, path: string): RecordedRequest[] }): string[] {
  return contextQueries(gh).flatMap((c) => {
    const variables = (c.body as { variables?: Record<string, unknown> }).variables ?? {};
    return Object.entries(variables)
      .filter(([key]) => key === 'after' || /^after\d+$/.test(key))
      .map(([, value]) => String(value));
  });
}

function comment(id: number, body: string, login = 'maintainer', at = '2026-12-01T11:30:00Z', typename = 'User') {
  return { databaseId: id, body, createdAt: at, author: { login, __typename: typename } };
}

describe('readWorld', () => {
  it('admits only current labels applied by an authorized maintainer', async () => {
    const { gh, client } = harness();
    const applied = (login: string | null, name = 'queue') => ({
      __typename: 'LabeledEvent' as const,
      label: { name },
      actor: login === null ? null : { login },
    });
    const removed = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue' } };
    const events = (...nodes: NonNullable<RawPr['timelineItems']>['nodes']) => ({ filteredCount: nodes.length, nodes });
    scriptRepo(gh, { prs: [
      rawPr(1, { timelineItems: events(applied('LouisTrue')) }),
      rawPr(2, { timelineItems: events(applied('other-writer')) }),
      rawPr(3, { timelineItems: events(applied('louistrue'), removed, applied('other-writer')) }),
      rawPr(4, { timelineItems: events(applied('other-writer'), removed, applied('louistrue')) }),
      rawPr(5, { timelineItems: events(applied(null)) }),
      rawPr(6, { timelineItems: events(applied('louistrue'), removed) }),
      rawPr(7, { timelineItems: events() }),
      rawPr(8, {
        labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] },
        timelineItems: events(applied('other-writer')),
      }),
      rawPr(9, {
        labels: { nodes: [{ name: 'mergify-trial' }] },
        timelineItems: events(applied('louistrue', 'mergify-trial')),
      }),
    ] });
    // PR 7's complete history has no `queue` event, so its provenance is read from REST (also empty).
    gh.on('GET', `${API}/issues/7/events`, { status: 200, body: [] });
    const { world } = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(world.prs.filter((pr) => isQueueLabelled(pr, world.policy)).map((pr) => pr.number)).toEqual([1, 4]);
    expect(gh.calls('GET', /\/issues\/\d+\/events$/).map((c) => c.path)).toEqual([`${API}/issues/7/events`]);
    expect(world.prs.find((pr) => pr.number === 8)?.labels).toEqual(['queue:hold']);
  });

  it('reads every queued PR when GitHub times out on world pages larger than five', async () => {
    const { gh, client } = harness();
    const prs = Array.from({ length: 43 }, (_, index) => rawPr(index + 1));
    gh.on('POST', '/graphql', ({ body }) => {
      const { query, variables } = body as { query: string; variables: { after: string | null } };
      const size = Number(/pullRequests\([^\n]*first: (\d+)/.exec(query)?.[1]);
      if (size > 5) return { status: 504, body: 'Gateway Timeout' };
      const offset = Number(variables.after);
      const nodes = prs.slice(offset, offset + size);
      const end = offset + nodes.length;
      const hasNextPage = end < prs.length;
      return {
        status: 200,
        body: { data: { repository: { pullRequests: {
          nodes,
          pageInfo: { hasNextPage, endCursor: hasNextPage ? String(end) : null },
        } } } },
      };
    });
    scriptRepo(gh);

    const result = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(result.world.prs.map((pr) => pr.number)).toEqual(prs.map((pr) => pr.number));
  });

  it('builds a World for a quiet repo in at most 10 requests', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(5), rawPr(6, { isDraft: true })] });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.base).toEqual({ ref: 'main', sha: MAIN_SHA, tree: MAIN_TREE_SHA });
    expect(r.world.prs.map((p) => [p.number, p.draft])).toEqual([
      [5, false],
      [6, true],
    ]);
    expect(r.world.policy.labels.queue).toEqual(['queue']);
    expect(r.world.switches).toEqual({ queueEnabled: false, grokKill: 'off' });
    expect(r.meta.get(5)).toEqual({ title: 'PR 5', body: 'body', author: 'dev' });
    expect(r.requests).toBeLessThanOrEqual(10);
    // The policy is read at the exact base sha, never at a moving ref.
    expect(gh.calls('GET', `${API}/contents/.github/queue-bot.yml`)[0].url).toContain(`ref=${MAIN_SHA}`);
  });

  it('asks for the queue labels from the policy and fetches batch PRs that lost their label', async () => {
    const { gh, client } = harness();
    const gone = rawPr(9, { labels: { nodes: [] } });
    scriptRepo(gh, { prs: [rawPr(5)], extras: { 9: gone } });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001',
      ref: 'queue/main/b-0001',
      baseSha: MAIN_SHA,
      status: 'building',
      entries: [{ pr: 9, headSha: gone.headRefOid, tree: null, merged: false }],
      refSha: null,
      createdAt: NOW,
      testingSince: null,
      singleton: false,
      conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    expect(r.world.prs.map((p) => p.number)).toEqual([5, 9]);
    const q = (gh.calls('POST', '/graphql')[0].body as { query: string }).query;
    expect(q).toContain('labels: ["queue"]');
    expect(q).toContain('pr9: pullRequest(number: 9)');
  });

  it('drops a closed batch PR so the planner sees it gone', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { extras: { 9: rawPr(9, { state: 'CLOSED' }) } });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'building',
      entries: [{ pr: 9, headSha: sha('x'), tree: null, merged: false }],
      refSha: null, createdAt: NOW, testingSince: null, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    expect(r.world.prs).toEqual([]);
  });

  it('treats 404 on QUEUE_ENABLED as report-only and unreadable kill switch (403 or 500) as unknown', async () => {
    for (const killSwitch of [
      { status: 403, body: { message: 'Forbidden' } },
      { status: 500, body: { message: 'Internal Server Error' } },
    ]) {
      const { gh, client } = harness();
      scriptRepo(gh, { queueEnabled: { status: 404, body: { message: 'Not Found' } }, killSwitch });
      const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
      expect(r.world.switches).toEqual({ queueEnabled: false, grokKill: 'unknown' });
    }
  });

  it('rejects when reading QUEUE_ENABLED fails with a non-404 error instead of flapping to report-only', async () => {
    for (const status of [500, 403]) {
      const { gh, client } = harness();
      scriptRepo(gh, { queueEnabled: { status, body: { message: 'transient error' } } });
      await expect(
        readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR }),
      ).rejects.toMatchObject({ name: GitHubApiError.name, status });
    }
  });

  it('treats an open grok-bot:halt item as the kill switch on, and an unreadable listing as unknown', async () => {
    const halted = harness();
    scriptRepo(halted.gh, { queueEnabled: { status: 200, body: { value: 'true' } }, halted: { status: 200, body: [{ number: 1 }] } });
    const a = await readWorld({ client: halted.client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(a.world.switches).toEqual({ queueEnabled: true, grokKill: 'on' });
    expect(halted.gh.calls('GET', `${API}/issues`)[0].url).toContain('labels=grok-bot%3Ahalt');

    const broken = harness();
    scriptRepo(broken.gh, { halted: { status: 500, body: {} } });
    const b = await readWorld({ client: broken.client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(b.world.switches.grokKill).toBe('unknown');
  });

  it('refuses to build a World without a valid policy', async () => {
    const missing = harness();
    scriptRepo(missing.gh, { policy: { status: 404, body: { message: 'Not Found' } } });
    await expect(readWorld({ client: missing.client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR })).rejects.toBeInstanceOf(PolicyUnavailableError);
    const invalid = harness();
    scriptRepo(invalid.gh, { policy: { status: 200, body: 'version: 1\nsurprise: true\n' } });
    await expect(readWorld({ client: invalid.client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR })).rejects.toThrow(/invalid/);
  });

  it('collects /queue comments since the cursor, once, with the author permission and Grok marker', async () => {
    const { gh, client } = harness();
    const pr = rawPr(5, {
      comments: {
        nodes: [
          comment(1, '/queue hold', 'maintainer', '2026-11-30T09:00:00Z'), // before the cursor
          comment(2, 'looks good'),
          comment(3, '/queue priority high\n<!-- grok-bot-run: r-7 -->', 'maintainer'),
          comment(4, '/queue release', 'drive-by'),
          comment(5, '/queue hold', 'maintainer'), // already seen
          comment(6, '<!-- queue-bot -->\n> /queue hold', 'queue-bot', '2026-12-01T11:40:00Z', 'Bot'), // our own reply
        ],
      },
    });
    scriptRepo(gh, { prs: [pr] });
    gh.on('GET', `${API}/collaborators/maintainer/permission`, { status: 200, body: { permission: 'admin' } });
    gh.on('GET', `${API}/collaborators/drive-by/permission`, { status: 200, body: { permission: 'read' } });
    const heads = { '5': { sha: pr.headRefOid, at: CURSOR.since } };
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: { since: CURSOR.since, seen: [5], heads } });
    expect(r.world.commands.map((c) => [c.commentId, c.author, c.authorCanWrite, c.grokRun, c.prHeadSha])).toEqual([
      [3, 'maintainer', true, 'r-7', pr.headRefOid],
      [4, 'drive-by', false, null, pr.headRefOid],
    ]);
    // One permission lookup per author per tick.
    expect(gh.calls('GET', `${API}/collaborators/maintainer/permission`)).toHaveLength(1);
    expect(r.heads).toEqual(heads);
  });

  it('binds a comment to the head only after the reader saw the PR at that head', async () => {
    const { gh, client } = harness();
    const pr = rawPr(5, { comments: { nodes: [comment(3, '/queue approve-workflows', 'maintainer')] } });
    scriptRepo(gh, { prs: [pr] });
    gh.on('GET', `${API}/collaborators/maintainer/permission`, { status: 200, body: { permission: 'admin' } });
    // Last read saw another head: the PR moved to this one since, so the earlier comment was about the old head.
    const moved = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: { ...CURSOR, heads: { '5': { sha: 'old', at: CURSOR.since } } } });
    expect(moved.world.commands.map((c) => c.prHeadSha)).toEqual([null]);
    expect(moved.world.prs[0].workflowApproval?.atHeadSha).toBe('');
    expect(moved.heads).toEqual({ '5': { sha: pr.headRefOid, at: NOW } });
  });

  it.each([
    { name: 'unchanged workflows', files: [{ filename: 'src/index.ts', status: 'modified' }], ready: true },
    { name: 'changed workflow', files: [{ filename: '.github/workflows/test.yml', status: 'modified' }], ready: false },
    { name: 'workflow renamed away', files: [{ filename: 'test.yml', previous_filename: '.github/workflows/test.yml', status: 'renamed' }], ready: false },
    { name: 'failed compare', status: 404, ready: false },
    { name: 'missing file list', ready: false },
    { name: 'truncated diff', files: Array.from({ length: 300 }, (_, i) => ({ filename: `src/${i}.ts`, status: 'added' })), ready: false },
    { name: 'diverged history', files: [], mergeBase: 'different', ready: false },
  ])('checks workflow approval on push with $name', async ({ files, status = 200, mergeBase, ready }) => {
    const { gh, client } = harness();
    const approved = rawPr(5, {
      comments: { nodes: [comment(3, '/queue approve-workflows', 'louistrue')] },
      files: { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/test.yml' }] },
    });
    const pushed = rawPr(6, { number: 5, comments: approved.comments, files: approved.files });
    const prs = [approved];
    scriptRepo(gh, { prs });
    const compare = `${API}/compare/${approved.headRefOid}...${pushed.headRefOid}`;
    gh.on('GET', compare, { status, body: { files, merge_base_commit: { sha: mergeBase ?? approved.headRefOid } } });
    const input = { client, repo: REPO, memory: emptyMemory(), now: NOW };
    const cursor = { ...CURSOR, seen: [3], heads: { '5': { sha: approved.headRefOid, at: CURSOR.since } } };

    const beforePush = await readWorld({ ...input, cursor });
    expect(readiness(beforePush.world.prs[0], POLICY)).toEqual({ ready: true });
    expect(gh.calls('GET', compare)).toHaveLength(0);

    prs[0] = pushed;
    const afterPush = await readWorld({ ...input, cursor: { ...cursor, heads: beforePush.heads } });
    const expected = ready ? { ready: true } : { ready: false, rule: 'workflow-change' };
    expect(readiness(afterPush.world.prs[0], POLICY)).toMatchObject(expected);
    expect(gh.calls('GET', compare)).toHaveLength(1);

    const sameHead = await readWorld({ ...input, cursor: { ...cursor, heads: afterPush.heads } });
    expect(readiness(sameHead.world.prs[0], POLICY)).toMatchObject(expected);
    expect(gh.calls('GET', compare)).toHaveLength(1);
  });

  it('reserves the final optional request for workflow approval before review pages (#13354)', async () => {
    const { gh, client } = harness();
    const approved = rawPr(5, {
      comments: { nodes: [comment(3, '/queue approve-workflows', 'louistrue')] },
      files: { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/test.yml' }] },
    });
    const prs = [approved];
    scriptRepo(gh, { prs });
    const input = { client, repo: REPO, memory: emptyMemory(), now: NOW };
    const cursor = { ...CURSOR, seen: [3], heads: { '5': { sha: approved.headRefOid, at: CURSOR.since } } };
    const before = await readWorld({ ...input, cursor });
    const pushed = rawPr(6, { number: 5, comments: approved.comments, files: approved.files });
    const compare = `${API}/compare/${approved.headRefOid}...${pushed.headRefOid}`;
    gh.on('GET', compare, { status: 200, body: { files: [], merge_base_commit: { sha: approved.headRefOid } } });
    const large = rawPr(1);
    large.reviewThreads.totalCount = 101;
    large.reviewThreads.pageInfo.hasNextPage = true;
    prs.splice(0, 1, large, pushed);
    client.beginTick(before.requests + 11);
    const after = await readWorld({ ...input, cursor: { ...cursor, heads: before.heads } });
    expect(gh.calls('GET', compare)).toHaveLength(1);
    expect(readiness(after.world.prs[1], POLICY).ready).toBe(true);
    expect(client.remainingBudget).toBe(10);
  });

  it('defers comparisons past the per-tick cap and checks them on the next tick (#13116)', async () => {
    const { gh, client } = harness();
    const approved = Array.from({ length: 9 }, (_, i) => rawPr(i + 1, {
      comments: { nodes: [comment(i + 1, '/queue approve-workflows', 'louistrue')] },
      files: { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/test.yml' }] },
    }));
    const prs = [...approved];
    scriptRepo(gh, { prs });
    const input = { client, repo: REPO, memory: emptyMemory(), now: NOW };
    const cursor = {
      ...CURSOR,
      seen: approved.map((pr) => pr.number),
      heads: Object.fromEntries(approved.map((pr) => [pr.number, { sha: pr.headRefOid, at: CURSOR.since }])),
    };
    const beforePush = await readWorld({ ...input, cursor });
    for (const [i, old] of approved.entries()) {
      const next = rawPr(i + 101, { number: old.number, comments: old.comments, files: old.files });
      prs[i] = next;
      gh.on('GET', `${API}/compare/${old.headRefOid}...${next.headRefOid}`, {
        status: 200,
        body: { files: [], merge_base_commit: { sha: old.headRefOid } },
      });
    }

    // Leave only one optional request above the ten requests reserved for actions.
    client.beginTick(beforePush.requests + 11);
    const limited = await readWorld({ ...input, cursor: { ...cursor, heads: beforePush.heads } });
    expect(client.remainingBudget).toBe(10);
    expect(limited.world.prs.map((pr) => readiness(pr, POLICY).ready)).toEqual([true, ...Array(8).fill(false)]);

    client.beginTick(150);
    const capped = await readWorld({ ...input, cursor: { ...cursor, heads: beforePush.heads } });
    expect(capped.world.prs.map((pr) => readiness(pr, POLICY).ready)).toEqual([...Array(8).fill(true), false]);
    expect(gh.calls('GET', /\/compare\//)).toHaveLength(9); // one limited tick, eight in this tick

    client.beginTick();
    const drained = await readWorld({ ...input, cursor: { ...cursor, heads: capped.heads } });
    expect(drained.world.prs.every((pr) => readiness(pr, POLICY).ready)).toBe(true);
    expect(gh.calls('GET', /\/compare\//)).toHaveLength(10);
  });

  it('holds a pushed PR when 30 newer comments hide the approval (#13116)', async () => {
    const { gh, client } = harness();
    const approved = rawPr(5, {
      comments: { nodes: [comment(3, '/queue approve-workflows', 'louistrue')] },
      files: { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/test.yml' }] },
    });
    const prs = [approved];
    scriptRepo(gh, { prs });
    const input = { client, repo: REPO, memory: emptyMemory(), now: NOW };
    const cursor = { ...CURSOR, seen: [3], heads: { '5': { sha: approved.headRefOid, at: CURSOR.since } } };
    const beforePush = await readWorld({ ...input, cursor });
    expect(readiness(beforePush.world.prs[0], POLICY)).toEqual({ ready: true });

    prs[0] = rawPr(6, {
      number: 5,
      files: approved.files,
      comments: { nodes: Array.from({ length: 30 }, (_, i) => comment(i + 4, 'Review follow-up', 'dev', '2026-12-01T11:45:00Z')) },
    });
    const afterPush = await readWorld({ ...input, cursor: { ...cursor, heads: beforePush.heads } });
    expect(readiness(afterPush.world.prs[0], POLICY)).toMatchObject({ ready: false, rule: 'workflow-change' });
    expect(afterPush.heads?.['5'].workflowApproval).toBeUndefined();
    expect(gh.calls('GET', /\/compare\//)).toHaveLength(0);
  });

  it('reads control-issue commands when the policy names one', async () => {
    const { gh, client } = harness();
    const policy = (await import('../helpers.js')).POLICY_TEXT.replace('control_issue: 0', 'control_issue: 77');
    scriptRepo(gh, { policy: { status: 200, body: policy }, control: [comment(10, '/queue pause flaky runners')] });
    gh.on('GET', `${API}/collaborators/maintainer/permission`, { status: 200, body: { permission: 'write' } });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.commands).toMatchObject([{ commentId: 10, target: 'control', authorCanWrite: true, prHeadSha: null }]);
  });

  it('reads runs and jobs for each batch under test, with the failed step, log link and log excerpt', async () => {
    const { gh, client } = harness();
    const tip = sha('tip1');
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: tip }] });
    gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 31, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 2, status: 'completed' }] } });
    gh.on('GET', `${API}/actions/runs/31/attempts/2/jobs`, {
      status: 200,
      body: {
        jobs: [
          { id: 901, name: 'Viewer tests (shard 0)', status: 'completed', conclusion: 'failure', html_url: 'https://example.test/job/1', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Run tests', conclusion: 'failure' }] },
          { name: 'Build + WASM + Rust + Node', status: 'in_progress', conclusion: null },
        ],
      },
    });
    gh.on('GET', `${API}/actions/jobs/901/logs`, { status: 200, body: 'setup\nnot ok 1 - viewer selection\nsummary' });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
      entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t'), merged: false }],
      refSha: tip, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    expect(r.world.queueRefs).toEqual([{ name: 'queue/main/b-0001', sha: tip }]);
    expect(r.world.runs).toEqual([
      {
        runId: 31,
        headSha: tip,
        ref: 'queue/main/b-0001',
        attempt: 2,
        status: 'completed',
        jobs: [
          {
            name: 'Viewer tests (shard 0)',
            status: 'completed',
            conclusion: 'failure',
            failedStep: 'Run tests',
            url: 'https://example.test/job/1',
            logExcerpt: 'setup\nnot ok 1 - viewer selection\nsummary',
            logMarker: 'not ok 1 - viewer selection',
          },
          { name: 'Build + WASM + Rust + Node', status: 'in_progress', conclusion: null },
        ],
      },
    ]);
  });

  it('checks fork PRs for workflow approval and completes truncated file lists', async () => {
    const { gh, client } = harness();
    const fork = rawPr(8, { isCrossRepository: true, files: { pageInfo: { hasNextPage: true }, nodes: [{ path: 'a' }] } });
    scriptRepo(gh, { prs: [fork] });
    gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ conclusion: 'action_required' }] } });
    gh.on('GET', `${API}/pulls/8/files`, { status: 200, body: [{ filename: 'a' }, { filename: 'tests/perf-ratchets/x.json' }] });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.prs[0].forkWorkflowsApproved).toBe(false);
    expect(r.world.prs[0].changesFiles).toEqual(['a', 'tests/perf-ratchets/x.json']);
  });

  describe('fork workflow approval is judged per workflow (#12995)', () => {
    async function forkApproval(runs: Array<{ workflow_id: number; conclusion: string | null }>, total = runs.length): Promise<boolean> {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [rawPr(8, { isCrossRepository: true })] });
      gh.on('GET', `${API}/actions/runs`, { status: 200, body: { total_count: total, workflow_runs: runs } });
      const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
      return r.world.prs[0].forkWorkflowsApproved;
    }

    it('does not hold on queue-label runs awaiting approval when the same workflows already ran approved', async () => {
      // #12957 at 49521621fa: adding the queue label spawned Issue queue and Benchmark runs in action_required.
      const approved = await forkApproval([
        { workflow_id: 346509151, conclusion: 'action_required' },
        { workflow_id: 305579405, conclusion: 'action_required' },
        { workflow_id: 346509151, conclusion: 'success' },
        { workflow_id: 305579405, conclusion: 'skipped' },
        { workflow_id: 272092502, conclusion: 'success' },
      ]);
      expect(approved).toBe(true);
    });

    it('holds while a workflow has no approved run at the head', async () => {
      const approved = await forkApproval([
        { workflow_id: 346509151, conclusion: 'success' },
        { workflow_id: 272092502, conclusion: 'action_required' },
      ]);
      expect(approved).toBe(false);
    });

    it('reads past the first page of runs for an approved run of the same workflow', async () => {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [rawPr(8, { isCrossRepository: true })] });
      gh.on(
        'GET',
        `${API}/actions/runs`,
        {
          status: 200,
          headers: { link: `<https://api.github.com${API}/actions/runs?page=2>; rel="next"` },
          body: { workflow_runs: [{ workflow_id: 346509151, conclusion: 'action_required' }] },
        },
        { status: 200, body: { workflow_runs: [{ workflow_id: 346509151, conclusion: 'success' }] } },
      );
      const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
      expect(r.world.prs[0].forkWorkflowsApproved).toBe(true);
      expect(gh.calls('GET', `${API}/actions/runs`).map((c) => new URL(c.url).searchParams.get('per_page'))).toEqual(['100', null]);
    });

    it('holds when the head has more runs than the pages read', async () => {
      expect(await forkApproval([{ workflow_id: 346509151, conclusion: 'success' }], 301)).toBe(false);
    });

    it('lets a rate limit through instead of reporting it as awaiting approval', async () => {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [rawPr(8, { isCrossRepository: true })] });
      gh.on('GET', `${API}/actions/runs`, { status: 429, headers: { 'retry-after': '3600' }, body: { message: 'slow down' } });
      await expect(readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR })).rejects.toBeInstanceOf(RateLimitError);
    });

    it('holds when Actions has not run at the head', async () => {
      expect(await forkApproval([])).toBe(false);
    });
  });

  it('reports commits that carry a Grok-Bot-Run trailer', async () => {
    const { gh, client } = harness();
    const head = sha('h5');
    scriptRepo(gh, { prs: [rawPr(5, { commits: { nodes: [{ commit: { oid: head, message: 'fix: y\n\nGrok-Bot-Run: run-3', committedDate: '2026-12-01T08:00:00Z' } }] } })] });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.grokCommits).toEqual([{ pr: 5, sha: head, run: 'run-3' }]);
    expect(r.world.prs[0].grokCommits).toEqual([{ sha: head, at: Date.parse('2026-12-01T08:00:00Z'), grokRun: 'run-3', finding: null }]);
  });

  it('lists staging refs under queue-build/ alongside queue refs, for the sweep', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0002', sha: 'a' }], stagingRefs: [{ name: 'queue-build/main/b-0001', sha: 'b' }] });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.queueRefs.map((q) => q.name)).toEqual(['queue/main/b-0002', 'queue-build/main/b-0001']);
  });
  it('pages check contexts past the first 100, so CLA and Review posted beyond page one are read', async () => {
    // ifc-lite heads carry 120-180 check contexts (live, 2026-12-01).
    const { gh, client } = harness();
    const pr = rawPr(5);
    const contexts = headCommit(pr).statusCheckRollup?.contexts;
    if (!contexts) throw new Error('fixture');
    contexts.pageInfo = { hasNextPage: true, endCursor: 'c1' };
    contexts.nodes = [{ __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'SKIPPED' }];
    scriptRepo(gh, {
      prs: [pr],
      contextPages: {
        c1: {
          pageInfo: { hasNextPage: true, endCursor: 'c2' },
          nodes: [
            { __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'SUCCESS' },
            { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS' },
          ],
        },
        c2: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ __typename: 'CheckRun', name: 'Review posted', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
      },
    });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    const s = r.world.prs[0];
    expect(s.checks).toMatchObject({ CLA: 'success', 'PR review signal': 'success', 'Review posted': 'success' });
    expect(s.reviewPostedAtHead).toBe(true);
    const pages = gh.calls('POST', '/graphql').filter((c) => (c.body as { query: string }).query.includes('QueueContexts'));
    expect(pages.map((c) => (c.body as { variables: Record<string, unknown> }).variables)).toEqual([
      { owner: REPO.owner, name: REPO.repo, oid: pr.headRefOid, after: 'c1' },
      { owner: REPO.owner, name: REPO.repo, oid: pr.headRefOid, after: 'c2' },
    ]);
  });

  it('a head whose contexts cannot be paged keeps unread checks missing (fail closed)', async () => {
    const { gh, client } = harness();
    const pr = rawPr(5);
    const contexts = headCommit(pr).statusCheckRollup?.contexts;
    if (!contexts) throw new Error('fixture');
    contexts.pageInfo = { hasNextPage: true, endCursor: 'gone' };
    contexts.nodes = [{ __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'SUCCESS' }];
    scriptRepo(gh, { prs: [pr] });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.prs[0].checks['PR review signal']).toBeUndefined();
    expect(r.world.prs[0].checksIncomplete).toBe(true);
  });

  // A green CLA on page one must not pass while a red CLA sits on a page never read.
  const capped: Record<string, RawContexts> = {};
  for (let i = 0; i < MAX_CONTEXT_PAGES; i++) {
    capped[`c${i + 1}`] = { pageInfo: { hasNextPage: true, endCursor: `c${i + 2}` }, nodes: [{ __typename: 'CheckRun', name: `Lane ${i}`, status: 'COMPLETED', conclusion: 'SUCCESS' }] };
  }
  for (const [name, pages] of [
    ['the continuation page is unreadable', {}],
    ['the page cap stops paging first', capped],
  ] as Array<[string, Record<string, RawContexts>]>) {
    it(`blocks the PR when ${name}, though every required check read so far is green`, async () => {
      const { gh, client } = harness();
      const pr = rawPr(5);
      const contexts = headCommit(pr).statusCheckRollup?.contexts;
      if (!contexts) throw new Error('fixture');
      contexts.pageInfo = { hasNextPage: true, endCursor: 'c1' };
      // Page one: every required PR check green. The red duplicate CLA is on a page never read.
      contexts.nodes = POLICY.readiness.requiredPrChecks.map((n) => ({ __typename: 'CheckRun' as const, name: n, status: 'COMPLETED', conclusion: 'SUCCESS' }));
      contexts.nodes.push({ __typename: 'CheckRun', name: 'Review posted', status: 'COMPLETED', conclusion: 'SUCCESS' });
      scriptRepo(gh, { prs: [pr], contextPages: pages });
      const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
      const s = r.world.prs[0];
      expect(s.checks.CLA).toBe('success');
      expect(s.checksIncomplete).toBe(true);
      expect(readiness(s, POLICY)).toMatchObject({ ready: false, rule: 'required-check', pending: true });
    });
  }

  it('batches context follow-up pages across ready PRs and does not ask for held or draft cursors', async () => {
    // 12 ready heads need one more page each. Five `queue:hold` and two drafts also report hasNextPage.
    // Per-PR paging would be 19 QueueContexts calls; ten heads share a query, so this is 10 + 2.
    const { gh, client } = harness();
    const ready = Array.from({ length: 12 }, (_, i) => {
      const pr = rawPr(i + 1);
      armNextPage(pr, `ready-${i + 1}`);
      return pr;
    });
    const held = Array.from({ length: 5 }, (_, i) => {
      const n = 13 + i;
      const pr = rawPr(n, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] } });
      armNextPage(pr, `hold-${n}`);
      return pr;
    });
    const drafts = Array.from({ length: 2 }, (_, i) => {
      const n = 18 + i;
      const pr = rawPr(n, { isDraft: true });
      armNextPage(pr, `draft-${n}`);
      return pr;
    });
    const contextPages: Record<string, RawContexts> = {};
    for (let i = 1; i <= 12; i++) contextPages[`ready-${i}`] = finalContextPage();
    scriptRepo(gh, { prs: [...ready, ...held, ...drafts], contextPages });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    const finished = r.world.prs.filter((p) => p.number <= 12);
    expect(finished).toHaveLength(12);
    expect(finished.every((p) => p.checksIncomplete === false && p.reviewPostedAtHead)).toBe(true);
    const queries = contextQueries(gh);
    expect(queries.length).toBeLessThanOrEqual(2);
    expect(queries.every((c) => (c.body as { query: string }).query.includes('QueueContextsBatch'))).toBe(true);
    expect(r.requests).toBeLessThanOrEqual(15);
    expect(contextCursors(gh)).toEqual(Array.from({ length: 12 }, (_, i) => `ready-${i + 1}`));
  });

  it('still fetches context pages for a held PR that is in an active batch', async () => {
    const { gh, client } = harness();
    const held = rawPr(4, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] } });
    const parked = rawPr(8, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] } });
    armNextPage(held, 'batch-held');
    armNextPage(parked, 'parked');
    scriptRepo(gh, { prs: [held, parked], contextPages: { 'batch-held': finalContextPage() } });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'building',
      entries: [{ pr: 4, headSha: held.headRefOid, tree: null, merged: false }],
      refSha: null, createdAt: NOW, testingSince: null, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const inBatch = r.world.prs.find((p) => p.number === 4);
    const outside = r.world.prs.find((p) => p.number === 8);
    expect(inBatch).toMatchObject({ checksIncomplete: false, reviewPostedAtHead: true });
    expect(outside?.checksIncomplete).toBe(true);
    expect(contextCursors(gh)).toEqual(['batch-held']);
  });

  it('skips context paging for a non-base PR outside active batches', async () => {
    const { gh, client } = harness();
    const wrongBase = rawPr(6, { baseRefName: 'feature/other' });
    armNextPage(wrongBase, 'wrong-base');
    scriptRepo(gh, { prs: [rawPr(5), wrongBase] });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    const mapped = r.world.prs.find((p) => p.number === 6);
    expect(mapped).toMatchObject({ baseRef: 'feature/other', checksIncomplete: true });
    expect(contextCursors(gh)).toEqual([]);
  });

  it('keeps one head fail-closed when its row in a context batch is missing', async () => {
    const { gh, client } = harness();
    const first = rawPr(1);
    const second = rawPr(2);
    armNextPage(first, 'keep');
    armNextPage(second, 'drop');
    scriptRepo(gh, { prs: [first, second], contextPages: { keep: finalContextPage() } });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.prs.map((p) => [p.number, p.checksIncomplete, p.reviewPostedAtHead])).toEqual([
      [1, false, true],
      [2, true, false],
    ]);
    const queries = contextQueries(gh);
    expect(queries).toHaveLength(1);
    expect((queries[0].body as { query: string }).query).toContain('query QueueContextsBatch');
    expect(contextCursors(gh)).toEqual(['keep', 'drop']);
  });

  it('pages two follow-up rounds for two PRs in two batched queries', async () => {
    const { gh, client } = harness();
    const a = rawPr(1);
    const b = rawPr(2);
    armNextPage(a, 'a1');
    armNextPage(b, 'b1');
    const next = (endCursor: string): RawContexts => ({
      pageInfo: { hasNextPage: true, endCursor },
      nodes: [{ __typename: 'CheckRun', name: 'Lane', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    });
    scriptRepo(gh, {
      prs: [a, b],
      contextPages: { a1: next('a2'), b1: next('b2'), a2: finalContextPage(), b2: finalContextPage() },
    });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.prs.every((p) => p.checksIncomplete === false && p.reviewPostedAtHead)).toBe(true);
    const queries = contextQueries(gh);
    expect(queries).toHaveLength(2);
    expect(queries.every((c) => (c.body as { query: string }).query.includes('QueueContextsBatch'))).toBe(true);
    expect(contextCursors(gh)).toEqual(['a1', 'b1', 'a2', 'b2']);
  });

  // #13643: job pages of 30 (GitHub 502s at 100), and never a pass on an incomplete job list.
  describe('runs with more jobs than one page', () => {
    /** The page size `readJobs` must ask for: GitHub answered 502 at 100 (b-0948). Pinned here, not imported. */
    const JOB_PAGE_SIZE = 30;
    const testingBatch = (n = 1) => {
      const memory = emptyMemory();
      for (let i = 1; i <= n; i++) {
        memory.batches.push({
          id: `b-000${i}`, ref: `queue/main/b-000${i}`, baseSha: MAIN_SHA, status: 'testing',
          entries: [{ pr: 4 + i, headSha: sha(`h${4 + i}`), tree: sha('t'), merged: false }],
          refSha: sha(`tip${i}`), createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
        });
      }
      return memory;
    };
    const green = (i: number) => ({ name: `Lane ${i}`, status: 'completed', conclusion: 'success' });
    const greens = (n: number) => Array.from({ length: n }, (_, i) => green(i));
    const pageOf = (req: RecordedRequest) => Number(new URL(req.url).searchParams.get('page'));
    const sizeOf = (req: RecordedRequest) => Number(new URL(req.url).searchParams.get('per_page'));
    const JOBS = `${API}/actions/runs/31/attempts/1/jobs`;
    /** Serves page `p` of `listAt(p)` at the requested size, reporting `total` as total_count (`null` leaves it out). */
    const servePaged = (gh: FakeGitHub, listAt: (page: number) => unknown[], total: (list: unknown[]) => number | null = (l) => l.length, path: string | RegExp = JOBS) =>
      gh.on('GET', path, (req: RecordedRequest) => {
        const list = listAt(pageOf(req));
        const from = (pageOf(req) - 1) * sizeOf(req);
        const jobs = list.slice(from, from + sizeOf(req));
        const count = total(list);
        return { status: 200, body: count === null ? { jobs } : { total_count: count, jobs } };
      });
    const serveJobs = (gh: FakeGitHub, all: unknown[], total: number | null = all.length, path: string | RegExp = JOBS) =>
      servePaged(gh, () => all, () => total, path);
    /** One completed run per testing batch tip: run 30 + n on `tip<n>`. */
    const serveStackedRuns = (gh: FakeGitHub, memory: ReturnType<typeof testingBatch>) =>
      gh.on('GET', `${API}/actions/runs`, (req: RecordedRequest) => {
        const i = memory.batches.findIndex((b) => b.refSha === new URL(req.url).searchParams.get('head_sha')) + 1;
        return { status: 200, body: { workflow_runs: [{ id: 30 + i, head_sha: sha(`tip${i}`), head_branch: `queue/main/b-000${i}`, run_attempt: 1, status: 'completed' }] } };
      });
    const setup = () => {
      const h = harness();
      scriptRepo(h.gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: sha('tip1') }] });
      h.gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 31, head_sha: sha('tip1'), head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'completed' }] } });
      return h;
    };

    // #13701: GitHub can 502 on every retry; the run then reads as unreadable, and the tick still plans.
    it.each([
      ['fails', { status: 502, body: { message: 'Bad Gateway' } }],
      ['gets no answer', new TypeError('fetch failed')],
    ] as const)('reads a run as unreadable when its job page %s on every retry', async (_, response) => {
      const { gh, client } = setup();
      gh.on('GET', JOBS, response);
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs).toEqual([expect.objectContaining({ runId: 31, status: 'in_progress', jobs: [], unreadable: true })]);
    });

    /** Two testing tips; tip1's run listing answers `failure`, tip2's lists one green run. */
    const failTip1Listing = (failure: FakeResponse) => {
      const h = harness();
      const memory = testingBatch(2);
      scriptRepo(h.gh, { queueRefs: memory.batches.map((b) => ({ name: b.ref, sha: b.refSha ?? '' })) });
      h.gh.on('GET', `${API}/actions/runs`, (req: RecordedRequest) =>
        new URL(req.url).searchParams.get('head_sha') === sha('tip1')
          ? failure
          : { status: 200, body: { workflow_runs: [{ id: 32, head_sha: sha('tip2'), head_branch: 'queue/main/b-0002', run_attempt: 1, status: 'completed' }] } });
      serveJobs(h.gh, greens(2), 2, `${API}/actions/runs/32/attempts/1/jobs`);
      return { ...h, read: () => readWorld({ client: h.client, repo: REPO, memory, now: NOW, cursor: CURSOR }) };
    };

    it.each([500, 502])('marks a tip unreadable when its run listing answers %i on every retry, and still reads the next tip (#13701)', async (status) => {
      const r = await failTip1Listing({ status, body: { message: 'Server Error' } }).read();
      expect(r.world.runs.map((run) => [run.runId, run.headSha, run.unreadable === true])).toEqual([[0, sha('tip1'), true], [32, sha('tip2'), false]]);
      expect(evaluateRuns(sha('tip1'), r.world.runs, POLICY.queueRef.requiredChecks)).toEqual({ state: 'pending' });
    });

    it('still aborts on a 403 or a rate limit on the run listing (#13701)', async () => {
      await expect(failTip1Listing({ status: 403, body: { message: 'Resource not accessible by integration' } }).read()).rejects.toBeInstanceOf(GitHubApiError);
      const limited = failTip1Listing({ status: 429, headers: { 'retry-after': '3600' }, body: { message: 'slow down' } });
      await expect(limited.read()).rejects.toBeInstanceOf(RateLimitError);
    });

    it('still aborts on an error that is not GitHub being unavailable (#13701)', async () => {
      const { gh, client } = setup();
      gh.on('GET', JOBS, { status: 403, body: { message: 'Resource not accessible by integration' } });
      await expect(readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR })).rejects.toThrow(/403|not accessible/);
    });

    // Production batch b-0948 (run 49275032567, attempt 2): GitHub answered 502 at per_page=100 and 200 at 30.
    it('reads every page of an 88-job attempt, so a red required job on the last page fails the batch', async () => {
      const { gh, client } = setup();
      const all = [
        ...greens(87),
        { id: 902, name: POLICY.queueRef.requiredChecks[0], status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] },
      ];
      serveJobs(gh, all);
      gh.on('GET', `${API}/actions/jobs/902/logs`, { status: 200, body: 'boom' });
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0].jobs).toHaveLength(88);
      expect(r.world.runs[0].jobs[87]).toMatchObject({ name: POLICY.queueRef.requiredChecks[0], conclusion: 'failure' });
      const calls = gh.calls('GET', JOBS);
      expect(calls.map(pageOf)).toEqual([1, 2, 3]);
      expect(calls.every((c) => sizeOf(c) === JOB_PAGE_SIZE)).toBe(true);
    });

    it('stops at total_count when the last page is exactly full', async () => {
      const { gh, client } = setup();
      serveJobs(gh, greens(60));
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0].jobs).toHaveLength(60);
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2]);
    });

    it('without total_count, an exactly full last page is confirmed by the empty page after it', async () => {
      const { gh, client } = setup();
      serveJobs(gh, greens(60), null);
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0].jobs).toHaveLength(60);
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2, 3]);
    });

    it('reads exactly the cap, at least 500 jobs, when the run fills every page', async () => {
      expect(JOB_PAGE_SIZE * MAX_JOB_PAGES).toBeGreaterThanOrEqual(500);
      const { gh, client } = setup();
      serveJobs(gh, greens(JOB_PAGE_SIZE * MAX_JOB_PAGES));
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0].jobs).toHaveLength(JOB_PAGE_SIZE * MAX_JOB_PAGES);
      expect(gh.calls('GET', JOBS)).toHaveLength(MAX_JOB_PAGES);
    });

    it('four stacked 88-job batches cost 16 requests a tick: one run listing and three job pages each', async () => {
      const { gh, client } = harness();
      const memory = testingBatch(4);
      serveStackedRuns(gh, memory);
      serveJobs(gh, greens(88), undefined, /\/actions\/runs\/3\d\/attempts\/1\/jobs$/);
      const runs = await readRuns(client, API, memory, POLICY.queueRef.requiredChecks);
      expect(runs.map((r) => r.jobs.length)).toEqual([88, 88, 88, 88]);
      expect(gh.apiRequests).toHaveLength(16);
    });

    it('a tick that runs short of request budget while reading jobs goes pending instead of throwing (#13654)', async () => {
      const FULL = JOB_PAGE_SIZE * MAX_JOB_PAGES;
      const { gh, client } = harness({ requestBudget: 60 });
      const memory = testingBatch(4);
      scriptRepo(gh, { queueRefs: memory.batches.map((b, i) => ({ name: b.ref, sha: sha(`tip${i + 1}`) })) });
      serveStackedRuns(gh, memory);
      // Every run fills all 17 pages; run 31 holds a red job whose log would cost another request.
      const red = { id: 931, name: 'Docs 1', status: 'completed', conclusion: 'failure' };
      serveJobs(gh, [red, ...greens(FULL - 1)], undefined, `${API}/actions/runs/31/attempts/1/jobs`);
      serveJobs(gh, greens(FULL), undefined, /\/actions\/runs\/3[234]\/attempts\/1\/jobs$/);
      gh.on('GET', `${API}/actions/jobs/931/logs`, { status: 200, body: 'boom' });
      const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
      // Run 31 is read in full, and its red job's log still fits: upper tips' pages stop short of the log reads.
      // Run 32 is cut short (unreadable, pending) and the tips past it are not listed: unreadable too (#13708 review).
      expect(r.world.runs.map((run) => [run.runId, run.unreadable === true, run.jobs.length])).toEqual([
        [31, false, FULL],
        [32, true, 0],
        [0, true, 0],
        [0, true, 0],
      ]);
      expect(evaluateRuns(sha('tip3'), r.world.runs, POLICY.queueRef.requiredChecks)).toEqual({ state: 'pending' });
      expect(r.world.runs[0].jobs[0].logExcerpt).toBe('boom');
      expect(evaluateRuns(sha('tip2'), r.world.runs, POLICY.queueRef.requiredChecks)).toEqual({ state: 'pending' });
      // The switches are still read, and the action reserve is left.
      expect(gh.calls('GET', `${API}/actions/variables/QUEUE_ENABLED`)).toHaveLength(1);
      expect(client.remainingBudget).toBeGreaterThanOrEqual(QUEUE_ACTION_REQUEST_RESERVE);
    });

    it('a tick short of budget still plans, so a tip held pending past batch_timeout_min is rebuilt (#13654)', async () => {
      const FULL = JOB_PAGE_SIZE * MAX_JOB_PAGES;
      const { gh, client } = harness({ requestBudget: 40 });
      const memory = testingBatch(1);
      const b = memory.batches[0];
      b.testingSince = NOW - (POLICY.queueRef.batchTimeoutMin + 1) * 60_000;
      scriptRepo(gh, {
        prs: [rawPr(5, { headRefOid: b.entries[0].headSha })],
        queueRefs: [{ name: b.ref, sha: sha('tip1') }],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      // Two runs on the tip, every job page full: more than the budget can read.
      const runOn = (id: number) => ({ id, head_sha: sha('tip1'), head_branch: b.ref, run_attempt: 1, status: 'completed' });
      gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [runOn(31), runOn(41)] } });
      serveJobs(gh, greens(FULL), undefined, /\/actions\/runs\/[34]1\/attempts\/1\/jobs$/);
      // Guards #13670's reader fix: without it readWorld threw BudgetExceededError here.
      const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
      expect(r.world.runs.some((run) => run.unreadable === true)).toBe(true);
      expect(evaluateRuns(sha('tip1'), r.world.runs, POLICY.queueRef.requiredChecks)).toEqual({ state: 'pending' });
      const actions = step(r.world).actions;
      expect(actions).toContainEqual(expect.objectContaining({ kind: 'alert', text: expect.stringContaining(`${b.ref} timed out`) }));
      expect(actions.map((a) => a.kind)).toContain('deleteRef');
    });

    // #13654: `failed` failed jobs on one run, whose only page is sent maxSendsPerGet (`retries + 2`) times.
    const failedAfterResends = async (budget: number, retries: number, failed: number) => {
      const auth = { kind: 'app' as const, appId: '42', privateKeyPem: testAppKeyPem(), installationId: 77 };
      const { gh, client } = harness({ requestBudget: budget, maxRetries: retries, auth });
      const token = { status: 201, body: { token: 'tok', expires_at: '2026-12-01T13:00:00Z' } };
      gh.on('POST', '/app/installations/77/access_tokens', token, token);
      const memory = testingBatch(1);
      serveStackedRuns(gh, memory);
      const reds = Array.from({ length: failed }, (_, i) => ({ id: 931 + i, name: `Build ${i}`, status: 'completed', conclusion: 'failure' }));
      const page = { total_count: failed + 1, jobs: [green(0), ...reds] };
      const bad = { status: 502, body: { message: 'Bad Gateway' } };
      // The client's worst case for one GET: every retry on a 502, then a 401 and a resend with a fresh token.
      const rejected = { status: 401, body: { message: 'Bad credentials' } };
      gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, ...Array(retries).fill(bad), rejected, { status: 200, body: page });
      gh.on('GET', /\/actions\/jobs\/93\d\/logs$/, { status: 200, body: 'boom' });
      const runs = await readRuns(client, API, memory, POLICY.queueRef.requiredChecks);
      return { runs, logReads: gh.calls('GET', /\/actions\/jobs\/93\d\/logs$/).length, remaining: client.remainingBudget };
    };

    it.each([3, 7])('a page that spends all %i retries never leaves too few requests for the failed jobs logs (#13654)', async (retries) => {
      for (let budget = 12; budget <= 40; budget++) {
        const { runs, logReads, remaining } = await failedAfterResends(budget, retries, 3);
        const settled = runs.length === 0 || runs[0].unreadable === true || logReads === 3;
        expect({ budget, settled }).toEqual({ budget, settled: true });
        expect(remaining).toBeGreaterThanOrEqual(QUEUE_ACTION_REQUEST_RESERVE);
      }
    });

    it('a short page while total_count says jobs remain is not complete: in progress, no jobs', async () => {
      const { gh, client } = setup();
      // Page 2 comes back with 20 of 30 jobs while total_count still says 88.
      serveJobs(gh, greens(50), 88);
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [] });
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2]);
    });

    it("an unreadable newer run keeps the tip pending: an older run's green required jobs do not stand in (#13643)", async () => {
      const { gh, client } = harness();
      scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: sha('tip1') }] });
      const listed = (id: number) => ({ id, head_sha: sha('tip1'), head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'completed' });
      gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [listed(30), listed(31)] } });
      const required = POLICY.queueRef.requiredChecks;
      // Run 30: every required job green.
      serveJobs(gh, required.map((name) => ({ name, status: 'completed', conclusion: 'success' })), undefined, `${API}/actions/runs/30/attempts/1/jobs`);
      // Run 31: page 1 holds a red required job; page 2 is short while total_count says 88.
      const red = { id: 931, name: required[0], status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] };
      serveJobs(gh, [red, ...greens(49)], 88, `${API}/actions/runs/31/attempts/1/jobs`);
      gh.on('GET', `${API}/actions/jobs/931/logs`, { status: 200, body: 'boom' });
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs.find((run) => run.runId === 31)).toMatchObject({ unreadable: true, jobs: [] });
      expect(evaluateRuns(sha('tip1'), r.world.runs, required)).toEqual({ state: 'pending' });
    });

    /** 60 jobs, the last one red. After page 1 it swaps places with job 29: page 2 repeats job 29 and the red job is never read. */
    const reorderedAfterPageOne = (() => {
      const before = [...Array.from({ length: 59 }, (_, i) => ({ ...green(i), id: 1000 + i })), { id: 999, name: POLICY.queueRef.requiredChecks[0], status: 'completed', conclusion: 'failure' }];
      const after = [...before];
      [after[29], after[59]] = [after[59], after[29]];
      return (page: number) => (page === 1 ? before : after);
    })();

    it('a job repeated across pages means the list reordered: not evaluated', async () => {
      const { gh, client } = setup();
      servePaged(gh, reorderedAfterPageOne);
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [], unreadable: true });
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2, 1, 2]);
    });

    it('without total_count, a job repeated across pages is not evaluated either, though the next page is short (#13643)', async () => {
      const { gh, client } = setup();
      servePaged(gh, reorderedAfterPageOne, () => null);
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [], unreadable: true });
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2, 1, 2]);
    });

    it('a total_count that is not a count is not trusted: null on page one is read again, then not evaluated (#13643)', async () => {
      const { gh, client } = setup();
      gh.on('GET', JOBS, { status: 200, body: { total_count: null, jobs: greens(30) } });
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [], unreadable: true });
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 1]);
    });

    it('more jobs than total_count says is read again, then not evaluated: the total lags the list (#13643)', async () => {
      const { gh, client } = setup();
      serveJobs(gh, greens(40), 35);
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [], unreadable: true });
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2, 1, 2]);
    });

    it('a total_count that changes between pages is not complete: in progress, no jobs', async () => {
      const { gh, client } = setup();
      const all = greens(88);
      // After page 1 a job drops out: page 2 starts one job later, and job 30 is never read.
      servePaged(gh, (page) => (page === 1 ? all : [...all.slice(0, 5), ...all.slice(6)]));
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [] });
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2, 1, 2]);
    });

    it('a list that moved during one read is read once more, and counts when the second read holds still', async () => {
      const { gh, client } = setup();
      const all = greens(88);
      let calls = 0;
      // Only the second request (page 2 of the first read) sees a job dropped.
      servePaged(gh, () => (++calls === 2 ? [...all.slice(0, 5), ...all.slice(6)] : all));
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0].jobs).toHaveLength(88);
      expect(gh.calls('GET', JOBS).map(pageOf)).toEqual([1, 2, 1, 2, 3]);
    });

    it('a run longer than the page cap is not evaluated, and costs one request when total_count says so', async () => {
      const { gh, client } = setup();
      serveJobs(gh, greens(JOB_PAGE_SIZE * MAX_JOB_PAGES + 1));
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [] });
      expect(gh.calls('GET', JOBS)).toHaveLength(1);
    });

    it('without total_count, a run that fills every page is not evaluated', async () => {
      const { gh, client } = setup();
      serveJobs(gh, greens(JOB_PAGE_SIZE * MAX_JOB_PAGES + 1), null);
      const r = await readWorld({ client, repo: REPO, memory: testingBatch(), now: NOW, cursor: CURSOR });
      expect(r.world.runs[0]).toMatchObject({ status: 'in_progress', jobs: [] });
      expect(gh.calls('GET', JOBS)).toHaveLength(MAX_JOB_PAGES);
    });
  });

  it('spends log excerpts on failed required jobs before other failed jobs', async () => {
    const { gh, client } = harness();
    const tip = sha('tip1');
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: tip }] });
    gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 31, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'completed' }] } });
    const other = (id: number) => ({ id, name: `Docs ${id}`, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] });
    gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [other(1), other(2), other(3), { id: 904, name: 'Viewer tests (shard 0)', status: 'completed', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] },
    });
    for (const id of [1, 2, 3, 904]) gh.on('GET', `${API}/actions/jobs/${id}/logs`, { status: 200, body: `log ${id}` });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
      entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t'), merged: false }],
      refSha: tip, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const jobs = r.world.runs[0].jobs;
    expect(jobs.find((j) => j.name === 'Viewer tests (shard 0)')?.logExcerpt).toBe('log 904');
    expect(jobs.filter((j) => j.logExcerpt !== undefined)).toHaveLength(3);
    expect(jobs.find((j) => j.name === 'Docs 3')?.logExcerpt).toBeUndefined();
    // Unread for lack of allowance is recorded, so classify() never blames the PR on it.
    expect(jobs.find((j) => j.name === 'Docs 3')?.logError).toEqual({ stage: 'not-read', status: null });
  });

  it('ranks excerpts across every run on the tip: advisory failures in an earlier run never use up the allowance before a later run\'s required job', async () => {
    const { gh, client } = harness();
    const tip = sha('tip1');
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: tip }] });
    gh.on('GET', `${API}/actions/runs`, {
      status: 200,
      body: { workflow_runs: [31, 32].map((id) => ({ id, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'completed' })) },
    });
    const failed = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] });
    gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, { status: 200, body: { jobs: [failed(1, 'Docs 1'), failed(2, 'Docs 2'), failed(3, 'Docs 3')] } });
    gh.on('GET', `${API}/actions/runs/32/attempts/1/jobs`, { status: 200, body: { jobs: [failed(904, 'Viewer tests (shard 0)')] } });
    for (const id of [1, 2, 3, 904]) gh.on('GET', `${API}/actions/jobs/${id}/logs`, { status: 200, body: `log ${id}` });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
      entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t'), merged: false }],
      refSha: tip, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const read = r.world.runs.flatMap((run) => run.jobs).filter((j) => j.logExcerpt !== undefined).map((j) => [j.name, j.logExcerpt]);
    expect(read).toEqual([
      ['Docs 1', 'log 1'],
      ['Docs 2', 'log 2'],
      ['Viewer tests (shard 0)', 'log 904'],
    ]);
    expect(r.world.runs[0].jobs.find((j) => j.name === 'Docs 3')?.logError).toEqual({ stage: 'not-read', status: null });
  });

  it('spends the next excerpts on failed fail-fast jobs (queue_ref.fail_fast_jobs), before any other failed job', async () => {
    const { gh, client } = harness();
    const tip = sha('tip1');
    // The committed policy, with fail fast on whether or not it already sets the key.
    const withFailFast = POLICY.queueRef.failFastJobs.length > 0
      ? POLICY_TEXT
      : POLICY_TEXT.replace('  batch_timeout_min: 90\n', `  batch_timeout_min: 90\n  fail_fast_jobs: ${JSON.stringify(FAIL_FAST_JOBS)}\n`);
    expect(withFailFast).toContain('fail_fast_jobs');
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: tip }], policy: { status: 200, body: withFailFast } });
    gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 31, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'in_progress' }] } });
    const failed = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] });
    gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [failed(1, 'Docs 1'), failed(2, 'Docs 2'), failed(3, 'Docs 3'), failed(905, 'Perf ratchet ceilings'), failed(906, 'Node tests (shard 2/4)')] },
    });
    for (const id of [1, 2, 3, 905, 906]) gh.on('GET', `${API}/actions/jobs/${id}/logs`, { status: 200, body: `log ${id}` });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
      entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t'), merged: false }],
      refSha: tip, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const read = r.world.runs[0].jobs.filter((j) => j.logExcerpt !== undefined).map((j) => [j.name, j.logExcerpt]);
    expect(read).toEqual([
      ['Docs 1', 'log 1'],
      ['Perf ratchet ceilings', 'log 905'],
      ['Node tests (shard 2/4)', 'log 906'],
    ]);
  });

  it('deprioritizes fail-fast jobs already in earlyChecked so a fourth failed fail-fast job is read on the next tick', async () => {
    const { gh, client } = harness();
    const tip = sha('tip1');
    const withFailFast = POLICY.queueRef.failFastJobs.length > 0
      ? POLICY_TEXT
      : POLICY_TEXT.replace('  batch_timeout_min: 90\n', `  batch_timeout_min: 90\n  fail_fast_jobs: ${JSON.stringify(FAIL_FAST_JOBS)}\n`);
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: tip }], policy: { status: 200, body: withFailFast } });
    gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 31, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'in_progress' }] } });
    const failed = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] });
    gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [failed(1, 'Node guards'), failed(2, 'Typecheck'), failed(3, 'Lint'), failed(905, 'Perf ratchet ceilings')] },
    });
    for (const id of [1, 2, 3, 905]) gh.on('GET', `${API}/actions/jobs/${id}/logs`, { status: 200, body: `log ${id}` });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
      entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t'), merged: false }],
      refSha: tip, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
      earlyChecked: { '31#1': ['Node guards', 'Typecheck', 'Lint'] },
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const jobs = r.world.runs[0].jobs;
    const read = jobs.filter((j) => j.logExcerpt !== undefined).map((j) => [j.name, j.logExcerpt]);
    expect(read).toEqual([
      ['Node guards', 'log 1'],
      ['Typecheck', 'log 2'],
      ['Perf ratchet ceilings', 'log 905'],
    ]);
    expect(jobs.find((j) => j.name === 'Lint')?.logError).toEqual({ stage: 'not-read', status: null });
  });

  it("spends log excerpts on the bottom batch's failed fail-fast job before an upper stacked batch's failed required jobs", async () => {
    const { gh, client } = harness();
    const tip1 = sha('tip1');
    const tip2 = sha('tip2');
    const withFailFast = POLICY.queueRef.failFastJobs.length > 0
      ? POLICY_TEXT
      : POLICY_TEXT.replace('  batch_timeout_min: 90\n', `  batch_timeout_min: 90\n  fail_fast_jobs: ${JSON.stringify(FAIL_FAST_JOBS)}\n`);
    scriptRepo(gh, {
      queueRefs: [
        { name: 'queue/main/b-0001', sha: tip1 },
        { name: 'queue/main/b-0002', sha: tip2 },
      ],
      policy: { status: 200, body: withFailFast },
    });
    gh.on('GET', `${API}/actions/runs`, (req: RecordedRequest) => {
      const headSha = new URL(req.url).searchParams.get('head_sha');
      if (headSha === tip1) {
        return { status: 200, body: { workflow_runs: [{ id: 31, head_sha: tip1, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'in_progress' }] } };
      }
      return { status: 200, body: { workflow_runs: [{ id: 32, head_sha: tip2, head_branch: 'queue/main/b-0002', run_attempt: 1, status: 'completed' }] } };
    });
    const failed = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] });
    const reqNames = POLICY.queueRef.requiredChecks;
    gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [failed(905, 'Perf ratchet ceilings')] },
    });
    gh.on('GET', `${API}/actions/runs/32/attempts/1/jobs`, {
      status: 200,
      body: {
        jobs: [
          failed(11, reqNames[0]),
          failed(12, reqNames[1] ?? reqNames[0]),
          failed(13, reqNames[2] ?? reqNames[0]),
        ],
      },
    });
    for (const id of [11, 12, 13, 905]) gh.on('GET', `${API}/actions/jobs/${id}/logs`, { status: 200, body: `log ${id}` });
    const memory = emptyMemory();
    memory.batches.push(
      {
        id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
        entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t5'), merged: false }],
        refSha: tip1, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
      },
      {
        id: 'b-0002', ref: 'queue/main/b-0002', baseSha: tip1, status: 'testing',
        entries: [{ pr: 6, headSha: sha('h6'), tree: sha('t6'), merged: false }],
        refSha: tip2, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
      },
    );
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const run31 = r.world.runs.find((x) => x.runId === 31);
    const run32 = r.world.runs.find((x) => x.runId === 32);
    expect(run31?.jobs[0]?.logExcerpt).toBe('log 905');
    expect(run32?.jobs.filter((j) => j.logExcerpt !== undefined)).toHaveLength(2);
    expect(run32?.jobs[2]?.logError).toEqual({ stage: 'not-read', status: null });
  });

  it('gives live active fail-fast failures excerpt priority over superseded failures in a completed run', async () => {
    const { gh, client } = harness();
    const tip = sha('tip1');
    const withFailFast = POLICY.queueRef.failFastJobs.length > 0
      ? POLICY_TEXT
      : POLICY_TEXT.replace('  batch_timeout_min: 90\n', `  batch_timeout_min: 90\n  fail_fast_jobs: ${JSON.stringify(FAIL_FAST_JOBS)}\n`);
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: tip }], policy: { status: 200, body: withFailFast } });
    gh.on('GET', `${API}/actions/runs`, {
      status: 200,
      body: {
        workflow_runs: [
          { id: 31, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'completed' },
          { id: 32, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'in_progress' },
        ],
      },
    });
    const failed = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] });
    const passed = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'success' });
    gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [failed(1, 'Node guards'), failed(2, 'Typecheck'), failed(3, 'Lint')] },
    });
    gh.on('GET', `${API}/actions/runs/32/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [passed(11, 'Node guards'), passed(12, 'Typecheck'), passed(13, 'Lint'), failed(905, 'Perf ratchet ceilings')] },
    });
    for (const id of [1, 2, 3, 905]) gh.on('GET', `${API}/actions/jobs/${id}/logs`, { status: 200, body: `log ${id}` });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
      entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t'), merged: false }],
      refSha: tip, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const run31 = r.world.runs.find((x) => x.runId === 31);
    const run32 = r.world.runs.find((x) => x.runId === 32);
    expect(run32?.jobs.find((j) => j.name === 'Perf ratchet ceilings')?.logExcerpt).toBe('log 905');
    expect(run31?.jobs.find((j) => j.name === 'Lint')?.logError).toEqual({ stage: 'not-read', status: null });
  });

  it('demotes superseded required failures in an older completed run below a newer active run fail-fast failure', async () => {
    const { gh, client } = harness();
    const tip = sha('tip1');
    const withFailFast = POLICY.queueRef.failFastJobs.length > 0
      ? POLICY_TEXT
      : POLICY_TEXT.replace('  batch_timeout_min: 90\n', `  batch_timeout_min: 90\n  fail_fast_jobs: ${JSON.stringify(FAIL_FAST_JOBS)}\n`);
    scriptRepo(gh, { queueRefs: [{ name: 'queue/main/b-0001', sha: tip }], policy: { status: 200, body: withFailFast } });
    gh.on('GET', `${API}/actions/runs`, {
      status: 200,
      body: {
        workflow_runs: [
          { id: 31, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'completed' },
          { id: 32, head_sha: tip, head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'in_progress' },
        ],
      },
    });
    const failed = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run', conclusion: 'failure' }] });
    const pending = (id: number, name: string) => ({ id, name, status: 'in_progress', conclusion: null });
    const reqNames = POLICY.queueRef.requiredChecks;
    gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [failed(1, reqNames[0]), failed(2, reqNames[1]), failed(3, reqNames[2])] },
    });
    gh.on('GET', `${API}/actions/runs/32/attempts/1/jobs`, {
      status: 200,
      body: { jobs: [pending(11, reqNames[0]), pending(12, reqNames[1]), pending(13, reqNames[2]), failed(905, 'Perf ratchet ceilings')] },
    });
    for (const id of [1, 2, 3, 905]) gh.on('GET', `${API}/actions/jobs/${id}/logs`, { status: 200, body: `log ${id}` });
    const memory = emptyMemory();
    memory.batches.push({
      id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'testing',
      entries: [{ pr: 5, headSha: sha('h5'), tree: sha('t'), merged: false }],
      refSha: tip, createdAt: NOW, testingSince: NOW, singleton: false, conflict: null,
    });
    const r = await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    const run31 = r.world.runs.find((x) => x.runId === 31);
    const run32 = r.world.runs.find((x) => x.runId === 32);
    expect(run32?.jobs.find((j) => j.name === 'Perf ratchet ceilings')?.logExcerpt).toBe('log 905');
    expect(run31?.jobs.find((j) => j.name === reqNames[2])?.logError).toEqual({ stage: 'not-read', status: null });
  });
});

describe('readWorld with a null connection node (#13700)', () => {
  const read = (client: Parameters<typeof readWorld>[0]['client']) =>
    readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });

  it('skips a null PR node and marks the read incomplete', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [null, rawPr(1)] });
    const r = await read(client);
    expect(r.world.prs.map((p) => p.number)).toEqual([1]);
    expect(r.world.prsIncomplete).toBe(true);
    // The unread PR keeps its cursor record (its caches), but not its head: it may have moved and come back unseen.
    const kept = { sha: sha('h5'), at: NOW - 60_000 };
    const { gh: gh3, client: client3 } = harness();
    scriptRepo(gh3, { prs: [null, rawPr(1)] });
    const r3 = await readWorld({ client: client3, repo: REPO, memory: emptyMemory(), now: NOW, cursor: { ...CURSOR, heads: { '5': kept } } });
    expect(r3.heads?.['5']).toEqual({ ...kept, sha: '' });
    // Read again at the same head: its head time restarts, so no comment from the unseen gap binds to it.
    const { gh: gh4, client: client4 } = harness();
    scriptRepo(gh4, { prs: [rawPr(5)] });
    const later = NOW + 600_000;
    const r4 = await readWorld({ client: client4, repo: REPO, memory: emptyMemory(), now: later, cursor: { ...CURSOR, heads: r3.heads } });
    expect(r4.heads?.['5']).toMatchObject({ sha: rawPr(5).headRefOid, at: later });
    const { gh: gh2, client: client2 } = harness();
    scriptRepo(gh2, { prs: [rawPr(1)] });
    expect((await read(client2)).world.prsIncomplete).toBeUndefined();
  });

  it('holds a PR with a null file node, keeping the readable paths: no REST list replaces them', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { files: { pageInfo: { hasNextPage: false }, nodes: [null, { path: '.github/workflows/x.yml' }] } })] });
    const pr = (await read(client)).world.prs[0];
    expect(pr.changesFiles).toEqual(['.github/workflows/x.yml']);
    expect(gh.calls('GET', `${API}/pulls/1/files`)).toHaveLength(0);
    expect(readiness(pr, POLICY)).toMatchObject({ ready: false, rule: 'read-incomplete', pending: true });
  });

  it('reads a PR with a null label node without failing, and holds it (#13700)', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] } })] });
    const pr = (await read(client)).world.prs[0];
    expect(pr.readIncomplete).toBe(true);
  });

  // Central's cut on #13704: comments carry commands, answers and approvals in order, so a null one stops the tick,
  // as on main, but with a message that names it. Nothing after the read runs, so nothing settles or moves.
  it.each([
    ['PR #1', [comment(11, '/queue hold'), null], [], 'comment 2 of the last 2 on PR #1'],
    ['the control issue', [], [null, comment(10, '/queue pause')], 'comment 1 of the last 2 on control issue #77'],
  ] as const)('stops the tick on a null comment on %s, naming it', async (_, on1, control, where) => {
    const { gh, client } = harness();
    scriptRepo(gh, {
      policy: { status: 200, body: POLICY_TEXT.replace('control_issue: 0', 'control_issue: 77') },
      prs: [rawPr(1, { comments: { nodes: [...on1] } })],
      control: [...control],
    });
    await expect(read(client)).rejects.toThrow(`GitHub returned ${where} unread (null)`);
  });

  // Astra on #13704: a PR read twice (the list and a batch alias) must be checked in every copy.
  const aliasCases: [string, Partial<RawPr>, 'throws' | 'holds'][] = [
    ['a null comment', { comments: { nodes: [null] } }, 'throws'],
    ['a null label', { labels: { nodes: [null, { name: 'queue' }] } }, 'holds'],
    ['a null file', { files: { pageInfo: { hasNextPage: false }, nodes: [null] } }, 'holds'],
  ];
  it.each(aliasCases)('counts %s in the batch alias of a PR the list read in full', async (_, partial, outcome) => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(9)], extras: { 9: rawPr(9, partial) } });
    const memory = emptyMemory();
    memory.batches.push({ id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'building', entries: [{ pr: 9, headSha: rawPr(9).headRefOid, tree: null, merged: false }], refSha: null, createdAt: NOW, testingSince: null, singleton: false, conflict: null });
    const r = readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR });
    if (outcome === 'throws') await expect(r).rejects.toThrow('on PR #9 unread (null)');
    else expect((await r).world.prs.find((p) => p.number === 9)?.readIncomplete).toBe(true);
  });

  it('records a batch PR its alias read as closed, so a partial PR list does not hold its batch (Opus on #13704)', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [null, rawPr(5)], extras: { 9: rawPr(9, { state: 'MERGED' }) } });
    const memory = emptyMemory();
    memory.batches.push({ id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'building', entries: [{ pr: 9, headSha: rawPr(9).headRefOid, tree: null, merged: false }], refSha: null, createdAt: NOW, testingSince: null, singleton: false, conflict: null });
    expect((await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR })).world).toMatchObject({ prsIncomplete: true, closedPrs: [9] });
  });

  it('counts a batch alias returned as null as a partial PR list', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(5)], extras: { 9: null as unknown as RawPr } });
    const memory = emptyMemory();
    memory.batches.push({ id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'building', entries: [{ pr: 9, headSha: rawPr(9).headRefOid, tree: null, merged: false }], refSha: null, createdAt: NOW, testingSince: null, singleton: false, conflict: null });
    expect((await readWorld({ client, repo: REPO, memory, now: NOW, cursor: CURSOR })).world.prsIncomplete).toBe(true);
  });

  it('adds a REST file list to the GraphQL paths, never replacing them (#13704 review)', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { files: { pageInfo: { hasNextPage: true }, nodes: [{ path: '.github/workflows/x.yml' }] } })] });
    gh.on('GET', `${API}/pulls/1/files`, { status: 200, body: [{ filename: 'src/a.ts' }] });
    expect((await read(client)).world.prs[0].changesFiles).toEqual(['.github/workflows/x.yml', 'src/a.ts']);
  });
});
