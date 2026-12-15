/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Comment windows that GraphQL returns with a null node or that newer comments overran (#13724). */

import { describe, expect, it } from 'vitest';

import { emptyMemory } from '../../src/core/world.js';
import { step } from '../../src/core/plan.js';
import { readWorld } from '../../src/github/read-world.js';
import { advanceCursor, PENDING_MAX } from '../../src/runtime/state.js';
import type { RawComment } from '../../src/github/read-world-query.js';
import { parsePolicy } from '../../src/core/policy.js';
import { needsWorkflowApproval } from '../../src/core/readiness.js';
import { POLICY_TEXT } from '../helpers.js';
import { API, REPO, harness } from '../github/fake-github.js';
import { buildingBatch, rawPr, scriptRepo } from './github-fixture.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
/** The last read that handed its commands over: comments before it were read then. */
const READ_AT = NOW - 600_000;
const CURSOR = { since: NOW - 3_600_000, seen: [], readAt: READ_AT };
const CONTROL = { status: 200, body: POLICY_TEXT.replace('control_issue: 0', 'control_issue: 77') };

const iso = (at: number) => new Date(at).toISOString();
const gql = (id: number, body: string, at = NOW - 60_000, login = 'maintainer'): RawComment => ({ databaseId: id, body, createdAt: iso(at), author: { login, __typename: 'User' } });
const rest = (id: number, body: string, at = NOW - 60_000, type = 'User', login = 'maintainer') => ({ id, body, created_at: iso(at), updated_at: iso(at), user: { login, type } });

function setup(s: Parameters<typeof scriptRepo>[1], restComments: Record<number, unknown[]> = {}) {
  const { gh, client } = harness();
  scriptRepo(gh, s);
  gh.on('GET', `${API}/collaborators/maintainer/permission`, { status: 200, body: { permission: 'write' } });
  for (const [n, body] of Object.entries(restComments)) gh.on('GET', `${API}/issues/${n}/comments`, { status: 200, body });
  const restCalls = (n: number) => gh.calls('GET', `${API}/issues/${n}/comments`);
  return { client, restCalls };
}

const read = (client: Parameters<typeof readWorld>[0]['client'], cursor: Parameters<typeof readWorld>[0]['cursor'] = CURSOR, memory = emptyMemory()) =>
  readWorld({ client, repo: REPO, memory, now: NOW, cursor });

describe('comment windows (#13724)', () => {
  it.each([
    ['PR #1', 1, [gql(11, '/queue hold'), null], []],
    ['the control issue', 77, [], [null, gql(10, '/queue pause')]],
  ] as const)('reads %s by REST from the hour of the last read when its window has a null comment', async (_, n, on1, control) => {
    const { client, restCalls } = setup({ policy: CONTROL, prs: [rawPr(1, { comments: { nodes: [...on1] } })], control: [...control] }, { [n]: [rest(12, '/queue release'), rest(13, 'plain words')] });
    const { world } = await read(client);
    expect(world.commands.map((c) => c.commentId)).toContain(12);
    expect(restCalls(n)).toHaveLength(1);
    expect(new URL(restCalls(n)[0].url).searchParams.get('since')).toBe('2026-12-01T11:00:00.000Z'); // READ_AT is 11:50; a whole hour repeats the URL
  });

  it('reads a window that newer comments overran by REST, so a command pushed out is still handed over', async () => {
    const thirty = Array.from({ length: 30 }, (_, i) => gql(100 + i, `chatter ${i}`, NOW - 30_000 + i));
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: thirty } })] }, { 1: [rest(99, '/queue hold', NOW - 120_000)] });
    expect((await read(client)).world.commands.map((c) => c.commentId)).toEqual([99]);
  });

  it('trusts a window that reaches back past the last read, even with a null in the older part', async () => {
    const nodes = [null, gql(5, 'older', READ_AT - 1), gql(6, '/queue hold')];
    const { client, restCalls } = setup({ prs: [rawPr(1, { comments: { nodes } })] });
    expect((await read(client)).world.commands.map((c) => c.commentId)).toEqual([6]);
    expect(restCalls(1)).toHaveLength(0);
  });

  it('trusts a window that is not full without a REST read', async () => {
    const { client, restCalls } = setup({ prs: [rawPr(1, { comments: { nodes: [gql(6, '/queue hold')] } })] });
    expect((await read(client)).world.commands).toHaveLength(1);
    expect(restCalls(1)).toHaveLength(0);
  });

  it('falls back to `since` for a cursor stored before `readAt` existed', async () => {
    const { client, restCalls } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [] });
    await read(client, { since: CURSOR.since, seen: [] });
    expect(new URL(restCalls(1)[0].url).searchParams.get('since')).toBe(iso(CURSOR.since));
  });

  it('reads a PR by REST when its batch alias has a null comment the list copy does not', async () => {
    const { client, restCalls } = setup({ prs: [rawPr(9)], extras: { 9: rawPr(9, { comments: { nodes: [null] } }) } }, { 9: [rest(12, '/queue hold')] });
    const memory = buildingBatch(9, NOW);
    expect((await read(client, CURSOR, memory)).world.commands.map((c) => c.commentId)).toEqual([12]);
    expect(restCalls(9)).toHaveLength(1);
  });

  it('never takes a REST comment from a bot account as a command', async () => {
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [rest(12, '/queue hold', NOW - 60_000, 'Bot')] });
    expect((await read(client)).world.commands).toEqual([]);
  });

  // A next link left after 10 pages means comments were skipped, however many rows came back (hidden ones are left out).
  const flood = (gh: ReturnType<typeof harness>['gh'], n: number) =>
    gh.on('GET', `${API}/issues/${n}/comments`, { status: 200, body: [rest(1000 + n, '/queue hold')], headers: { link: `<https://api.github.com${API}/issues/${n}/comments?page=2>; rel="next"` } });

  it('stops the tick when the control issue has more pages since the last read than REST reads', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { policy: CONTROL, control: [null] });
    flood(gh, 77);
    await expect(read(client)).rejects.toThrow('#77 has more than 10 pages of comments since the last read');
  });

  it('reads a PR with more pages than REST reads in part, holding its own floor so the skipped comments are read again', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { comments: { nodes: [gql(5, '/queue approve-workflows'), null] } })] });
    gh.on('GET', `${API}/collaborators/maintainer/permission`, { status: 200, body: { permission: 'write' } });
    flood(gh, 1);
    const { world } = await read(client);
    expect(world.prs[0]).toMatchObject({ readIncomplete: true, approvalUnread: true }); // REST did not reach the null
    expect(step(world).deferred).toEqual([1001]); // the approval is refused (not a listed maintainer), not deferred
    expect(await read(client)).toMatchObject({ readAt: NOW - 300_000, floors: { '1': READ_AT } }); // the rest of the repo moves on
    // A null before a comment from 11:50: past the repo's floor (11:55), but not past #1's own (11:40), so #1 goes to REST.
    const nodes = [null, gql(6, 'chatter', NOW - 600_000)];
    for (const [floors, calls] of [[{}, 0], [{ '1': NOW - 1_200_000 }, 1]] as const) {
      const held = setup({ prs: [rawPr(1, { comments: { nodes } })] }, { 1: [] });
      await read(held.client, { ...CURSOR, readAt: NOW - 300_000, floors });
      expect(held.restCalls(1)).toHaveLength(calls);
    }
  });

  it('leaves out a REST comment made after the tick began: its head may postdate the GraphQL read', async () => {
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [rest(12, '/queue hold', NOW), rest(13, '/queue hold', NOW - 1)] });
    expect((await read(client)).world.commands.map((c) => c.commentId)).toEqual([13]);
  });

  it('binds the approval the REST read finds behind a null node', async () => {
    const older = gql(4, '/queue approve-workflows', NOW - 120_000);
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [older, null] } })] }, { 1: [rest(5, '/queue approve-workflows', NOW - 60_000)] });
    const pr = (await read(client)).world.prs[0];
    expect(pr.approvalUnread).toBeUndefined();
    expect(pr.workflowApproval?.commentId).toBe(5);
  });

  describe('a pending command', () => {
    const base = { target: 1, author: 'maintainer', authorCanWrite: true, body: '/queue hold', grokRun: null };
    const pendingRead = async (pending: object[], s: Parameters<typeof scriptRepo>[1], routes: Record<string, { status: number; body?: unknown }> = {}) => {
      const { gh, client } = harness();
      scriptRepo(gh, s);
      gh.on('GET', `${API}/collaborators/maintainer/permission`, { status: 200, body: { permission: 'write' } });
      for (const [path, r] of Object.entries(routes)) gh.on('GET', `${API}${path}`, r);
      const { world, held } = await read(client, { ...CURSOR, pending: pending as never });
      return { commands: world.commands, held, permissionCalls: gh.calls('GET', `${API}/collaborators/maintainer/permission`).length };
    };

    it('is kept as stored, with no request, while its PR is read in part', async () => {
      const held = { ...base, commentId: 12, createdAt: NOW - 3_000_000, body: '/queue release' };
      const r = await pendingRead([held], { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] } })] });
      expect(r.commands).toEqual([{ ...held, prHeadSha: null }]);
      expect(r.permissionCalls).toBe(0);
    });

    it('is read again once it applies: its current body, edit time and author permission, asked once per author', async () => {
      const a = { ...base, commentId: 12, createdAt: NOW - 120_000, authorCanWrite: false };
      const b = { ...base, commentId: 13, createdAt: NOW - 110_000 };
      const edited = { ...gql(12, '/queue status', NOW - 120_000), updatedAt: iso(NOW - 5_000) };
      const r = await pendingRead([a, b], { prs: [rawPr(1, { comments: { nodes: [edited, gql(13, '/queue hold', NOW - 110_000)] } })] });
      expect(r.commands).toMatchObject([{ commentId: 12, body: '/queue status', updatedAt: NOW - 5_000, authorCanWrite: true }, { commentId: 13, body: '/queue hold' }]);
      expect(r.permissionCalls).toBe(1);
    });

    it('is dropped once its comment is no longer a command', async () => {
      const r = await pendingRead([{ ...base, commentId: 12, createdAt: NOW - 120_000 }], { prs: [rawPr(1, { comments: { nodes: [gql(12, 'never mind', NOW - 120_000)] } })] });
      expect(r.commands).toEqual([]);
    });

    it('is dropped when a window that reaches back past it no longer lists it, however old', async () => {
      const deleted = { ...base, commentId: 12, createdAt: NOW - 60_000 };
      const old = { ...base, commentId: 11, createdAt: READ_AT - 3_600_000 }; // before the floor, but the window is not full
      const r = await pendingRead([deleted, old], { prs: [rawPr(1, { comments: { nodes: [gql(13, 'chatter')] } })] });
      expect(r.commands).toEqual([]);
    });

    it('is dropped without a fetch when the REST read since the floor no longer lists it', async () => {
      const r = await pendingRead([{ ...base, commentId: 12, createdAt: NOW - 60_000 }], { prs: [rawPr(1, { comments: { nodes: [null] } })] }, { '/issues/1/comments': { status: 200, body: [] } });
      expect(r.commands).toEqual([]);
    });

    it('stays pending, unapplied, when its comment cannot be fetched', async () => {
      const kept = { ...base, commentId: 10, target: 2, createdAt: NOW - 60_000 };
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [rawPr(1)] });
      gh.on('GET', `${API}/issues/comments/10`, { status: 403, body: { message: 'Forbidden' } });
      const r = await read(client, { ...CURSOR, pending: [kept] });
      expect(r.world.commands).toEqual([]);
      expect(r.held).toEqual([kept]);
    });

    it('is fetched by id when no read reaches back to it: dropped on a 404 or 410, read again otherwise', async () => {
      const gone = { ...base, commentId: 10, target: 2, createdAt: NOW - 60_000 };
      const gone410 = { ...base, commentId: 9, target: 2, createdAt: NOW - 70_000 };
      const kept = { ...base, commentId: 11, target: 2, createdAt: NOW - 50_000 };
      const r = await pendingRead([gone410, gone, kept], { prs: [rawPr(1)] }, {
        '/issues/comments/9': { status: 410, body: { message: 'Gone' } },
        '/issues/comments/10': { status: 404, body: { message: 'Not Found' } },
        '/issues/comments/11': { status: 200, body: rest(11, '/queue hold', NOW - 50_000) },
      });
      expect(r.commands.map((c) => c.commentId)).toEqual([11]);
      expect(r.held).toEqual([]); // dropped, not held
    });
  });

  it.each([
    ['after an approval older than the last read', [gql(5, '/queue approve-workflows', READ_AT - 60_000), null], true],
    ['after a recent approval, and REST lists nothing newer (a hidden comment: the maintainer approves again)', [gql(5, '/queue approve-workflows'), null], true],
    ['before the approval', [null, gql(5, '/queue approve-workflows')], false],
  ] as const)('flags the approval unread for a null comment %s only when nothing accounts for it', async (_, nodes, unread) => {
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [...nodes] } })] }, { 1: [] });
    expect((await read(client)).world.prs[0].approvalUnread === true).toBe(unread);
  });

  it('leaves the edit time unknown when GitHub gives none, so a decide is judged at read time', async () => {
    const c = { ...rest(12, '/queue hold'), updated_at: 'not a time' };
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [c] });
    expect((await read(client)).world.commands[0].updatedAt).toBeUndefined();
  });

  it('reaches back at most an hour by REST, however old the cursor', async () => {
    const { client, restCalls } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [] });
    await read(client, { since: NOW - 3 * 86_400_000, seen: [] });
    expect(new URL(restCalls(1)[0].url).searchParams.get('since')).toBe('2026-12-01T11:00:00.000Z');
  });

  it('takes no command from an older comment that REST returns because it was edited since', async () => {
    const edited = { ...rest(12, '/queue pause', READ_AT - 60_000), updated_at: iso(NOW - 1_000) };
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [edited, rest(13, '/queue hold')] });
    expect((await read(client)).world.commands.map((c) => c.commentId)).toEqual([13]);
  });

  it.each([
    ['a PR node came back null', { prs: [null, rawPr(1)] }],
    ['the control issue came back null', { policy: CONTROL, control: null }],
  ] as const)('keeps `readAt` when %s: its comments were not read', async (_, s) => {
    const { gh, client } = harness();
    scriptRepo(gh, s as Parameters<typeof scriptRepo>[1]);
    expect((await read(client)).readAt).toBe(READ_AT);
  });

  it('keeps a PR\'s workflow approval anchor while a null comment may hide the approval', async () => {
    const anchor = { commentId: 3, atHeadSha: 'a'.repeat(40) };
    const { client } = setup({ prs: [rawPr(5, { comments: { nodes: [null] } })] }, { 5: [] });
    const cursor = { ...CURSOR, heads: { '5': { sha: rawPr(5).headRefOid, at: CURSOR.since, workflowApproval: anchor } } };
    const r = await read(client, cursor);
    expect(r.heads?.['5'].workflowApproval).toEqual(anchor);
    expect(r.world.prs[0].workflowApproval).toBeNull(); // nothing is approved on it this tick
  });

  it('trusts a control window of 40 comments: its window is 50, not 30', async () => {
    const forty = Array.from({ length: 40 }, (_, i) => gql(100 + i, `chatter ${i}`));
    const { client, restCalls } = setup({ policy: CONTROL, control: forty });
    await read(client);
    expect(restCalls(77)).toHaveLength(0);
  });

  it('keeps the newest PENDING_MAX deferred commands and never repeats a seen id', () => {
    const cmds = Array.from({ length: PENDING_MAX + 2 }, (_, i) => ({ commentId: i + 1, target: 1, author: 'm', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: NOW }));
    const next = advanceCursor({ since: 0, seen: [1] }, cmds, cmds.slice(1).map((c) => c.commentId));
    expect(next.seen).toEqual([1]);
    expect(next.pending?.map((c) => c.commentId)).toEqual(cmds.slice(2).map((c) => c.commentId));
  });

  it('moves `readAt` to 5 minutes before this read, never back', async () => {
    const { client } = setup({ prs: [] });
    expect((await read(client)).readAt).toBe(NOW - 300_000);
    expect((await read(client, { ...CURSOR, readAt: NOW - 1_000 })).readAt).toBe(NOW - 1_000);
  });

  it('records when each command was last edited, so a decision answer is judged by when it was written', async () => {
    const c = { ...rest(12, '/queue hold'), updated_at: iso(NOW - 1_000) };
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [c] });
    expect((await read(client)).world.commands[0]).toMatchObject({ createdAt: NOW - 60_000, updatedAt: NOW - 1_000 });
  });
});

