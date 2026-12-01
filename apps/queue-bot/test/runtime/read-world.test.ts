/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { emptyMemory } from '../../src/core/world.js';
import { PolicyUnavailableError, readWorld } from '../../src/github/read-world.js';
import { API, REPO, harness, sha } from '../github/fake-github.js';
import { MAIN_SHA, MAIN_TREE_SHA, rawPr, scriptRepo } from './github-fixture.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const CURSOR = { since: NOW - 3_600_000, seen: [] };

function comment(id: number, body: string, login = 'maintainer', at = '2026-12-01T11:30:00Z', typename = 'User') {
  return { databaseId: id, body, createdAt: at, author: { login, __typename: typename } };
}

describe('readWorld', () => {
  it('builds a World for a quiet repo in at most 10 requests', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(5), rawPr(6, { isDraft: true })] });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.base).toEqual({ ref: 'main', sha: MAIN_SHA, tree: MAIN_TREE_SHA });
    expect(r.world.prs.map((p) => [p.number, p.draft])).toEqual([
      [5, false],
      [6, true],
    ]);
    expect(r.world.policy.labels.queue).toEqual(['queue', 'mergify-trial']);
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
    expect(q).toContain('labels: ["queue", "mergify-trial"]');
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

  it('fails safe on switches: unreadable QUEUE_ENABLED is report-only, unreadable kill switch is unknown', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { queueEnabled: { status: 404, body: { message: 'Not Found' } }, killSwitch: { status: 403, body: { message: 'Forbidden' } } });
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR });
    expect(r.world.switches).toEqual({ queueEnabled: false, grokKill: 'unknown' });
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
    const r = await readWorld({ client, repo: REPO, memory: emptyMemory(), now: NOW, cursor: { since: CURSOR.since, seen: [5] } });
    expect(r.world.commands.map((c) => [c.commentId, c.author, c.authorCanWrite, c.grokRun, c.prHeadSha])).toEqual([
      [3, 'maintainer', true, 'r-7', pr.headRefOid],
      [4, 'drive-by', false, null, pr.headRefOid],
    ]);
    // One permission lookup per author per tick.
    expect(gh.calls('GET', `${API}/collaborators/maintainer/permission`)).toHaveLength(1);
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
    gh.on('GET', `${API}/actions/runs/31/jobs`, {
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
});
