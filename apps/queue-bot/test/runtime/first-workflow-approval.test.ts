/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { step } from '../../src/core/plan.js';
import { needsWorkflowApproval } from '../../src/core/readiness.js';
import { emptyMemory } from '../../src/core/world.js';
import { readWorld } from '../../src/github/read-world.js';
import { API, REPO, harness } from '../github/fake-github.js';
import { headCommit, rawPr, scriptRepo } from './github-fixture.js';

const now = Date.parse('2026-12-01T12:00:00Z');
const cursor = { since: now - 3600_000, seen: [] };
const activity = {
  ref: 'refs/heads/feat/5', after: rawPr(5).headRefOid,
  activity_type: 'push', timestamp: '2026-12-01T11:29:59Z',
};

function setup(body: unknown, status = 200) {
  const { gh, client } = harness();
  const comment = {
    databaseId: 3, body: '/queue approve-workflows', createdAt: '2026-12-01T11:30:00Z',
    author: { login: 'louistrue', __typename: 'User' },
  };
  const pr = rawPr(5, {
    files: { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/test.yml' }] },
    comments: { nodes: [comment] },
  });
  scriptRepo(gh, { prs: [pr] });
  gh.on('GET', `${API}/activity`, { status, body });
  const read = (next: Parameters<typeof readWorld>[0]['cursor'] = cursor) =>
    readWorld({ client, repo: REPO, memory: emptyMemory(), now, cursor: next });
  return { pr, read, calls: () => gh.calls('GET', `${API}/activity`) };
}

describe('first workflow approval before queue observation (#14273)', () => {
  it.each(['push', 'branch_creation', 'force_push'])('binds once after a verified %s, keeping the cursor time', async activity_type => {
    const { pr, read, calls } = setup([{ ...activity, activity_type }]);
    const { world, heads } = await read();
    expect(world.commands).toMatchObject([{ commentId: 3, prHeadSha: pr.headRefOid }]);
    expect(needsWorkflowApproval(world.prs[0], world.policy)).toBe(false);
    expect(step(world).actions.flatMap(a => a.kind === 'comment' && a.inReplyTo === 3 ? [a.body] : []))
      .toEqual([expect.stringMatching(/^Workflow changes in #5 approved at/)]);
    expect(heads?.['5']).toMatchObject({ at: now, workflowApproval: { commentId: 3, atHeadSha: pr.headRefOid } });
    const next = await read({ ...cursor, heads, seen: [3] });
    expect(next.world.commands).toHaveLength(0);
    expect(needsWorkflowApproval(next.world.prs[0], next.world.policy)).toBe(false);
    expect(calls()).toHaveLength(1);
    expect(Object.fromEntries(new URL(calls()[0].url).searchParams))
      .toMatchObject({ direction: 'desc', ref: activity.ref, per_page: '1' });
  });

  it.each([
    { reason: 'later force push back', body: [{ ...activity, activity_type: 'force_push', timestamp: '2026-12-01T11:40:00Z' }] },
    { reason: 'same second', body: [{ ...activity, timestamp: '2026-12-01T11:30:00Z' }] },
    { reason: 'different branch', body: [{ ...activity, ref: 'refs/heads/other' }] },
    { reason: 'different tip', body: [{ ...activity, after: 'old' }] },
    { reason: 'deleted branch', body: [{ ...activity, activity_type: 'branch_deletion' }] },
    { reason: 'bad date', body: [{ ...activity, timestamp: 'unknown' }] },
    { reason: 'no evidence', body: [] },
    { reason: 'unavailable API', body: {}, status: 404 },
  ])('keeps approval unbound for $reason', async ({ body, status }) => {
    const { world } = await setup(body, status).read();
    expect(world.commands[0].prHeadSha).toBeNull();
    expect(needsWorkflowApproval(world.prs[0], world.policy)).toBe(true);
  });

  it('still requires a check suite and never retroactively approves an already consumed comment', async () => {
    const { pr, calls, read } = setup([activity]);
    expect((await read({ ...cursor, seen: [3] })).world.prs[0].workflowApproval?.atHeadSha).toBe('');
    headCommit(pr).checkSuites = { nodes: [] };
    expect((await read()).world.commands[0].prHeadSha).toBeNull();
    expect(calls()).toHaveLength(0);
  });
});