describe('how a workflow approval binds (#13768 review)', () => {
  const WF_FILES = { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/test.yml' }] };
  const APPROVE = '/queue approve-workflows';
  const wfPr = (nodes: Array<RawComment | null>) => rawPr(1, { comments: { nodes }, files: WF_FILES });
  const louis = (id: number, body = APPROVE, at = NOW - 60_000) => gql(id, body, at, 'louistrue');
  // Head first seen long ago, so an approval made now binds to it.
  const HEADS = { ...CURSOR, heads: { '1': { sha: rawPr(1).headRefOid, at: CURSOR.since } } };

  it('binds the maintainer\'s approval while they hold write, and nothing once write is revoked', async () => {
    for (const [writers, by] of [[['louistrue'], 'louistrue'], [[], undefined]] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([louis(5)])], writers: [...writers] });
      expect((await read(client, HEADS)).world.prs[0].workflowApproval?.by).toBe(by);
    }
  });

  it('takes a comment as an approval only when its first `/queue` line is one', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([louis(5, `/queue status\n${APPROVE}`)])] });
    expect((await read(client, HEADS)).world.prs[0].workflowApproval).toBeNull();
  });

  it('lets a newer unauthorized approval REST finds behind a null decide over an older maintainer command', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([louis(4, APPROVE, NOW - 120_000), null])] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(5, APPROVE, NOW - 60_000, 'User', 'drive-by')] });
    gh.on('GET', `${API}/collaborators/drive-by/permission`, { status: 200, body: { permission: 'read' } });
    const { world } = await read(client, HEADS);
    expect(world.prs[0].workflowApproval?.by).toBe('drive-by'); // the latest approval comment decides
    expect(needsWorkflowApproval(world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true); // and it is no maintainer's
    const replies = step(world).actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo === 4 ? [a.body] : []));
    expect(replies).toEqual([expect.stringMatching(/^Not approved: a newer `\/queue approve-workflows` comment on this PR decides/)]);
  });

  it.each([0, 1])('reads no GraphQL comment made at the tick\'s start + %ims, as a command or an approval', async (late) => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([gql(4, '/queue hold'), louis(5, APPROVE, NOW + late)])] });
    const { world } = await read(client, HEADS);
    expect(world.commands.map((c) => c.commentId)).toEqual([4]);
    expect(world.prs[0].workflowApproval).toBeNull();
  });

  it.each([
    ['REST left it out as made after the tick began', [rest(6, APPROVE, NOW, 'User', 'drive-by')]],
    ['REST lists only a comment before the null', [rest(6, 'chatter', NOW - 150_000)]],
    ['REST lists only a comment after the null\'s next neighbour', [rest(6, 'chatter', NOW - 30_000)], [gql(7, 'chatter', NOW - 90_000)]],
    ['the null may be older than the floor REST reads from', [rest(6, 'chatter', NOW - 60_000)], [], READ_AT - 60_000],
    ['a shifted REST page lists one row twice, for two nulls', [rest(6, 'chatter', NOW - 30_000), rest(6, 'chatter', NOW - 30_000)], [null]],
    ['GitHub listed the window out of creation order', [rest(6, 'chatter', NOW - 30_000)], [], NOW - 60_000, [gql(3, 'chatter', NOW - 60_000)]],
  ] as const)('keeps the approval before a null unread when %s', async (_, rows, after: readonly (RawComment | null)[] = [], at = NOW - 120_000, before: readonly RawComment[] = []) => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([louis(4, APPROVE, at), ...before, null, ...after])] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: rows });
    const { world } = await read(client, HEADS);
    expect(world.prs[0]).toMatchObject({ approvalUnread: true, workflowApproval: null });
  });

  it.each([
    ['its PR node read as null', [null]],
    ['its PR was not in the read', []],
  ])('keeps a capped PR\'s floor when %s', async (_, prs: null[]) => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs });
    const r = await read(client, { ...CURSOR, floors: { '1': READ_AT - 60_000 } });
    expect(r.floors).toEqual({ '1': READ_AT - 60_000 });
  });

  it('clamps a kept floor to an hour back, drops it an hour after its PR left a full read, and once the PR reads in full', async () => {
    for (const [prs, kept] of [[[null], { '1': NOW - 3_600_000 }], [[], {}]] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [...prs] });
      expect((await read(client, { ...CURSOR, floors: { '1': NOW - 7_200_000 } })).floors).toEqual(kept);
    }
    const full = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [] });
    expect((await read(full.client, { ...CURSOR, floors: { '1': READ_AT - 60_000 } })).floors).toEqual({});
  });

  it('keeps the anchor and approves nothing when the maintainer\'s write cannot be read', async () => {
    const anchor = { commentId: 5, atHeadSha: rawPr(1).headRefOid };
    for (const [status, kept] of [[502, anchor], [404, undefined]] as const) {
      const { gh, client } = harness();
      gh.on('GET', `${API}/collaborators/louistrue/permission`, { status, body: { message: 'x' } });
      scriptRepo(gh, { prs: [wfPr([louis(5)])], writers: [] });
      const r = await read(client, { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor } } });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(r.heads?.['1'].workflowApproval).toEqual(kept);
    }
  });

  it('counts each REST comment for one null at most', async () => {
    const { gh, client } = harness();
    // One REST comment in the same second as the readable comment between the two nulls: it can fill only one.
    scriptRepo(gh, { prs: [wfPr([louis(4, APPROVE, NOW - 120_000), null, gql(7, 'chatter', NOW - 90_000), null])] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(6, 'chatter', NOW - 90_000)] });
    expect((await read(client, HEADS)).world.prs[0].approvalUnread).toBe(true);
  });

  it('keeps each comment without an id when it merges a REST read, so a newer approval without one still blocks', async () => {
    const noId = (c: RawComment) => ({ ...c, databaseId: null });
    const chatter = Array.from({ length: 27 }, (_, i) => gql(100 + i, 'chatter', NOW - 300_000 + i * 1_000));
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([...chatter, louis(200), noId(louis(0, APPROVE, NOW - 50_000)), noId(gql(0, 'chatter', NOW - 40_000))])] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
    expect((await read(client, HEADS)).world.prs[0].workflowApproval).toBeNull();
  });

  it.each([
    ['earlier', NOW - 120_000],
    ['in the same second as the window\'s first', NOW - 30_000],
  ])('binds no approval that newer comments pushed out of the window, %s, though REST read it', async (_, at) => {
    const thirty = Array.from({ length: 30 }, (_, i) => gql(100 + i, `chatter ${i}`, NOW - 30_000 + i * 1_000));
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr(thirty)] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(99, APPROVE, at, 'User', 'louistrue')] });
    const { world } = await read(client, HEADS);
    expect(world.prs[0].workflowApproval).toBeNull();
    expect(world.commands.map((c) => c.commentId)).toEqual([99]); // its command is still read, and refused with a reply
  });

  it('orders comments made in the same second by id, so REST fills a null before a newer marked approval', async () => {
    const MARKED = `${APPROVE}\n<!-- grok-bot-run: run-1 -->`;
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([gql(3, 'chatter', NOW - 90_000), null, louis(5, MARKED, NOW - 60_000)])] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(4, APPROVE, NOW - 60_000, 'User', 'louistrue')] });
    const pr = (await read(client, HEADS)).world.prs[0];
    expect([pr.workflowApproval?.commentId, needsWorkflowApproval(pr, parsePolicy(POLICY_TEXT))]).toEqual([5, true]); // the newer, marked one decides
  });

  it('accounts for a null only with a REST row, never with the batch alias\'s copy of a comment', async () => {
    const approval = louis(4, APPROVE, NOW - 120_000);
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([approval, null])], extras: { 1: wfPr([approval, gql(6, 'chatter', NOW - 90_000)]) } });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(4, APPROVE, NOW - 120_000, 'User', 'louistrue')] });
    const memory = buildingBatch(1, NOW);
    expect((await read(client, HEADS, memory)).world.prs[0]).toMatchObject({ approvalUnread: true, workflowApproval: null });
  });
});
