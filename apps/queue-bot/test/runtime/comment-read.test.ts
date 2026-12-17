/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Comment windows that GraphQL returns with a null node or that newer comments overran (#13724). */

import { describe, expect, it } from 'vitest';

import { emptyMemory, type Command } from '../../src/core/world.js';
import { step } from '../../src/core/plan.js';
import { BudgetExceededError, GitHubApiError, RateLimitError } from '../../src/github/errors.js';
import { hasIdInRanges } from '../../src/github/comment-cursor.js';
import { readWorld, type CommandCursor } from '../../src/github/read-world.js';
import { advanceCursor, PENDING_MAX, type Journal } from '../../src/runtime/state.js';
import { runTick } from '../../src/runtime/tick.js';
import type { RawComment, RawPr } from '../../src/github/read-world-query.js';
import { parsePolicy } from '../../src/core/policy.js';
import { needsWorkflowApproval } from '../../src/core/readiness.js';
import { POLICY, POLICY_TEXT } from '../helpers.js';
import { API, REPO, harness } from '../github/fake-github.js';
import { MemoryStorage } from './doubles.js';
import { buildingBatch, MAIN_SHA, rawPr, scriptRepo } from './github-fixture.js';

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

  it('blocks stale approval without binding a REST-only approval behind a null node', async () => {
    const older = gql(4, '/queue approve-workflows', NOW - 120_000, 'louistrue');
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [older, null] } })] }, { 1: [rest(5, '/queue approve-workflows', NOW - 60_000, 'User', 'louistrue')] });
    const pr = (await read(client)).world.prs[0];
    expect(pr.approvalUnread).toBe(true);
    expect(pr.workflowApproval).toBeNull();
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
    ['after an approval older than the last read', [gql(5, '/queue approve-workflows', READ_AT - 60_000, 'louistrue'), null], true],
    ['after a recent approval, and REST lists nothing newer (a hidden comment: the maintainer approves again)', [gql(5, '/queue approve-workflows', NOW - 60_000, 'louistrue'), null], true],
    ['before the maintainer approval', [null, gql(5, '/queue approve-workflows', NOW - 60_000, 'louistrue')], false],
    ['before a non-maintainer comment (cannot clear an earlier null)', [null, gql(5, '/queue approve-workflows', NOW - 60_000, 'maintainer')], true],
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

  it('evicts oldest waiting commands before held ones past PENDING_MAX, replies once, marks them seen, and never repeats on the next tick (#13786)', async () => {
    // Unit check on advanceCursor: waiting commands are evicted before held ones and marked seen.
    const waiting = Array.from({ length: PENDING_MAX }, (_, i): Command => ({
      commentId: 100 + i,
      target: 1,
      author: 'louistrue',
      authorCanWrite: true,
      body: '/queue hold',
      grokRun: null,
      createdAt: NOW - 120_000 + i * 1_000,
    }));
    const held: Command[] = [
      { commentId: 1, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue hold', grokRun: null, createdAt: NOW - 300_000 },
      { commentId: 2, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue hold', grokRun: null, createdAt: NOW - 299_000 },
    ];
    const alreadySeen: Command = { commentId: 99, target: 1, author: 'louistrue', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: NOW - 400_000 };
    const advanced = advanceCursor(
      { since: 0, seen: [99] },
      [alreadySeen, ...held, ...waiting],
      [...held, ...waiting].map((c) => c.commentId),
      held.map((c) => c.commentId),
    );
    expect(advanced.evicted.map((c) => c.commentId)).toEqual([100, 101]); // oldest waiting evicted, NOT older held (1, 2)
    expect(advanced.cursor.seen).toEqual([99, 100, 101]);
    expect(advanced.cursor.pending).toHaveLength(PENDING_MAX);
    expect(advanced.cursor.pending?.map((c) => c.commentId)).toContain(1);
    expect(advanced.cursor.pending?.map((c) => c.commentId)).toContain(2);

    // End-to-end through runTick: evicted commands get one reply and no further reply on a repeat tick.
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const { gh, client } = harness();
    // PR #1 is read in part (null label) so all 51 waiting commands defer, while comment 10 is held (commentById 502).
    const deferredNodes = Array.from({ length: PENDING_MAX + 1 }, (_, i) => rest(200 + i, '/queue hold', NOW - 120_000 + i * 1_000, 'User', 'louistrue'));
    scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] }, comments: { nodes: [null] } })] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: deferredNodes });
    gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const deps = { storage, client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 };
    const first = await runTick(deps);
    expect(first.report.ok).toBe(true);
    const posted1 = gh.calls('POST', `${API}/issues/1/comments`).map((r) => (r.body as { body: string }).body);
    expect(posted1).toHaveLength(1);
    expect(posted1[0]).toContain('No action was taken: the pending command queue is full. Post a fresh comment to retry.');
    const cursorAfter1 = storage.data.get('cursor') as { seen: number[]; pending?: Command[] };
    expect(cursorAfter1.seen).toContain(200);
    expect(cursorAfter1.pending).toHaveLength(PENDING_MAX);

    const second = await runTick(deps);
    expect(second.report.ok).toBe(true);
    expect(gh.calls('POST', `${API}/issues/1/comments`)).toHaveLength(1); // no repeat reply on tick 2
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

  it('ignores a newer unauthorized approval REST finds behind a null so it cannot withdraw a maintainer\'s approval (#13786)', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([louis(4, APPROVE, NOW - 120_000), null])] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(5, APPROVE, NOW - 60_000, 'User', 'drive-by')] });
    gh.on('GET', `${API}/collaborators/drive-by/permission`, { status: 200, body: { permission: 'read' } });
    const { world } = await read(client, HEADS);
    expect(world.prs[0].workflowApproval).toMatchObject({ by: 'louistrue', commentId: 4 });
    expect(needsWorkflowApproval(world.prs[0], parsePolicy(POLICY_TEXT))).toBe(false);
    const replies = step(world).actions.flatMap((a) => (a.kind === 'comment' ? [[a.inReplyTo, a.body]] : []));
    expect(replies).toContainEqual([4, expect.stringMatching(/^Workflow changes in #1 approved at/)]);
    expect(replies).toContainEqual([5, expect.stringMatching(/^Not run: `\/queue approve-workflows` needs write permission/)]);
  });

  it.each([0, 1])('reads no GraphQL comment made at the tick\'s start + %ims, as a command or an approval', async (late) => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([gql(4, '/queue hold'), louis(5, APPROVE, NOW + late)])], writers: ['louistrue', 'maintainer'] });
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

  it('orders comments made in the same second by id: a newer marked REST approval cannot withdraw an unmarked GraphQL approval (#13786)', async () => {
    const MARKED = `${APPROVE}\n<!-- grok-bot-run: run-1 -->`;
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([gql(3, 'chatter', NOW - 90_000), louis(4, APPROVE, NOW - 60_000), null])] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(5, MARKED, NOW - 60_000, 'User', 'louistrue')] });
    const pr = (await read(client, HEADS)).world.prs[0];
    expect([pr.workflowApproval?.commentId, needsWorkflowApproval(pr, parsePolicy(POLICY_TEXT))]).toEqual([4, false]);
    // With two unmarked maintainer approvals in the same second, the higher GraphQL id still wins.
    const tie = harness();
    scriptRepo(tie.gh, { prs: [wfPr([gql(3, 'chatter', NOW - 90_000), null, louis(5, APPROVE, NOW - 60_000)])] });
    tie.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(4, APPROVE, NOW - 60_000, 'User', 'louistrue')] });
    expect((await read(tie.client, HEADS)).world.prs[0].workflowApproval?.commentId).toBe(5);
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

describe('comment-read hardening (#13786)', () => {
  const WF_FILES = { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/test.yml' }] };
  const APPROVE = '/queue approve-workflows';
  const wfPr = (nodes: Array<RawComment | null>) => rawPr(1, { comments: { nodes }, files: WF_FILES });
  const louis = (id: number, body = APPROVE, at = NOW - 60_000, edited?: number): RawComment => ({
    ...gql(id, body, at, 'louistrue'),
    updatedAt: iso(edited ?? at),
  });
  const HEADS = { ...CURSOR, heads: { '1': { sha: rawPr(1).headRefOid, at: CURSOR.since } } };

  it('refuses edited approvals in the window, via REST, and via refreshPending without withdrawing an earlier unedited approval', async () => {
    // 1. Edited comment alone binds nothing and gets a fresh-comment refusal reply.
    const editedOnly = harness();
    scriptRepo(editedOnly.gh, { prs: [wfPr([louis(5, APPROVE, NOW - 120_000, NOW - 30_000)])] });
    const r1 = await read(editedOnly.client, HEADS);
    expect(r1.world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(r1.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);
    const reply1 = step(r1.world).actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo === 5 ? [a.body] : []));
    expect(reply1).toEqual([expect.stringMatching(/^Not approved: edited comments cannot approve workflow changes/)]);

    // 2. Edited comment after a valid unedited maintainer approval does not withdraw the valid one (window & REST).
    const withPrior = harness();
    scriptRepo(withPrior.gh, { prs: [wfPr([louis(4, APPROVE, NOW - 180_000), louis(5, APPROVE, NOW - 120_000, NOW - 30_000)])] });
    const r2 = await read(withPrior.client, HEADS);
    expect(r2.world.prs[0].workflowApproval).toMatchObject({ by: 'louistrue', commentId: 4 });
    expect(needsWorkflowApproval(r2.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(false);

    const viaRest = harness();
    scriptRepo(viaRest.gh, { prs: [wfPr([louis(4, APPROVE, NOW - 180_000), null])] });
    viaRest.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [{ ...rest(5, APPROVE, NOW - 120_000, 'User', 'louistrue'), updated_at: iso(NOW - 30_000) }],
    });
    const rRest = await read(viaRest.client, HEADS);
    expect(rRest.world.prs[0].approvalUnread).toBeUndefined();
    expect(rRest.world.prs[0].workflowApproval).toMatchObject({ by: 'louistrue', commentId: 4 });
    const replyRest = step(rRest.world).actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo === 5 ? [a.body] : []));
    expect(replyRest).toEqual([expect.stringMatching(/^Not approved: edited comments cannot approve workflow changes/)]);

    // 3. Pending command edited into /queue approve-workflows is refused on refreshPending.
    const pendingEdit = harness();
    const pendingCmd: Command = { commentId: 6, target: 1, author: 'louistrue', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: NOW - 120_000 };
    scriptRepo(pendingEdit.gh, { prs: [wfPr([louis(6, APPROVE, NOW - 120_000, NOW - 10_000)])] });
    const r3 = await read(pendingEdit.client, { ...HEADS, pending: [pendingCmd] });
    expect(r3.world.prs[0].workflowApproval).toBeNull();
    const reply3 = step(r3.world).actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo === 6 ? [a.body] : []));
    expect(reply3).toEqual([expect.stringMatching(/^Not approved: edited comments cannot approve workflow changes/)]);
  });

  it('expires held pending commands past the read horizon with a one-time reply and stops retrying them', async () => {
    const stale: Command = { commentId: 10, target: 2, author: 'louistrue', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: NOW - 3_600_001 };
    const fresh: Command = { commentId: 11, target: 2, author: 'louistrue', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: NOW - 60_000 };
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { ...CURSOR, pending: [stale, fresh] });
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1)] });
    gh.on('GET', `${API}/issues/comments/10`, { status: 502, body: { message: 'Bad Gateway' } });
    gh.on('GET', `${API}/issues/comments/11`, { status: 502, body: { message: 'Bad Gateway' } });
    gh.on('POST', `${API}/issues/2/comments`, { status: 201, body: {} });
    gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const deps = { storage, client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 };
    const tick1 = await runTick(deps);
    expect(tick1.report.ok).toBe(true);
    const posted = gh.calls('POST', `${API}/issues/2/comments`).map((r) => (r.body as { body: string }).body);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain('could not be verified before it expired');
    const cursor1 = storage.data.get('cursor') as { seen: number[]; pending?: Command[] };
    expect(cursor1.seen).toContain(10);
    expect(cursor1.pending?.map((c) => c.commentId)).toEqual([11]);

    // Next tick: comment 10 is never fetched or replied to again.
    const calls10Before = gh.calls('GET', `${API}/issues/comments/10`).length;
    const tick2 = await runTick(deps);
    expect(tick2.report.ok).toBe(true);
    expect(gh.calls('GET', `${API}/issues/comments/10`)).toHaveLength(calls10Before);
    expect(gh.calls('POST', `${API}/issues/2/comments`)).toHaveLength(1);
  });

  it('holds commands on transient permission errors instead of refusing them, and applies once permission recovers', async () => {
    // Tick 1: 502 on permission holds the command (not refused).
    const t1 = harness();
    scriptRepo(t1.gh, { prs: [rawPr(1, { comments: { nodes: [gql(20, '/queue hold', NOW - 60_000, 'alice')] } })] });
    t1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    const r1 = await read(t1.client);
    expect(r1.world.commands).toEqual([]);
    expect(r1.held?.map((c) => c.commentId)).toEqual([20]);

    // Tick 2: PR is read in part while comment 20 sits in pending with authorCanWrite: false -> stays held (never falsely refused).
    const t2 = harness();
    scriptRepo(t2.gh, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] } })] });
    const r2 = await read(t2.client, { ...CURSOR, pending: r1.held });
    expect(r2.world.commands).toEqual([]);
    expect(r2.held?.map((c) => c.commentId)).toEqual([20]);

    // Tick 3: PR reads in full and permission recovers -> applies with authorCanWrite: true.
    const t3 = harness();
    scriptRepo(t3.gh, { prs: [rawPr(1, { comments: { nodes: [gql(20, '/queue hold', NOW - 60_000, 'alice')] } })] });
    t3.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    const r3 = await read(t3.client, { ...CURSOR, pending: r2.held });
    expect(r3.held).toEqual([]);
    expect(r3.world.commands).toMatchObject([{ commentId: 20, author: 'alice', authorCanWrite: true }]);

    // 404 is decisive (not transient): resolved immediately as authorCanWrite: false.
    const t404 = harness();
    scriptRepo(t404.gh, { prs: [rawPr(1, { comments: { nodes: [gql(21, '/queue hold', NOW - 60_000, 'outsider')] } })] });
    t404.gh.on('GET', `${API}/collaborators/outsider/permission`, { status: 404, body: { message: 'Not Found' } });
    const r404 = await read(t404.client);
    expect(r404.held).toEqual([]);
    expect(r404.world.commands).toMatchObject([{ commentId: 21, author: 'outsider', authorCanWrite: false }]);
  });

  it('rethrows RateLimitError and BudgetExceededError from permission checks instead of swallowing them', async () => {
    const rl = harness();
    scriptRepo(rl.gh, { prs: [rawPr(1, { comments: { nodes: [gql(22, '/queue hold', NOW - 60_000, 'alice')] } })] });
    rl.gh.on('GET', `${API}/collaborators/alice/permission`, {
      status: 403,
      body: { message: 'API rate limit exceeded' },
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(NOW / 1000) + 3600) },
    });
    await expect(read(rl.client)).rejects.toBeInstanceOf(RateLimitError);

    // BudgetExceededError: measure requests up to permission check, then cap budget right before it.
    const probe = harness();
    scriptRepo(probe.gh, { prs: [rawPr(1, { comments: { nodes: [gql(23, '/queue hold', NOW - 60_000, 'alice')] } })] });
    probe.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    await read(probe.client);
    const permIndex = probe.gh.apiRequests.findIndex((r) => r.path.endsWith('/collaborators/alice/permission'));
    expect(permIndex).toBeGreaterThan(0);

    const low = harness();
    low.client.beginTick(permIndex);
    scriptRepo(low.gh, { prs: [rawPr(1, { comments: { nodes: [gql(23, '/queue hold', NOW - 60_000, 'alice')] } })] });
    low.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    await expect(read(low.client)).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it('falls back to an earlier valid maintainer approval when a newer maintainer has lost write, and fails closed on unread write', async () => {
    const twoMaintainers = { status: 200, body: POLICY_TEXT.replace('maintainers: [louistrue]', 'maintainers: [louistrue, bob]') };
    const revoked = harness();
    scriptRepo(revoked.gh, {
      policy: twoMaintainers,
      prs: [wfPr([louis(4, APPROVE, NOW - 120_000), gql(5, APPROVE, NOW - 60_000, 'bob')])],
    });
    revoked.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'read' } });
    const r1 = await read(revoked.client, HEADS);
    expect(r1.world.prs[0].workflowApproval).toMatchObject({ by: 'louistrue', commentId: 4 });

    // Transient 502 on the newer maintainer fails closed and preserves the anchor.
    const anchor = { commentId: 4, atHeadSha: rawPr(1).headRefOid };
    const unread = harness();
    scriptRepo(unread.gh, {
      policy: twoMaintainers,
      prs: [wfPr([louis(4, APPROVE, NOW - 120_000), gql(5, APPROVE, NOW - 60_000, 'bob')])],
    });
    unread.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    const r2 = await read(unread.client, { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor } } });
    expect(r2.world.prs[0].workflowApproval).toBeNull();
    expect(r2.heads?.['1'].workflowApproval).toEqual(anchor);

    // A revoked maintainer after a null comment cannot clear the approvalUnread barrier.
    const revokedAfterNull = harness();
    scriptRepo(revokedAfterNull.gh, {
      policy: twoMaintainers,
      prs: [wfPr([louis(4, APPROVE, NOW - 120_000), null, gql(5, APPROVE, NOW - 60_000, 'bob')])],
    });
    revokedAfterNull.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
    revokedAfterNull.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'read' } });
    const r3 = await read(revokedAfterNull.client, { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor } } });
    expect(r3.world.prs[0]).toMatchObject({ approvalUnread: true, workflowApproval: null });
    expect(r3.heads?.['1'].workflowApproval).toEqual(anchor);
  });

  it('prevents expired and evicted approve-workflows comments from binding later until a fresh comment is posted', async () => {
    // 1. Expired approval: permission 502 past READ_HORIZON_MS expires comment 40; after permission recovers it still does not bind.
    const expStorage = new MemoryStorage();
    expStorage.data.set('memory', emptyMemory());
    expStorage.data.set('cursor', {
      since: NOW - 7_200_000,
      seen: [],
      readAt: READ_AT,
      heads: HEADS.heads,
      pending: [{ commentId: 40, target: 1, author: 'louistrue', authorCanWrite: false, body: APPROVE, grokRun: null, createdAt: NOW - 3_600_001, held: true }],
    });
    const exp = harness();
    scriptRepo(exp.gh, { prs: [wfPr([louis(40, APPROVE, NOW - 3_600_001)])], writers: [] });
    exp.gh.on('GET', `${API}/collaborators/louistrue/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    exp.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    exp.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const expTick1 = await runTick({ storage: expStorage, client: exp.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect(expTick1.report.ok).toBe(true);
    const expCursor = expStorage.data.get('cursor') as Parameters<typeof readWorld>[0]['cursor'];
    expect(expCursor.evictedIds).toEqual([[40, 40]]);

    const expRecovered = harness();
    scriptRepo(expRecovered.gh, { prs: [wfPr([louis(40, APPROVE, NOW - 3_600_001)])] });
    const afterExp = await read(expRecovered.client, expCursor);
    expect(afterExp.world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(afterExp.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);

    // 2. Evicted approval: comment 200 is evicted by PENDING_MAX while PR #1 is read in part; once readable it still does not bind.
    const evStorage = new MemoryStorage();
    evStorage.data.set('memory', emptyMemory());
    evStorage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT, heads: HEADS.heads });
    const ev = harness();
    const overflowRows = [
      rest(200, APPROVE, NOW - 180_000, 'User', 'louistrue'),
      ...Array.from({ length: PENDING_MAX }, (_, i) => rest(201 + i, '/queue hold', NOW - 120_000 + i * 1_000, 'User', 'louistrue')),
    ];
    scriptRepo(ev.gh, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] }, files: WF_FILES, comments: { nodes: [null] } })] });
    ev.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: overflowRows });
    ev.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    ev.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const evTick1 = await runTick({ storage: evStorage, client: ev.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect(evTick1.report.ok).toBe(true);
    const evCursor = evStorage.data.get('cursor') as Parameters<typeof readWorld>[0]['cursor'];
    expect(evCursor.evictedIds).toEqual([[200, 200]]);

    const evReadable = harness();
    scriptRepo(evReadable.gh, { prs: [wfPr([louis(200, APPROVE, NOW - 180_000)])] });
    const afterEv = await read(evReadable.client, evCursor);
    expect(afterEv.world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(afterEv.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);

    // 3. 501 evicted approvals across two PRs (1 on PR #1 + 500 on PR #2): PR #1's discarded approval stays excluded.
    const crossPrCmds: Command[] = [
      { commentId: 1, target: 1, author: 'louistrue', authorCanWrite: true, body: APPROVE, grokRun: null, createdAt: NOW - 600_000 },
      ...Array.from({ length: 500 + PENDING_MAX }, (_, i): Command => ({
        commentId: 10 + i * 2, // non-consecutive ids across PR #2
        target: 2,
        author: 'louistrue',
        authorCanWrite: true,
        body: APPROVE,
        grokRun: null,
        createdAt: NOW - 599_000 + i * 100,
      })),
    ];
    const crossAdv = advanceCursor({ since: CURSOR.since, seen: [] }, crossPrCmds, crossPrCmds.map((c) => c.commentId));
    expect(crossAdv.evicted).toHaveLength(501);
    const pr1StillBlocked = harness();
    scriptRepo(pr1StillBlocked.gh, { prs: [wfPr([louis(1, APPROVE, NOW - 600_000)])] });
    const rCross = await read(pr1StillBlocked.client, { ...crossAdv.cursor, pending: [], readAt: READ_AT, heads: HEADS.heads });
    expect(rCross.world.prs[0].workflowApproval).toBeNull();

    // 4. Approval expiring on the expiry tick (even if permission recovers on that same tick) must not authorize on that tick.
    const sameTick = harness();
    scriptRepo(sameTick.gh, { prs: [wfPr([louis(41, APPROVE, NOW - 3_601_000)])] });
    const rSameTick = await read(sameTick.client, {
      ...HEADS,
      since: NOW - 7_200_000,
      pending: [{ commentId: 41, target: 1, author: 'louistrue', authorCanWrite: false, body: APPROVE, grokRun: null, createdAt: NOW - 3_601_000, held: true }],
    });
    expect(rSameTick.expired?.map((c) => c.commentId)).toEqual([41]);
    expect(rSameTick.world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(rSameTick.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);

    // 5. Discarded approval stays excluded even after 200 other PRs push its PR bucket out of discardedApprovals.
    let cur = advanceCursor(
      { since: CURSOR.since, seen: [] },
      [{ commentId: 1, target: 1, author: 'louistrue', authorCanWrite: false, body: APPROVE, grokRun: null, createdAt: NOW - 3_601_000 }],
      [],
      [],
      [1],
    ).cursor;
    for (let prNum = 2; prNum <= 205; prNum++) {
      const id = prNum * 10;
      cur = advanceCursor(
        cur,
        [{ commentId: id, target: prNum, author: 'louistrue', authorCanWrite: false, body: APPROVE, grokRun: null, createdAt: NOW - 3_601_000 }],
        [],
        [],
        [id],
      ).cursor;
    }
    const after200 = harness();
    scriptRepo(after200.gh, { prs: [wfPr([louis(1, APPROVE, NOW - 600_000)])] });
    const rAfter200 = await read(after200.client, { ...cur, readAt: READ_AT, heads: HEADS.heads });
    expect(rAfter200.world.prs[0].workflowApproval).toBeNull();

    // 6. Leading null in GraphQL window (and stale page-2 REST duplicates) must not resurrect an edited approval.
    const editedFill = harness();
    const tEdit = NOW - 60_000;
    scriptRepo(editedFill.gh, { prs: [wfPr([null, louis(5, APPROVE, tEdit)])] });
    editedFill.gh.on(
      'GET',
      `${API}/issues/1/comments`,
      { status: 200, headers: { link: `<https://api.github.com${API}/issues/1/comments?page=2>; rel="next"` }, body: [{ ...rest(5, APPROVE, tEdit, 'User', 'louistrue'), updated_at: iso(tEdit + 30_000) }] },
      { status: 200, body: [rest(5, APPROVE, tEdit, 'User', 'louistrue')] },
    );
    const rEditedFill = await read(editedFill.client, HEADS);
    expect(rEditedFill.world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(rEditedFill.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);

    // 7. An invalid updatedAt on GraphQL must not be overwritten by a stale unedited REST duplicate.
    const badDate = harness();
    scriptRepo(badDate.gh, { prs: [wfPr([null, { ...louis(6, APPROVE, tEdit), updatedAt: 'not-a-date' }])] });
    badDate.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(6, APPROVE, tEdit, 'User', 'louistrue')] });
    const rBadDate = await read(badDate.client, HEADS);
    expect(rBadDate.world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(rBadDate.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);

    // 8. REST edits (or unparseable created_at) for an older pre-floor GraphQL approval must still invalidate it even when the trailing null is accounted for.
    const preFloor = READ_AT - 60_000;
    const postNote = READ_AT + 1_000;
    const runPreFloor = async (restCopy: ReturnType<typeof rest>) => {
      const pre = harness();
      scriptRepo(pre.gh, { prs: [wfPr([louis(7, APPROVE, preFloor), louis(8, 'noted', postNote), null])] });
      pre.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [restCopy, rest(8, 'noted', postNote, 'User', 'louistrue'), rest(9, 'chatter', NOW - 10_000, 'User', 'louistrue')] });
      return read(pre.client, HEADS);
    };
    const rPreControl = await runPreFloor(rest(7, APPROVE, preFloor, 'User', 'louistrue'));
    expect(rPreControl.world.prs[0].workflowApproval?.commentId).toBe(7);
    expect(needsWorkflowApproval(rPreControl.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(false);
    for (const restCopy of [
      { ...rest(7, 'withdrawn', preFloor, 'User', 'louistrue'), updated_at: iso(NOW - 30_000) },
      { ...rest(7, APPROVE, preFloor, 'User', 'louistrue'), created_at: 'not-a-date' },
    ]) {
      const rPre = await runPreFloor(restCopy);
      expect(rPre.world.prs[0].workflowApproval).toBeNull();
      expect(needsWorkflowApproval(rPre.world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);
    }

    // 9. A REST duplicate of a missing-id GraphQL comment must not account for a separate trailing null.
    const twoMaint = { status: 200, body: POLICY_TEXT.replace('maintainers: [louistrue]', 'maintainers: [louistrue, bob]') };
    const dupNull = harness();
    const t1 = READ_AT + 1_000, t2 = READ_AT + 2_000;
    scriptRepo(dupNull.gh, {
      policy: twoMaint,
      prs: [wfPr([louis(1, APPROVE, t1), { ...gql(0, APPROVE, t2, 'bob'), databaseId: null }, null])],
      writers: ['louistrue'],
    });
    dupNull.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(1, APPROVE, t1, 'User', 'louistrue'), rest(2, APPROVE, t2, 'User', 'bob')] });
    const rDupNull = await read(dupNull.client, HEADS);
    expect(rDupNull.world.prs[0]).toMatchObject({ approvalUnread: true, workflowApproval: null });
    expect(needsWorkflowApproval(rDupNull.world.prs[0], parsePolicy(twoMaint.body))).toBe(true);
  });

  it('rejects mixed-case Grok markers consistently in both command auth and workflow approval', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [wfPr([louis(80, `${APPROVE}\n<!-- Grok-Bot-Run: abc -->`, NOW - 60_000)])] });
    const { world } = await read(client, HEADS);
    expect(world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(world.prs[0], parsePolicy(POLICY_TEXT))).toBe(true);
    const replies = step(world).actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo === 80 ? [a.body] : []));
    expect(replies).toEqual([expect.stringMatching(/Grok Bot/)]);
  });

  it('evaluates a same-second missing-id approval even when two numbered approvals tie at the same second', async () => {
    const twoMaintainers = { status: 200, body: POLICY_TEXT.replace('maintainers: [louistrue]', 'maintainers: [louistrue, bob]') };
    const at = NOW - 60_000;
    const noIdBob: RawComment = { ...gql(0, APPROVE, at, 'bob'), databaseId: null };
    const { gh, client } = harness();
    scriptRepo(gh, {
      policy: twoMaintainers,
      prs: [wfPr([noIdBob, louis(2, APPROVE, at), louis(3, APPROVE, at)])],
      writers: ['louistrue', 'bob'],
    });
    const r = await read(client, HEADS);
    expect(r.world.prs[0]).toMatchObject({ approvalUnread: true, workflowApproval: null });

    // Also when the missing-id approval appears only in the batch-alias duplicate PR window (list has [11, 12], alias adds noIdBob).
    const dupWin = harness();
    scriptRepo(dupWin.gh, {
      policy: twoMaintainers,
      prs: [wfPr([louis(11, APPROVE, at), louis(12, APPROVE, at)])],
      extras: { 1: wfPr([louis(11, APPROVE, at), louis(12, APPROVE, at), noIdBob]) },
      writers: ['louistrue', 'bob'],
    });
    const rDup = await read(dupWin.client, HEADS, buildingBatch(1, NOW));
    expect(rDup.world.prs[0]).toMatchObject({ approvalUnread: true, workflowApproval: null });
    expect(needsWorkflowApproval(rDup.world.prs[0], parsePolicy(twoMaintainers.body))).toBe(true);

    // Same duplicate-window case when the alias also carries a trailing null triggering REST fallback returning [11, 12].
    const dupRest = harness();
    scriptRepo(dupRest.gh, {
      policy: twoMaintainers,
      prs: [wfPr([louis(11, APPROVE, at), louis(12, APPROVE, at)])],
      extras: { 1: wfPr([louis(11, APPROVE, at), louis(12, APPROVE, at), noIdBob, null]) },
      writers: ['louistrue', 'bob'],
    });
    dupRest.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(11, APPROVE, at, 'User', 'louistrue'), rest(12, APPROVE, at, 'User', 'louistrue')] });
    const rDupRest = await read(dupRest.client, HEADS, buildingBatch(1, NOW));
    expect(rDupRest.world.prs[0]).toMatchObject({ approvalUnread: true, workflowApproval: null });
    expect(needsWorkflowApproval(rDupRest.world.prs[0], parsePolicy(twoMaintainers.body))).toBe(true);

    // Identical or edited duplicate windows containing [null, olderMissingIdOutsider, validApproval11] must NOT falsely withdraw approval 11.
    for (const aliasOutsider of [
      { ...gql(0, 'looks nice', at - 10_000, 'outsider'), databaseId: null },
      { ...gql(0, 'looks nice (edited)', at - 10_000, 'outsider'), databaseId: null, updatedAt: iso(at - 5_000) },
    ]) {
      const dupSame = harness();
      scriptRepo(dupSame.gh, {
        policy: twoMaintainers,
        prs: [wfPr([null, { ...gql(0, 'looks nice', at - 10_000, 'outsider'), databaseId: null }, louis(11, APPROVE, at)])],
        extras: { 1: wfPr([null, aliasOutsider, louis(11, APPROVE, at)]) },
        writers: ['louistrue'],
      });
      dupSame.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(11, APPROVE, at, 'User', 'louistrue')] });
      const rDupSame = await read(dupSame.client, HEADS, buildingBatch(1, NOW));
      expect(rDupSame.world.prs[0].approvalUnread).toBeFalsy();
      expect(rDupSame.world.prs[0].workflowApproval?.commentId).toBe(11);
      expect(needsWorkflowApproval(rDupSame.world.prs[0], parsePolicy(twoMaintainers.body))).toBe(false);
    }
  });

  it('keeps expired command ids suppressed even after 2,000 newer disjoint ranges roll evictedIds', async () => {
    let cur = advanceCursor(
      { since: CURSOR.since, seen: [] },
      [{ commentId: 10, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue release', grokRun: null, createdAt: NOW - 3_601_000 }],
      [],
      [],
      [10],
    ).cursor;
    const newer = Array.from({ length: 505 }, (_, i): Command => ({
      commentId: 1000 + i,
      target: 2,
      author: 'louistrue',
      authorCanWrite: true,
      body: '/queue status',
      grokRun: null,
      createdAt: NOW - 60_000 + i,
    }));
    cur = advanceCursor(cur, newer, []).cursor;
    expect(cur.seen).not.toContain(10);

    // Overflow evictedIds past 2,000 disjoint ranges: discardedFloor advances to 10 so ID 10 still never replays,
    // while an unseen gap ID (2001) above the floor is still collected.
    const disjointIds = Array.from({ length: 2_000 }, (_, i) => 2_000 + i * 2);
    const disjointCmds: Command[] = disjointIds.map((id) => ({
      commentId: id,
      target: 2,
      author: 'louistrue',
      authorCanWrite: false,
      body: '/queue hold',
      grokRun: null,
      createdAt: NOW - 3_601_000,
    }));
    cur = advanceCursor(cur, disjointCmds, [], [], disjointIds).cursor;
    expect(cur.discardedFloor).toBe(10);

    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { comments: { nodes: [louis(10, '/queue release', NOW - 60_000), louis(2_001, '/queue hold', NOW - 30_000)] } })] });
    const r = await read(client, { ...cur, readAt: READ_AT });
    expect(r.world.commands.map((c) => c.commentId)).toEqual([2_001]);
  });

  it('does not let pending-queue evictions displace an applied command from seen and replay it on a later tick', async () => {
    const appliedRelease: Command = { commentId: 1, target: 1, author: 'louistrue', authorCanWrite: true, body: '/queue release', grokRun: null, createdAt: NOW - 300_000 };
    const pr2Deferred: Command[] = Array.from({ length: 550 }, (_, i) => ({
      commentId: 100 + i,
      target: 2,
      author: 'louistrue',
      authorCanWrite: true,
      body: '/queue hold',
      grokRun: null,
      createdAt: NOW - 200_000 + i * 100,
    }));
    const advanced = advanceCursor(
      { since: CURSOR.since, seen: [] },
      [appliedRelease, ...pr2Deferred],
      pr2Deferred.map((c) => c.commentId),
      [],
      [],
      [1],
    );
    expect(advanced.evicted).toHaveLength(500);
    expect(advanced.cursor.seen).toContain(1); // applied release NOT displaced by 500 evictions

    // Next tick: PR #1 is back on hold with comment 1 still in its window; release must NOT replay or remove queue:hold.
    const { gh, client } = harness();
    scriptRepo(gh, {
      prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [louis(1, '/queue release', NOW - 300_000)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    const r = await read(client, { ...advanced.cursor, pending: [], readAt: READ_AT });
    expect(r.world.commands).toEqual([]);
    const labelRemovals = step(r.world).actions.filter((a) => a.kind === 'label' && a.remove.includes('queue:hold'));
    expect(labelRemovals).toEqual([]);

    // Ordinary seen rollover (500 applied ids + 1 new applied id) also preserves ID 1 in seenRanges so it never replays.
    const fullSeen = Array.from({ length: 500 }, (_, i) => i + 1);
    const rolled = advanceCursor(
      { since: CURSOR.since, seen: fullSeen },
      [{ commentId: 501, target: 2, author: 'louistrue', authorCanWrite: true, body: '/queue status', grokRun: null, createdAt: NOW - 60_000 }],
      [],
    ).cursor;
    expect(rolled.seen).not.toContain(1);
    expect(rolled.seenRanges).toEqual([[1, 1]]);
    const rRolled = harness();
    scriptRepo(rRolled.gh, {
      prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [louis(1, '/queue release', NOW - 300_000)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    const rr = await read(rRolled.client, { ...rolled, readAt: READ_AT });
    expect(rr.world.commands).toEqual([]);
  });

  it('keeps manual pause and safety resume in separate conflict groups', async () => {
    const pauseCmd: Command = { commentId: 70, target: 'control', author: 'louistrue', authorCanWrite: false, body: '/queue pause', grokRun: null, createdAt: NOW - 120_000 };
    const safetyResume: Command = { commentId: 71, target: 'control', author: 'louistrue', authorCanWrite: true, body: '/queue resume safety', grokRun: null, createdAt: NOW - 60_000 };
    const afterSafety = advanceCursor(CURSOR, [pauseCmd, safetyResume], [70], [70], [], [71]).cursor;
    const tSafety = harness();
    scriptRepo(tSafety.gh, { policy: CONTROL, control: [louis(70, '/queue pause', NOW - 120_000), louis(71, '/queue resume safety', NOW - 60_000)] });
    const rSafety = await read(tSafety.client, afterSafety);
    expect(rSafety.expired).toEqual([]);
    expect(rSafety.world.commands.map((c) => c.commentId)).toEqual([70]);

    // In contrast, a newer manual /queue resume DOES supersede the older held /queue pause.
    const manualResume: Command = { commentId: 72, target: 'control', author: 'louistrue', authorCanWrite: true, body: '/queue resume', grokRun: null, createdAt: NOW - 60_000 };
    const afterManual = advanceCursor(CURSOR, [pauseCmd, manualResume], [70], [70], [], [72]).cursor;
    const tManual = harness();
    scriptRepo(tManual.gh, { policy: CONTROL, control: [louis(70, '/queue pause', NOW - 120_000), louis(72, '/queue resume', NOW - 60_000)] });
    const rManual = await read(tManual.client, afterManual);
    expect(rManual.world.commands).toEqual([]);
    expect(rManual.expired?.map((c) => c.commentId)).toEqual([70]);
  });

  const sixGrokCommits = () =>
    Array.from({ length: 6 }, (_, i) => ({
      commit: { oid: `g${i}`.padEnd(40, '0'), message: `fix: grok ${i}\n\nGrok-Bot-Run: run-${i}`, committedDate: iso(NOW - (6 - i) * 60_000) },
    }));
  const tickWith = async (
    storage: MemoryStorage,
    at: number,
    s: Parameters<typeof scriptRepo>[1],
    opts: { perm502?: boolean; grok?: boolean } = {},
  ) => {
    const { gh, client } = harness();
    scriptRepo(gh, {
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      ...(opts.grok ? { killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } } } : {}),
      ...(opts.perm502 ? { writers: [] } : {}),
      ...s,
    });
    if (opts.perm502) gh.on('GET', `${API}/collaborators/louistrue/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    gh.on('POST', /\/issues\/\d+\/(comments|labels)$/, { status: 201, body: {} });
    gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const res = await runTick({ storage, client, repo: REPO, now: () => at, grokManagerEnabled: opts.grok ?? false, budget: 200 });
    return { gh, report: res.report, mem: storage.data.get('memory') as ReturnType<typeof emptyMemory> };
  };

  it('prevents a delayed held /queue resume safety from clearing a newer safety pause, while still lifting an existing one', async () => {
    const movedMain = 'moved'.padEnd(40, '0');
    const storage = new MemoryStorage();
    const initMem = emptyMemory();
    initMem.baseSha = 'main'.padEnd(40, '0');
    storage.data.set('memory', initMem);
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });

    const r1 = await tickWith(storage, NOW, { main: movedMain, policy: CONTROL, control: [louis(90, '/queue resume safety', NOW - 60_000)] }, { perm502: true });
    expect([r1.report.ok, r1.mem.pause.safety?.cause]).toEqual([true, 'base-moved']);
    const r2 = await tickWith(storage, NOW + 5_000, { main: movedMain, policy: CONTROL, control: [louis(90, '/queue resume safety', NOW - 60_000)] });
    expect([r2.report.ok, r2.mem.pause.safety?.cause, r2.mem.baseSha]).toEqual([true, 'base-moved', 'main'.padEnd(40, '0')]);

    // Fresh /queue resume safety posted after the pause began still lifts it after transient 502 recovery.
    const both = [louis(90, '/queue resume safety', NOW - 60_000), louis(91, '/queue resume safety', NOW + 10_000)];
    await tickWith(storage, NOW + 15_000, { main: movedMain, policy: CONTROL, control: both }, { perm502: true });
    const r4 = await tickWith(storage, NOW + 20_000, { main: movedMain, policy: CONTROL, control: both });
    expect([r4.report.ok, r4.mem.pause.safety, r4.mem.baseSha]).toEqual([true, null, movedMain]);

    // Disabling (or switching) control_issue invalidates a held control command even when control is null and commentById can fetch it,
    // without posting an expiry reply to the replacement control issue.
    for (const [nextPolicy, expectedReplyIssue] of [
      [{ status: 200, body: POLICY_TEXT }, null], // control_issue: 0
      [{ status: 200, body: POLICY_TEXT.replace('control_issue: 0', 'control_issue: 99') }, 77],
    ] as const) {
      const ctlDisabled = new MemoryStorage();
      const m = emptyMemory();
      m.baseSha = movedMain;
      m.pause.safety = { kind: 'safety', cause: 'base-moved', reason: 'moved', since: NOW - 120_000 };
      ctlDisabled.data.set('memory', m);
      ctlDisabled.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      await tickWith(ctlDisabled, NOW, { main: movedMain, policy: CONTROL, control: [louis(910, '/queue resume safety', NOW - 60_000)] }, { perm502: true });
      const t2 = harness();
      scriptRepo(t2.gh, { main: movedMain, policy: nextPolicy, queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, control: null });
      t2.gh.on('GET', `${API}/issues/comments/910`, { status: 200, body: rest(910, '/queue resume safety', NOW - 60_000, 'User', 'louistrue') });
      t2.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
      const res2 = await runTick({ storage: ctlDisabled, client: t2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
      expect([res2.report.ok, (ctlDisabled.data.get('memory') as ReturnType<typeof emptyMemory>).pause.safety?.cause]).toEqual([true, 'base-moved']);
      expect(t2.gh.calls('POST', `${API}/issues/99/comments`)).toHaveLength(0);
      expect(t2.gh.calls('POST', `${API}/issues/77/comments`)).toHaveLength(expectedReplyIssue === 77 ? 1 : 0);
    }

    // Even when a reply backlog fills budget while control_issue is disabled (0), the invalidated control expiry must NOT leak onto a later #99.
    const backlog = new MemoryStorage();
    const bm = emptyMemory();
    bm.baseSha = movedMain;
    bm.pause.safety = { kind: 'safety', cause: 'base-moved', reason: 'moved', since: NOW - 120_000 };
    backlog.data.set('memory', bm);
    backlog.data.set('cursor', {
      since: CURSOR.since,
      seen: [],
      readAt: READ_AT,
      pending: [{ commentId: 911, target: 'control', author: 'louistrue', authorCanWrite: false, body: '/queue resume safety', grokRun: null, createdAt: NOW - 60_000, held: true, heldAt: { controlIssue: 77 } }],
      pendingReplies: [{ target: 1, kind: 'expired', ids: [[1, 20]] }],
    });
    const b1 = harness();
    scriptRepo(b1.gh, { main: movedMain, policy: { status: 200, body: POLICY_TEXT }, queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, control: null });
    b1.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    await runTick({ storage: backlog, client: b1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 15 });
    const cAfterDisable = backlog.data.get('cursor') as CommandCursor;
    expect((cAfterDisable.pending ?? []).map((c) => c.commentId)).not.toContain(911);
    expect(hasIdInRanges(cAfterDisable.evictedIds, 911)).toBe(true);
    expect((cAfterDisable.pendingReplies ?? []).some((g) => g.target === 'control' || hasIdInRanges(g.ids, 911))).toBe(false);
    const b2 = harness();
    scriptRepo(b2.gh, { main: movedMain, policy: { status: 200, body: POLICY_TEXT.replace('control_issue: 0', 'control_issue: 99') }, queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, control: [] });
    b2.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    await runTick({ storage: backlog, client: b2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 50 });
    expect(b2.gh.calls('POST', `${API}/issues/99/comments`)).toHaveLength(0);
  });

  it('prevents a delayed held /queue release from clearing a newer Grok budget hold', async () => {
    const commits = { nodes: sixGrokCommits() };
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });

    const r1 = await tickWith(storage, NOW, { prs: [rawPr(1, { commits, comments: { nodes: [louis(95, '/queue release', NOW - 60_000)] } })] }, { perm502: true, grok: true });
    expect([r1.report.ok, r1.mem.grok?.budgetHolds['1'] !== undefined]).toEqual([true, true]);
    const r2 = await tickWith(storage, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, commits, comments: { nodes: [louis(95, '/queue release', NOW - 60_000)] } })] }, { grok: true });
    expect([r2.report.ok, r2.mem.grok?.budgetHolds['1'] !== undefined, r2.mem.grok?.budgetAcks['1']]).toEqual([true, true, undefined]);
    expect(r2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);

    // A refused Grok-marked /queue release on an existing budget hold must NOT supersede a valid older held unmarked /queue release.
    const refStore = new MemoryStorage();
    const bm = emptyMemory();
    bm.grok = { budgetHolds: { '1': { reason: 'cap', since: NOW - 120_000 } }, budgetAcks: {}, retries: {} };
    refStore.data.set('memory', bm);
    refStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const pairNodes = [gql(301, '/queue release', NOW - 60_000, 'alice'), gql(302, '/queue release\n<!-- grok-bot-run: r-1 -->', NOW - 30_000, 'bob')];
    const priorHoldTl = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H-budget', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
      ],
    };
    const b1 = harness();
    scriptRepo(b1.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: priorHoldTl, commits, comments: { nodes: pairNodes } })] });
    b1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    b1.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    b1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: refStore, client: b1.client, repo: REPO, now: () => NOW, grokManagerEnabled: true, budget: 200 });
    const b2 = harness();
    scriptRepo(b2.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['alice', 'bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: priorHoldTl, commits, comments: { nodes: pairNodes } })] });
    b2.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 200, body: [] });
    b2.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    b2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: refStore, client: b2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: true, budget: 200 });
    expect((refStore.data.get('memory') as ReturnType<typeof emptyMemory>).grok?.budgetHolds['1']).toBeUndefined();
    expect(b2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(1);

    // Astra R7 #1: preceding /queue hold (#300) + held human /queue release (#301) + refused Grok /queue release (#302)
    // must NOT attach #300's label write confirmation range to #302 or supersede #301 on the next tick.
    const refHoldStore = new MemoryStorage();
    const bm2 = emptyMemory();
    bm2.grok = { budgetHolds: { '1': { reason: 'cap', since: NOW - 120_000 } }, budgetAcks: {}, retries: {} };
    refHoldStore.data.set('memory', bm2);
    refHoldStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const tripleNodes = [gql(300, '/queue hold', NOW - 90_000, 'bob'), ...pairNodes];
    const noHoldTl = {
      filteredCount: 1,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [{ __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } }],
    };
    const b3 = harness();
    scriptRepo(b3.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['bob'], prs: [rawPr(1, { timelineItems: noHoldTl, commits, comments: { nodes: tripleNodes } })] });
    b3.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    b3.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    b3.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    b3.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: refHoldStore, client: b3.client, repo: REPO, now: () => NOW, grokManagerEnabled: true, budget: 200, botLogin: 'queue-bot' });
    const botHoldTl = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H-bot300', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'queue-bot', __typename: 'Bot' } },
      ],
    };
    const b4 = harness();
    scriptRepo(b4.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['alice', 'bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: botHoldTl, commits, comments: { nodes: tripleNodes } })] });
    b4.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 200, body: [] });
    b4.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    b4.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: refHoldStore, client: b4.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: true, budget: 200, botLogin: 'queue-bot' });
    const afterB4 = refHoldStore.data.get('memory') as ReturnType<typeof emptyMemory>;
    expect([afterB4.grok?.budgetHolds['1'], afterB4.grok?.budgetAcks['1'] !== undefined, b4.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([undefined, true, 1]);

    // Astra R8 #1a: pending human `/queue hold` + refused Grok `/queue release` followed by `applyBudgets` clearing the
    // stale budget hold (no commits over budget) must NOT supersede the pending hold -> next tick sends 1 label ADD.
    const r8aStore = new MemoryStorage();
    const bm8a = emptyMemory();
    bm8a.grok = { budgetHolds: { '1': { reason: 'cap', since: NOW - 120_000 } }, budgetAcks: {}, retries: {} };
    r8aStore.data.set('memory', bm8a);
    r8aStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const r8aNodes = [gql(310, '/queue hold', NOW - 60_000, 'alice'), gql(311, '/queue release\n<!-- grok-bot-run: r-8a -->', NOW - 30_000, 'bob')];
    const h8a1 = harness();
    scriptRepo(h8a1.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['bob'], prs: [rawPr(1, { timelineItems: noHoldTl, commits: { nodes: [] }, comments: { nodes: r8aNodes } })] });
    h8a1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    h8a1.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h8a1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r8aStore, client: h8a1.client, repo: REPO, now: () => NOW, grokManagerEnabled: true, budget: 200 });
    expect((r8aStore.data.get('memory') as ReturnType<typeof emptyMemory>).grok?.budgetHolds['1']).toBeUndefined();
    const h8a2 = harness();
    scriptRepo(h8a2.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['alice', 'bob'], prs: [rawPr(1, { timelineItems: noHoldTl, commits: { nodes: [] }, comments: { nodes: r8aNodes } })] });
    h8a2.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    h8a2.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h8a2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r8aStore, client: h8a2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: true, budget: 200 });
    expect(h8a2.gh.calls('POST', `${API}/issues/1/labels`)).toHaveLength(1);

    // Astra R8 #1b: pending human `/queue release` + refused Grok `/queue release` + later human `/queue release` whose
    // DELETE returns 422 (clearing `budgetHolds['1']` in `postMemory`) must NOT record the refused Grok release as applied -> next tick sends 1 DELETE.
    const r8bStore = new MemoryStorage();
    const bm8b = emptyMemory();
    bm8b.grok = { budgetHolds: { '1': { reason: 'cap', since: NOW - 120_000 } }, budgetAcks: {}, retries: {} };
    r8bStore.data.set('memory', bm8b);
    r8bStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const r8bNodes = [
      gql(320, '/queue release', NOW - 60_000, 'alice'),
      gql(321, '/queue release\n<!-- grok-bot-run: r-8b -->', NOW - 40_000, 'bob'),
      gql(322, '/queue release', NOW - 20_000, 'bob'),
    ];
    const h8b1 = harness();
    scriptRepo(h8b1.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: priorHoldTl, commits, comments: { nodes: r8bNodes } })] });
    h8b1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    h8b1.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 422, body: { message: 'rejected' } });
    h8b1.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h8b1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r8bStore, client: h8b1.client, repo: REPO, now: () => NOW, grokManagerEnabled: true, budget: 200 });
    const h8b2 = harness();
    scriptRepo(h8b2.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['alice', 'bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: priorHoldTl, commits, comments: { nodes: r8bNodes } })] });
    h8b2.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 200, body: [] });
    h8b2.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h8b2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r8bStore, client: h8b2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: true, budget: 200 });
    expect(h8b2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(1);

    // Astra R9 #1: human `/queue hold` (200) + pending human `/queue release` (perm 502) + refused Grok `/queue release`
    // + later human `/queue release` (422) preserves continuity for the earlier hold ADD -> next tick sends 1 DELETE.
    const r9Store = new MemoryStorage();
    const bm9 = emptyMemory();
    bm9.grok = { budgetHolds: { '1': { reason: 'cap', since: NOW - 120_000 } }, budgetAcks: {}, retries: {} };
    r9Store.data.set('memory', bm9);
    r9Store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const r9Nodes = [
      gql(330, '/queue hold', NOW - 90_000, 'bob'),
      gql(331, '/queue release', NOW - 60_000, 'alice'),
      gql(332, '/queue release\n<!-- grok-bot-run: r-9 -->', NOW - 40_000, 'bob'),
      gql(333, '/queue release', NOW - 20_000, 'bob'),
    ];
    const h9a = harness();
    scriptRepo(h9a.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['bob'], prs: [rawPr(1, { timelineItems: noHoldTl, commits, comments: { nodes: r9Nodes } })] });
    h9a.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    h9a.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    h9a.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 422, body: { message: 'rejected' } });
    h9a.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h9a.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r9Store, client: h9a.client, repo: REPO, now: () => NOW, grokManagerEnabled: true, budget: 200, botLogin: 'queue-bot' });
    const h9b = harness();
    scriptRepo(h9b.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['alice', 'bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: botHoldTl, commits, comments: { nodes: r9Nodes } })] });
    h9b.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 200, body: [] });
    h9b.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h9b.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r9Store, client: h9b.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: true, budget: 200, botLogin: 'queue-bot' });
    expect(h9b.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(1);

    // Astra R10 #1: reordered sequence — human `/queue hold` (200) -> refused Grok `/queue release` -> human `/queue release` (422)
    // -> pending human `/queue release` (#334, perm 502) preserves continuity for the earlier hold ADD -> next tick sends 1 DELETE.
    const r10Store = new MemoryStorage();
    const bm10 = emptyMemory();
    bm10.grok = { budgetHolds: { '1': { reason: 'cap', since: NOW - 120_000 } }, budgetAcks: {}, retries: {} };
    r10Store.data.set('memory', bm10);
    r10Store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const r10Nodes = [
      gql(330, '/queue hold', NOW - 90_000, 'bob'),
      gql(332, '/queue release\n<!-- grok-bot-run: r-10 -->', NOW - 60_000, 'bob'),
      gql(333, '/queue release', NOW - 40_000, 'bob'),
      gql(334, '/queue release', NOW - 20_000, 'alice'),
    ];
    const h10a = harness();
    scriptRepo(h10a.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['bob'], prs: [rawPr(1, { timelineItems: noHoldTl, commits, comments: { nodes: r10Nodes } })] });
    h10a.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    h10a.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    h10a.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 422, body: { message: 'rejected' } });
    h10a.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h10a.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r10Store, client: h10a.client, repo: REPO, now: () => NOW, grokManagerEnabled: true, budget: 200, botLogin: 'queue-bot' });
    const h10b = harness();
    scriptRepo(h10b.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } }, writers: ['alice', 'bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: botHoldTl, commits, comments: { nodes: r10Nodes } })] });
    h10b.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 200, body: [] });
    h10b.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    h10b.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: r10Store, client: h10b.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: true, budget: 200, botLogin: 'queue-bot' });
    expect(h10b.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(1);
  });

  it('prevents an older /queue resume safety from clearing a newer safety pause even when the control issue read as null first', async () => {
    const movedMain = 'moved2'.padEnd(40, '0');
    const storage = new MemoryStorage();
    const initMem = emptyMemory();
    initMem.baseSha = 'main'.padEnd(40, '0');
    storage.data.set('memory', initMem);
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });

    const r1 = await tickWith(storage, NOW, { main: movedMain, policy: CONTROL, control: null });
    expect(r1.mem.pause.safety?.cause).toBe('base-moved');
    // Even if permission succeeds immediately on Tick 2 (no 502), an older /queue resume safety must NOT lift the newer pause.
    const rImmediate = await tickWith(storage, NOW + 3_000, { main: movedMain, policy: CONTROL, control: [louis(93, '/queue resume safety', NOW - 60_000)] });
    expect([rImmediate.report.ok, rImmediate.mem.pause.safety?.cause]).toEqual([true, 'base-moved']);
    await tickWith(storage, NOW + 5_000, { main: movedMain, policy: CONTROL, control: [louis(92, '/queue resume safety', NOW - 60_000)] }, { perm502: true });
    const r3 = await tickWith(storage, NOW + 10_000, { main: movedMain, policy: CONTROL, control: [louis(92, '/queue resume safety', NOW - 60_000)] });
    expect([r3.report.ok, r3.mem.pause.safety?.cause]).toEqual([true, 'base-moved']);

    // Same-second stale resume (12:00:00) must not clear a 12:00:00.800 safety pause despite 900ms HTTP Date truncation, while 12:00:01 still lifts it.
    const subSec = new MemoryStorage();
    const subMem = emptyMemory();
    subMem.baseSha = 'main'.padEnd(40, '0');
    subSec.data.set('memory', subMem);
    subSec.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const s1 = await tickWith(subSec, NOW + 800, { main: movedMain, policy: CONTROL, control: null });
    expect(s1.mem.pause.safety?.since).toBe(NOW + 800);
    const dateHdr = { date: new Date(NOW + 5_000).toUTCString() };
    const s2 = await tickWith(subSec, NOW + 5_900, { main: movedMain, policy: CONTROL, graphqlHeaders: dateHdr, control: [louis(94, '/queue resume safety', NOW)] });
    expect(s2.mem.pause.safety?.cause).toBe('base-moved');
    const s3 = await tickWith(subSec, NOW + 6_900, { main: movedMain, policy: CONTROL, graphqlHeaders: { date: new Date(NOW + 6_000).toUTCString() }, control: [louis(94, '/queue resume safety', NOW), louis(95, '/queue resume safety', NOW + 1_000)] });
    expect(s3.mem.pause.safety).toBeNull();
  });

  it('prevents a waiting-to-held /queue release from clearing a Grok budget hold created while deferred', async () => {
    const commits = { nodes: sixGrokCommits() };
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });

    const r1 = await tickWith(storage, NOW, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] }, commits, comments: { nodes: [louis(96, '/queue release', NOW - 60_000)] } })] }, { grok: true });
    expect(r1.mem.grok?.budgetHolds['1']).toBeDefined();
    await tickWith(storage, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, commits, comments: { nodes: [louis(96, '/queue release', NOW - 60_000)] } })] }, { perm502: true, grok: true });
    const r3 = await tickWith(storage, NOW + 10_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, commits, comments: { nodes: [louis(96, '/queue release', NOW - 60_000)] } })] }, { grok: true });
    expect([r3.report.ok, r3.mem.grok?.budgetHolds['1'] !== undefined, r3.mem.grok?.budgetAcks['1']]).toEqual([true, true, undefined]);
    expect(r3.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
  });

  it('prevents a delayed held /queue release from removing a queue:hold label added directly while held', async () => {
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });

    await tickWith(storage, NOW, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }] }, comments: { nodes: [louis(97, '/queue release', NOW - 60_000)] } })] }, { perm502: true });
    const r2 = await tickWith(storage, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [louis(97, '/queue release', NOW - 60_000)] } })] });
    expect(r2.report.ok).toBe(true);
    expect(r2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
    expect(r2.gh.calls('POST', `${API}/issues/1/comments`).map((c) => (c.body as { body: string }).body)).toEqual([
      expect.stringContaining('No action was taken'),
    ]);

    // Also when Tick 1 had null labels, Tick 2 confirmed label absence despite an unrelated null file node, and Tick 3 added queue:hold directly.
    const s2 = new MemoryStorage();
    s2.data.set('memory', emptyMemory());
    s2.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    await tickWith(s2, NOW, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] }, comments: { nodes: [louis(98, '/queue release', NOW - 60_000)] } })] }, { perm502: true });
    await tickWith(s2, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }] }, files: { pageInfo: { hasNextPage: false }, nodes: [null] }, comments: { nodes: [louis(98, '/queue release', NOW - 60_000)] } })] }, { perm502: true });
    const rInc = await tickWith(s2, NOW + 10_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [louis(98, '/queue release', NOW - 60_000)] } })] });
    expect(rInc.report.ok).toBe(true);
    expect(rInc.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);

    // And fail closed directly after Tick 1 null labels + 502 (or permission-OK deferral) if a maintainer adds queue:hold before Tick 2 recovers.
    for (const [id, perm502] of [[99, true], [100, false]] as const) {
      const s = new MemoryStorage();
      s.data.set('memory', emptyMemory());
      s.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      await tickWith(s, NOW, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] }, comments: { nodes: [louis(id, '/queue release', NOW - 60_000)] } })] }, { perm502 });
      const rUnk = await tickWith(s, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [louis(id, '/queue release', NOW - 60_000)] } })] });
      expect([rUnk.report.ok, rUnk.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
    }

    // And if a held release temporarily comes back with databaseId: null (and commentById 502s), it must keep its safeguards and not delete a newer UI hold.
    const sNullId = new MemoryStorage();
    sNullId.data.set('memory', emptyMemory());
    sNullId.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    await tickWith(sNullId, NOW, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }] }, comments: { nodes: [louis(101, '/queue release', NOW - 60_000)] } })] }, { perm502: true });
    await tickWith(sNullId, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }] }, comments: { nodes: [{ ...louis(101, '/queue release', NOW - 60_000), databaseId: null }] } })] });
    const rNullId = await tickWith(sNullId, NOW + 10_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [louis(101, '/queue release', NOW - 60_000)] } })] });
    expect([rNullId.report.ok, rNullId.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Editing a held /queue release into /queue priority hotfix before recovery must evaluate supersession on the refreshed body, not the stale one.
    const sEdit = new MemoryStorage();
    sEdit.data.set('memory', emptyMemory());
    sEdit.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    await tickWith(sEdit, NOW, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }] }, comments: { nodes: [louis(102, '/queue release', NOW - 60_000)] } })] }, { perm502: true });
    const rEdit = await tickWith(sEdit, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [{ ...louis(102, '/queue priority hotfix', NOW - 60_000), updatedAt: iso(NOW + 1_000) }] } })] });
    expect([rEdit.report.ok, rEdit.mem.priorities['1']]).toEqual([true, 'hotfix']);
  });

  it('allows a newer held /queue release or /queue resume to apply after an older conflicting command succeeds', async () => {
    const runPair = async (s: MemoryStorage, at: number, repo: Parameters<typeof scriptRepo>[1], alice502: boolean, labelStatus = 201) => {
      const { gh, client } = harness();
      scriptRepo(gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, writers: ['bob', ...(alice502 ? [] : ['alice'])], ...repo });
      if (alice502) gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
      gh.on('POST', /\/issues\/\d+\/labels$/, { status: labelStatus, body: {} });
      gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
      gh.on('DELETE', /\/issues\/\d+\/labels\//, { status: 200, body: [] });
      gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: s, client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
      return { gh, report: res.report, mem: s.data.get('memory') as ReturnType<typeof emptyMemory> };
    };
    const prStore = new MemoryStorage();
    prStore.data.set('memory', emptyMemory());
    prStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const holdNodes = [gql(10, '/queue hold', NOW - 120_000, 'bob'), gql(11, '/queue release', NOW - 60_000, 'alice')];
    const h1 = await runPair(prStore, NOW, { prs: [rawPr(1, { comments: { nodes: holdNodes } })] }, true);
    expect(h1.gh.calls('POST', `${API}/issues/1/labels`)).toHaveLength(1);
    const botHoldTimeline = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H-bot', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'queue-bot', __typename: 'Bot' } },
      ],
    };
    const h2 = await runPair(prStore, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: botHoldTimeline, comments: { nodes: holdNodes } })] }, false);
    expect([h2.report.ok, h2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // When the older /queue hold write FAILS (422), a later direct UI hold must NOT be deleted when permission recovers.
    const failStore = new MemoryStorage();
    failStore.data.set('memory', emptyMemory());
    failStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    await runPair(failStore, NOW, { prs: [rawPr(1, { comments: { nodes: holdNodes } })] }, true, 422);
    const f2 = await runPair(failStore, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: holdNodes } })] }, false);
    expect([f2.report.ok, f2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // When an older /queue release confirms removal while a newer /queue release is held, a re-applied UI hold must NOT be deleted on recovery.
    const remStore = new MemoryStorage();
    remStore.data.set('memory', emptyMemory());
    remStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const twoReleases = [gql(12, '/queue release', NOW - 120_000, 'bob'), gql(13, '/queue release', NOW - 60_000, 'alice')];
    const oldHoldTl = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H-old', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
      ],
    };
    const r1 = await runPair(remStore, NOW, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: oldHoldTl, comments: { nodes: twoReleases } })] }, true);
    expect(r1.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(1);
    const r2 = await runPair(remStore, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: oldHoldTl, comments: { nodes: twoReleases } })] }, false);
    expect([r2.report.ok, r2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Crash recovery after DELETE (422 or 200) must not send a second DELETE nor falsely confirm release; ambiguous DELETE drops also fail closed.
    const crashRem = new MemoryStorage();
    crashRem.data.set('memory', emptyMemory());
    crashRem.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    crashRem.crashOnPut(3);
    const cFail = harness();
    scriptRepo(cFail.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, writers: ['bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: oldHoldTl, comments: { nodes: twoReleases } })] });
    cFail.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    cFail.gh.on('DELETE', /\/issues\/\d+\/labels\//, { status: 422, body: { message: 'Validation Failed' } });
    cFail.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    cFail.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: crashRem, client: cFail.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect(cFail.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(1);
    const cr2 = await runPair(crashRem, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: twoReleases } })] }, false);
    expect([cr2.report.recovered, cr2.report.ok, cr2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, true, 0]);
    expect(cr2.gh.calls('POST', `${API}/issues/1/comments`).map((c) => (c.body as { body: string }).body)).toContainEqual(
      expect.stringContaining('`/queue release` outcome could not be verified'),
    );

    for (const delReply of [() => { throw new Error('connection reset after delete'); }, { status: 502, body: { message: 'Bad Gateway' } }] as const) {
      const dropRem = new MemoryStorage();
      dropRem.data.set('memory', emptyMemory());
      dropRem.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const dRem = harness();
      scriptRepo(dRem.gh, { queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } }, writers: ['bob'], prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: twoReleases } })] });
      dRem.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
      dRem.gh.on('DELETE', /\/issues\/\d+\/labels\//, delReply);
      dRem.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
      dRem.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage: dropRem, client: dRem.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
      const dRem2 = await runPair(dropRem, NOW + 5_000, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: twoReleases } })] }, false);
      expect([dRem2.report.ok, dRem2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
    }

    const ctlStore = new MemoryStorage();
    ctlStore.data.set('memory', emptyMemory());
    ctlStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const ctlNodes = [gql(20, '/queue pause', NOW - 120_000, 'bob'), gql(21, '/queue resume', NOW - 60_000, 'alice')];
    const p1 = await runPair(ctlStore, NOW, { policy: CONTROL, control: ctlNodes }, true);
    expect(p1.mem.pause.manual).not.toBeNull();
    const p2 = await runPair(ctlStore, NOW + 5_000, { policy: CONTROL, control: ctlNodes }, false);
    expect([p2.report.ok, p2.mem.pause.manual]).toEqual([true, null]);
  });

  it('preserves unsent overflow replies across ticks when the request budget runs out', async () => {
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const restBatch = Array.from({ length: 210 }, (_, i) => rest(500 + i, '/queue hold', NOW - 250_000 + i * 1_000, 'User', 'louistrue'));
    const runOverflow = async (at: number, withRest: boolean) => {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] }, comments: { nodes: withRest ? [null] : [] } })] });
      if (withRest) gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: restBatch });
      gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage, client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 150 });
      return { res, sent: gh.calls('POST', `${API}/issues/1/comments`).length };
    };
    const t1 = await runOverflow(NOW, true);
    expect(t1.sent).toBeGreaterThan(0);
    expect(t1.sent).toBeLessThan(160);
    expect(t1.res.pendingWork).toBe(true);
    const t2 = await runOverflow(NOW + 5_000, false);
    expect(t1.sent + t2.sent).toBe(160);
    expect((storage.data.get('cursor') as { pendingReplies?: unknown[] }).pendingReplies).toBeUndefined();
    const t3 = await runOverflow(NOW + 10_000, false);
    expect(t3.sent).toBe(0);

    // 2,000 existing unsent replies + 1 new expiry must start draining from ID 1 (never dropping oldest replies).
    const deep = new MemoryStorage();
    deep.data.set('memory', emptyMemory());
    deep.data.set('cursor', {
      since: NOW - 7_200_000,
      seen: [],
      readAt: READ_AT,
      pending: [{ commentId: 2_001, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue hold', grokRun: null, createdAt: NOW - 3_601_000, held: true }],
      pendingReplies: [{ target: 1, kind: 'expired', ids: [[1, 2_000]] }],
    });
    const d1 = harness();
    scriptRepo(d1.gh, { prs: [rawPr(1)] });
    d1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    d1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const dRes = await runTick({ storage: deep, client: d1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 20 });
    expect(dRes.report.actions.find((a) => a.kind === 'comment')?.detail).toContain('reply to 1');
    expect((deep.data.get('cursor') as { pendingReplies?: Array<{ ids: [number, number][] }> }).pendingReplies?.[0].ids[0][1]).toBe(2_001);

    // Crash right after an expiry reply POST succeeds (before persisting 'done'): journal recovery must NOT post a duplicate.
    const crashStore = new MemoryStorage();
    crashStore.data.set('memory', emptyMemory());
    crashStore.data.set('cursor', {
      since: NOW - 7_200_000,
      seen: [],
      readAt: READ_AT,
      pending: [{ commentId: 45, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue hold', grokRun: null, createdAt: NOW - 3_601_000, held: true }],
    });
    crashStore.crashOnPut(3);
    const c1 = harness();
    scriptRepo(c1.gh, { prs: [] });
    c1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    await runTick({ storage: crashStore, client: c1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 50 });
    expect(c1.gh.calls('POST', `${API}/issues/1/comments`)).toHaveLength(1);
    const postedBeforeCrash = (c1.gh.calls('POST', `${API}/issues/1/comments`)[0].body as { body: string }).body;
    const c2 = harness();
    scriptRepo(c2.gh, { prs: [] });
    c2.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [{ id: 999, body: postedBeforeCrash, created_at: iso(NOW), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    c2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const cRes2 = await runTick({ storage: crashStore, client: c2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 50 });
    expect([cRes2.report.recovered, cRes2.report.ok, c2.gh.calls('POST', `${API}/issues/1/comments`).length]).toEqual([true, true, 0]);

    // Ambiguous transport drops and gateway 502s on an expiry/eviction reply POST defer to recovery:
    // if the reply already landed, recovery records done with 0 duplicate POSTs; if absent, recovery sends it once and clears pendingReplies (#13786).
    for (const [id, postReply, landed] of [
      [46, () => { throw new Error('connection reset after write'); }, true],
      [47, { status: 502, body: { message: 'Bad Gateway' } }, false],
    ] as const) {
      const dropStore = new MemoryStorage();
      dropStore.data.set('memory', emptyMemory());
      dropStore.data.set('cursor', {
        since: NOW - 7_200_000,
        seen: [],
        readAt: READ_AT,
        ...(landed
          ? { pending: [{ commentId: id, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue hold', grokRun: null, createdAt: NOW - 3_601_000, held: true }] }
          : { pendingReplies: [{ target: 1, kind: 'evicted' as const, ids: [[id, id]] as [number, number][] }] }),
      });
      const dDrop = harness();
      scriptRepo(dDrop.gh, { prs: [] });
      dDrop.gh.on('POST', `${API}/issues/1/comments`, postReply);
      const rDrop1 = await runTick({ storage: dropStore, client: dDrop.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 50 });
      expect([rDrop1.report.ok, (dropStore.data.get('cursor') as CommandCursor).pendingReplies !== undefined]).toEqual([false, true]);
      const dDrop2 = harness();
      scriptRepo(dDrop2.gh, { prs: [] });
      const landedBody = `<!-- queue-bot -->\nNo action was taken: this command could not be verified before it expired. Post a fresh comment to retry.\n<!-- queue-bot:reply-to=${id} -->`;
      dDrop2.gh.on('GET', `${API}/issues/1/comments`, {
        status: 200,
        body: landed ? [{ id: 998, body: landedBody, created_at: iso(NOW), user: { login: 'queue-bot[bot]', type: 'Bot' } }] : [],
      });
      dDrop2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      const rDrop2 = await runTick({ storage: dropStore, client: dDrop2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 50, botLogin: 'queue-bot' });
      expect([rDrop2.report.recovered, rDrop2.report.ok, dDrop2.gh.calls('POST', `${API}/issues/1/comments`).length, (dropStore.data.get('cursor') as CommandCursor).pendingReplies]).toEqual([true, true, landed ? 0 : 1, undefined]);
    }

    const fifoStore = new MemoryStorage();
    fifoStore.data.set('memory', emptyMemory());
    fifoStore.data.set('cursor', {
      since: NOW - 7_200_000,
      seen: [],
      readAt: READ_AT,
      pendingReplies: [
        { target: 1, kind: 'expired', ids: [[1, 1], [3, 3]] },
        { target: 2, kind: 'expired', ids: [[2, 2]] },
      ],
    });
    const f1 = harness();
    f1.gh.on('POST', /\/issues\/[12]\/comments$/, { status: 201, body: {} });
    const stubRead: NonNullable<Parameters<typeof runTick>[0]['readWorld']> = async (opts) => ({
      world: { now: opts.now, base: { ref: 'main', sha: 'main'.padEnd(40, '0'), tree: 'tree'.padEnd(40, '0') }, policy: parsePolicy(POLICY_TEXT), switches: { queueEnabled: false, grokKill: 'on' }, prs: [], queueRefs: [], runs: [], commands: [], memory: opts.memory },
      meta: new Map(),
      grokCommits: [],
      requests: 0,
    });
    const fRes = await runTick({ storage: fifoStore, client: f1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 2, readWorld: stubRead });
    expect(fRes.report.actions.map((a) => a.detail)).toEqual([
      expect.stringContaining('commented on #1 (reply to 1)'),
      expect.stringContaining('commented on #2 (reply to 2)'),
    ]);
  });

  it('expires aged held commands before refresh even if permission recovers on the expiry tick', async () => {
    const agedHeld = { commentId: 45, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue release', grokRun: null, createdAt: NOW - 3_601_000, held: true as const };
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [louis(45, '/queue release', NOW - 3_601_000)] } })] });
    const r = await read(client, { ...CURSOR, since: NOW - 7_200_000, pending: [agedHeld] });
    expect(r.world.commands).toEqual([]);
    expect(r.held).toEqual([]);
    expect(r.expired?.map((c) => c.commentId)).toEqual([45]);
  });

  it('prevents an older held /queue release from reversing a newer applied /queue hold once permission recovers', async () => {
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const t1 = harness();
    scriptRepo(t1.gh, {
      prs: [rawPr(1, { comments: { nodes: [gql(10, '/queue release', NOW - 120_000, 'alice'), gql(11, '/queue hold', NOW - 60_000, 'bob')] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    t1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    t1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    t1.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    t1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    t1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const r1 = await runTick({ storage, client: t1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect(r1.report.ok).toBe(true);
    expect(t1.gh.calls('POST', `${API}/issues/1/labels`)).toHaveLength(1); // bob's hold applied

    // Tick 2: alice's permission recovers; her older /queue release must NOT remove queue:hold.
    const t2 = harness();
    scriptRepo(t2.gh, {
      prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, comments: { nodes: [gql(10, '/queue release', NOW - 120_000, 'alice'), gql(11, '/queue hold', NOW - 60_000, 'bob')] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    t2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    t2.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    t2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    t2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const r2 = await runTick({ storage, client: t2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect(r2.report.ok).toBe(true);
    expect(t2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0); // hold preserved
    const replies2 = t2.gh.calls('POST', `${API}/issues/1/comments`).map((r) => (r.body as { body: string }).body);
    expect(replies2).toEqual([expect.stringContaining('No action was taken')]);
  });

  it('does not hold /queue status on transient permission errors', async () => {
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { comments: { nodes: [gql(55, '/queue status', NOW - 60_000, 'visitor')] } })] });
    gh.on('GET', `${API}/collaborators/visitor/permission`, { status: 502, body: { message: 'Bad Gateway' } });
    const r = await read(client);
    expect(r.held).toEqual([]);
    expect(r.world.commands.map((c) => c.commentId)).toEqual([55]);
  });

  it('records head observation time per GraphQL page so page-2 PRs cannot bind earlier comments', async () => {
    const page1Date = NOW;
    const page2Date = NOW + 3_000;
    const pr1 = rawPr(1, { files: WF_FILES });
    const pr2 = rawPr(2, { files: WF_FILES });
    const { gh: pgGh, client: pgClient } = harness();
    pgGh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: 'main'.padEnd(40, '0') } } });
    pgGh.on('GET', `${API}/git/commits/${'main'.padEnd(40, '0')}`, { status: 200, body: { sha: 'main'.padEnd(40, '0'), tree: { sha: 'tree'.padEnd(40, '0') } } });
    pgGh.on('GET', `${API}/contents/.github/queue-bot.yml`, { status: 200, body: POLICY_TEXT });
    pgGh.on('GET', `${API}/collaborators/louistrue/permission`, { status: 200, body: { permission: 'write' } });
    pgGh.on('GET', `${API}/git/matching-refs/heads/queue/main/`, { status: 200, body: [] });
    pgGh.on('GET', `${API}/git/matching-refs/heads/queue-build/main/`, { status: 200, body: [] });
    pgGh.on('GET', `${API}/actions/variables/QUEUE_ENABLED`, { status: 200, body: { name: 'QUEUE_ENABLED', value: 'false' } });
    pgGh.on('GET', `${API}/actions/variables/GROK_BOT_KILL_SWITCH`, { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } });
    pgGh.on('GET', `${API}/issues`, { status: 200, body: [] });
    pgGh.on('POST', '/graphql',
      { status: 200, headers: { date: new Date(page1Date).toUTCString() }, body: { data: { repository: { pullRequests: { pageInfo: { hasNextPage: true, endCursor: 'p1' }, nodes: [pr1] } } } } },
      { status: 200, headers: { date: new Date(page2Date).toUTCString() }, body: { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [pr2] } } } } },
    );
    const r1 = await readWorld({ client: pgClient, repo: REPO, memory: emptyMemory(), now: NOW, cursor: CURSOR, pageSize: 1 });
    expect(r1.heads?.['1'].at).toBe(page1Date + 1_000);
    expect(r1.heads?.['2'].at).toBe(page2Date + 1_000);
    // Comment at page1Date + 1s (before page 2 was observed at page2Date) must NOT bind to PR #2 on the next tick.
    const next = harness();
    scriptRepo(next.gh, { prs: [rawPr(2, { files: WF_FILES, comments: { nodes: [louis(60, APPROVE, page1Date + 1_000)] } })] });
    const r2 = await readWorld({ client: next.client, repo: REPO, memory: emptyMemory(), now: page2Date + 10_000, cursor: { ...CURSOR, heads: r1.heads } });
    expect(r2.world.prs[0].workflowApproval?.atHeadSha).toBe('');
  });

  it('preserves held classification across partial reads even for commands that already had authorCanWrite: true', async () => {
    const heldCmd: Command = { commentId: 30, target: 2, author: 'louistrue', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: NOW - 60_000 };
    // Tick 1: PR #2 is not read in part, commentById(30) returns 502 -> becomes held despite authorCanWrite: true.
    const tHold = harness();
    scriptRepo(tHold.gh, { prs: [rawPr(1)] });
    tHold.gh.on('GET', `${API}/issues/comments/30`, { status: 502, body: { message: 'Bad Gateway' } });
    const rHold = await read(tHold.client, { ...CURSOR, pending: [heldCmd] });
    expect(rHold.held?.map((c) => c.commentId)).toEqual([30]);
    const saved = advanceCursor(CURSOR, rHold.held ?? [], [30], [30]).cursor;

    // Next tick: PR #2 is now read in part -> command 30 stays held (not waiting), and expires once past READ_HORIZON_MS.
    const tPartial = harness();
    scriptRepo(tPartial.gh, { prs: [rawPr(2, { labels: { nodes: [null, { name: 'queue' }] } })] });
    const rPartialFresh = await read(tPartial.client, saved);
    expect(rPartialFresh.world.commands).toEqual([]);
    expect(rPartialFresh.held?.map((c) => c.commentId)).toEqual([30]);

    const tPartialOld = harness();
    scriptRepo(tPartialOld.gh, { prs: [rawPr(2, { labels: { nodes: [null, { name: 'queue' }] } })] });
    const rPartialOld = await readWorld({ client: tPartialOld.client, repo: REPO, memory: emptyMemory(), now: NOW + 3_600_000, cursor: saved });
    expect(rPartialOld.world.commands).toEqual([]);
    expect(rPartialOld.held).toEqual([]);
    expect(rPartialOld.expired?.map((c) => c.commentId)).toEqual([30]);
  });

  it('never replays evicted commands even when an overflow exceeds CURSOR_MAX (500), without suppressing unseen gap ids', async () => {
    const count = 551; // 501 evicted (> CURSOR_MAX = 500), 50 kept in pending
    const cmds: Command[] = Array.from({ length: count }, (_, i) => ({
      commentId: i + 1,
      target: 1,
      author: 'louistrue',
      authorCanWrite: true,
      body: '/queue hold',
      grokRun: null,
      createdAt: NOW - 600_000 + i * 100,
    }));
    const advanced = advanceCursor({ since: CURSOR.since, seen: [] }, cmds, cmds.map((c) => c.commentId));
    expect(advanced.evicted).toHaveLength(501);
    expect(advanced.cursor.seen).not.toContain(1); // rolled off seen.slice(-500)
    expect(advanced.cursor.evictedIds).toEqual([[1, 501]]);

    // Next read still lists comment 1..501 via REST, yet none of them are re-collected.
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: [null, { name: 'queue' }] }, comments: { nodes: [null] } })] });
    gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [rest(1, '/queue hold', NOW - 600_000, 'User', 'louistrue'), rest(501, '/queue hold', NOW - 550_000, 'User', 'louistrue')],
    });
    const next = await read(client, { ...advanced.cursor, readAt: READ_AT });
    expect(next.world.commands.map((c) => c.commentId)).not.toContain(1);
    expect(next.world.commands.map((c) => c.commentId)).not.toContain(501);
    expect(next.world.commands).toHaveLength(PENDING_MAX);

    // Evicting ID 10 alone must NOT suppress a previously unseen gap ID 9.
    const gapCmds: Command[] = [
      { commentId: 10, target: 1, author: 'louistrue', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: NOW - 200_000 },
      ...Array.from({ length: PENDING_MAX }, (_, i): Command => ({
        commentId: 20 + i,
        target: 1,
        author: 'louistrue',
        authorCanWrite: true,
        body: '/queue hold',
        grokRun: null,
        createdAt: NOW - 100_000 + i * 1_000,
      })),
    ];
    const gapAdv = advanceCursor({ since: CURSOR.since, seen: [] }, gapCmds, gapCmds.map((c) => c.commentId));
    expect(gapAdv.cursor.evictedIds).toEqual([[10, 10]]);
    const gapRead = harness();
    scriptRepo(gapRead.gh, { prs: [rawPr(1, { comments: { nodes: [louis(9, '/queue hold', NOW - 210_000), louis(10, '/queue hold', NOW - 200_000)] } })] });
    const rGap = await read(gapRead.client, { ...gapAdv.cursor, readAt: READ_AT });
    expect(rGap.world.commands.map((c) => c.commentId)).toContain(9);
    expect(rGap.world.commands.map((c) => c.commentId)).not.toContain(10);
  });

  it('caps CommandCursor.floors at 200 entries, prioritizing freshly capped PRs and newest floors', async () => {
    const manyFloors = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [String(100 + i), READ_AT - (205 - i) * 1_000]));
    const { gh, client } = harness();
    // PR list is incomplete (null node), and PR #1 is freshly capped by REST.
    scriptRepo(gh, { prs: [null, rawPr(1, { comments: { nodes: [null] } })] });
    gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [rest(1001, 'chatter')],
      headers: { link: `<https://api.github.com${API}/issues/1/comments?page=2>; rel="next"` },
    });
    const r = await read(client, { ...CURSOR, floors: manyFloors });
    const keys = Object.keys(r.floors ?? {});
    expect(keys).toHaveLength(200);
    expect(r.floors?.['1']).toBe(READ_AT); // freshly capped PR kept first
    expect(r.floors?.['304']).toBeDefined(); // newest carry-over kept
    expect(r.floors?.['100']).toBeUndefined(); // oldest carry-overs evicted
  });

  it('uses the GraphQL HTTP Date header for the comment cut and readAt when present, avoiding clock skew', async () => {
    // GitHub's clock is 30s behind the worker's NOW: a comment at NOW - 15s postdates GitHub's Date and must be excluded.
    const serverBehind = NOW - 30_000;
    const behind = harness();
    scriptRepo(behind.gh, {
      prs: [wfPr([louis(4, '/queue hold', serverBehind - 1_000), louis(5, APPROVE, serverBehind)])],
      graphqlHeaders: { date: new Date(serverBehind).toUTCString() },
    });
    const rBehind = await read(behind.client, HEADS);
    expect(rBehind.world.commands.map((c) => c.commentId)).toEqual([4]);
    expect(rBehind.world.prs[0].workflowApproval).toBeNull();
    expect(rBehind.readAt).toBe(serverBehind - 300_000);

    // GitHub's clock is 30s ahead of the worker's NOW: a comment at NOW + 10s predates GitHub's Date and IS admitted.
    const serverAhead = NOW + 30_000;
    const ahead = harness();
    scriptRepo(ahead.gh, {
      prs: [wfPr([louis(6, '/queue hold', NOW + 10_000)])],
      graphqlHeaders: { date: new Date(serverAhead).toUTCString() },
    });
    const rAhead = await read(ahead.client, HEADS);
    expect(rAhead.world.commands.map((c) => c.commentId)).toEqual([6]);
    expect(rAhead.readAt).toBe(serverAhead - 300_000);

    // First-boot clock skew: GitHub 30s ahead must not replay a command posted 5s before boot; GitHub 30s behind must not lose one posted 5s after boot.
    const bootAhead = new MemoryStorage();
    const bA1 = await tickWith(bootAhead, NOW, { graphqlHeaders: { date: new Date(NOW + 30_000).toUTCString() }, prs: [rawPr(1, { comments: { nodes: [louis(701, '/queue hold', NOW + 25_000)] } })] });
    expect(bA1.report.commands).toEqual([]);
    const bA2 = await tickWith(bootAhead, NOW + 10_000, { graphqlHeaders: { date: new Date(NOW + 40_000).toUTCString() }, prs: [rawPr(1, { comments: { nodes: [louis(701, '/queue hold', NOW + 25_000)] } })] });
    expect(bA2.report.commands).toEqual([]);

    const bootBehind = new MemoryStorage();
    await tickWith(bootBehind, NOW, { graphqlHeaders: { date: new Date(NOW - 30_000).toUTCString() }, prs: [rawPr(1)] });
    const bB2 = await tickWith(bootBehind, NOW + 10_000, { graphqlHeaders: { date: new Date(NOW - 20_000).toUTCString() }, prs: [rawPr(1, { comments: { nodes: [louis(702, '/queue hold', NOW - 25_000)] } })] });
    expect(bB2.report.commands.map((c) => c.commentId)).toEqual([702]);
  });

  it('reconciles duplicate-window missing-id comments and unresolved nulls symmetrically fail-closed', async () => {
    const t1 = NOW - 120_000;
    const t2 = NOW - 60_000;
    const approval1 = louis(10, APPROVE, t1);
    const noteEdited = { databaseId: null, body: 'edited note', createdAt: iso(t2), updatedAt: iso(t2 + 5_000), author: { login: 'louistrue', __typename: 'User' as const } };
    const noIdApproval = { databaseId: null, body: APPROVE, createdAt: iso(t2), updatedAt: iso(t2), author: { login: 'louistrue', __typename: 'User' as const } };
    const noteUnedited = { databaseId: null, body: 'orig note', createdAt: iso(t2), updatedAt: iso(t2), author: { login: 'louistrue', __typename: 'User' as const } };
    const batchMem = buildingBatch(1, NOW);

    // Finding 1: both window orders must preserve the ambiguous missing-id approval candidate and block approval1.
    for (const [listNodes, aliasNodes] of [
      [[approval1, noteEdited], [approval1, noIdApproval, noteUnedited]],
      [[approval1, noIdApproval, noteUnedited], [approval1, noteEdited]],
    ] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([...listNodes])], extras: { 1: wfPr([...aliasNodes]) } });
      gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(10, APPROVE, t1)] });
      const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(r.world.prs[0].approvalUnread).toBe(true);
    }

    // Finding 2: an unresolved null in either duplicate window must block approval regardless of window order.
    for (const [listNodes, aliasNodes] of [
      [[approval1], [approval1, null]],
      [[approval1, null], [approval1]],
    ] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([...listNodes])], extras: { 1: wfPr([...aliasNodes]) } });
      gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
      const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(r.world.prs[0].approvalUnread).toBe(true);
    }
  });

  it('retires pending commands edited to non-commands so editing back cannot bypass supersession', async () => {
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const run = async (now: number, nodes: ReturnType<typeof gql>[], aliceStatus: number, labels = [{ name: 'queue' }, { name: 'queue:hold' }]) => {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: labels }, comments: { nodes } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: aliceStatus, body: { message: 'err' } });
      gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
      gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
      gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage, client, repo: REPO, now: () => now, grokManagerEnabled: false, budget: 200 });
      return { gh, res };
    };

    // Tick 1: alice's release is held on 502 permission.
    await run(NOW, [gql(810, '/queue release', NOW - 120_000, 'alice')], 502);
    // Tick 2: alice edits #810 to plain text while bob posts a newer hold -> #810 is retired in seen.
    await run(NOW + 5_000, [{ ...gql(810, 'never mind', NOW - 120_000, 'alice'), updatedAt: iso(NOW - 30_000) }, gql(811, '/queue hold', NOW - 20_000, 'bob')], 200, [{ name: 'queue' }]);
    // Tick 3: alice edits #810 back to /queue release -> must stay retired and never DELETE bob's hold.
    const t3 = await run(NOW + 10_000, [{ ...gql(810, '/queue release', NOW - 120_000, 'alice'), updatedAt: iso(NOW - 10_000) }, gql(811, '/queue hold', NOW - 20_000, 'bob')], 200);
    expect(t3.res.report.ok).toBe(true);
    expect(t3.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
  });

  it('holds and expires pending commands whose refreshed author is null instead of authorizing under stored login', async () => {
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const holdTl = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H-820', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
      ],
    };
    const run = async (now: number, author: { login: string; __typename: 'User' } | null, aliceStatus: number) => {
      const { gh, client } = harness();
      const comment = { databaseId: 820, body: '/queue release', createdAt: iso(NOW - 60_000), updatedAt: iso(NOW - 60_000), author };
      scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: holdTl, comments: { nodes: [comment] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: aliceStatus, body: { message: 'err' } });
      gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage, client, repo: REPO, now: () => now, grokManagerEnabled: false, budget: 200 });
      return { gh, res };
    };

    await run(NOW, { login: 'alice', __typename: 'User' }, 502);
    const t2 = await run(NOW + 5_000, null, 200);
    expect(t2.res.report.ok).toBe(true);
    expect(t2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
    // Past the read horizon, the unreadable-identity command expires with a retry reply and still issues no DELETE.
    const t3 = await run(NOW + 3_700_000, null, 200);
    expect(t3.res.report.ok).toBe(true);
    expect(t3.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
    expect(t3.gh.calls('POST', `${API}/issues/1/comments`).some((r) => (r.body as { body: string }).body.includes('expired'))).toBe(true);
  });

  it('fails closed on pending hold-label removals during journal recovery without executing stale DELETE', async () => {
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    // Put 1 writes the journal with the label removal still `pending`; crash on put 2 before marking it `started`.
    storage.crashOnPut(2);
    const holdTl = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H-830', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
      ],
    };
    const t1 = harness();
    scriptRepo(t1.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: holdTl, comments: { nodes: [louis(830, '/queue release', NOW - 60_000)] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    t1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    t1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    t1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage, client: t1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect(t1.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);

    // On restart, even with comment #830 deleted, journal recovery must NOT run the stale pending DELETE.
    const t2 = harness();
    scriptRepo(t2.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: holdTl })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    t2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    t2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    t2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const r2 = await runTick({ storage, client: t2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([r2.report.recovered, r2.report.ok]).toEqual([true, true]);
    expect(t2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
    expect(t2.gh.calls('POST', `${API}/issues/1/comments`).some((r) => (r.body as { body: string }).body.includes('did not take effect'))).toBe(true);
  });

  it('records label-mutation appliedOrder from journal outcomes: 422 does not supersede older held release, 502 does', async () => {
    for (const [deleteStatus, expectedDeletesOnRecovery] of [[422, 1], [502, 0]] as const) {
      const storage = new MemoryStorage();
      storage.data.set('memory', emptyMemory());
      storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const older = gql(840, '/queue release', NOW - 120_000, 'alice');
      const newer = gql(841, '/queue release', NOW - 60_000, 'bob');
      const holdTl = {
        filteredCount: 2,
        pageInfo: { hasPreviousPage: false, hasNextPage: false },
        nodes: [
          { __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
          { __typename: 'LabeledEvent' as const, id: 'H-840', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
        ],
      };

      const t1 = harness();
      scriptRepo(t1.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: holdTl, comments: { nodes: [older, newer] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      t1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'Bad Gateway' } });
      t1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
      t1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: deleteStatus, body: { message: 'failed' } });
      t1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      t1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage, client: t1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });

      const t2 = harness();
      scriptRepo(t2.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: holdTl, comments: { nodes: [older, newer] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      t2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
      t2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      t2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      t2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r2 = await runTick({ storage, client: t2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
      expect(r2.report.ok).toBe(true);
      expect(t2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(expectedDeletesOnRecovery);
    }
  });

  it('preserves refreshed body of a held command across repeated permission failures so edited priority applies', async () => {
    const storage = new MemoryStorage();
    storage.data.set('memory', emptyMemory());
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const run = async (now: number, nodes: ReturnType<typeof gql>[], aliceStatus: number, labels = [{ name: 'queue' }, { name: 'queue:hold' }]) => {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [rawPr(1, { labels: { nodes: labels }, comments: { nodes } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: aliceStatus, body: { message: 'err' } });
      gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
      gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
      gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      return runTick({ storage, client, repo: REPO, now: () => now, grokManagerEnabled: false, budget: 200 });
    };

    // Tick 1: alice's release is held on 502 permission.
    await run(NOW, [gql(850, '/queue release', NOW - 120_000, 'alice')], 502);
    // Tick 2: alice edits #850 to priority hotfix while bob posts a newer hold, and alice's permission STILL returns 502.
    await run(NOW + 5_000, [{ ...gql(850, '/queue priority hotfix', NOW - 120_000, 'alice'), updatedAt: iso(NOW - 30_000) }, gql(851, '/queue hold', NOW - 20_000, 'bob')], 502, [{ name: 'queue' }]);
    expect((storage.data.get('cursor') as CommandCursor).pending?.find((c) => c.commentId === 850)?.body).toBe('/queue priority hotfix');
    // Tick 3: alice's permission recovers -> edited priority hotfix must still apply.
    const r3 = await run(NOW + 10_000, [{ ...gql(850, '/queue priority hotfix', NOW - 120_000, 'alice'), updatedAt: iso(NOW - 30_000) }, gql(851, '/queue hold', NOW - 20_000, 'bob')], 200);
    expect(r3.report.ok).toBe(true);
    expect((storage.data.get('memory') as { priorities: Record<string, string> }).priorities['1']).toBe('hotfix');
  });

  it('skips dependent mergeEntry during recovery and subsequent restarts when hold removal fails', async () => {
    const storage = new MemoryStorage();
    const mem = emptyMemory();
    mem.baseSha = MAIN_SHA;
    const prHead = rawPr(1).headRefOid;
    mem.entries['1'] = { readySince: NOW - 500_000, headSha: prHead, admitted: true, admitDecisionId: null, ejectedHead: null };
    const batchTree = 'btre'.padEnd(40, '0');
    mem.batches.push({
      id: 'b-0001',
      ref: 'queue/main/b-0001',
      baseSha: MAIN_SHA,
      status: 'testing',
      entries: [{ pr: 1, headSha: prHead, tree: batchTree, merged: false }],
      refSha: 'bsha'.padEnd(40, '0'),
      createdAt: NOW - 120_000,
      testingSince: NOW - 60_000,
      singleton: false,
      conflict: null,
    });
    storage.data.set('memory', mem);
    storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    // Put 1 writes the journal with [label remove, reply, mergeEntry] all pending; crash on put 2 before label starts.
    storage.crashOnPut(2);
    const holdBefore860 = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, id: 'Q860', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H860', createdAt: iso(NOW - 200_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
      ],
    };
    const greenJobs = POLICY.queueRef.requiredChecks.map((name, i) => ({ id: 100 + i, name, status: 'completed', conclusion: 'success', steps: [] }));
    const setupGreen = () => {
      const h = harness();
      const heldPr1 = rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: holdBefore860, comments: { nodes: [louis(860, '/queue release', NOW - 30_000)] } });
      scriptRepo(h.gh, {
        prs: [heldPr1],
        extras: { 1: heldPr1 },
        queueRefs: [{ name: 'queue/main/b-0001', sha: 'bsha'.padEnd(40, '0') }],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h.gh.on('GET', `${API}/actions/runs`, {
        status: 200,
        body: { workflow_runs: [{ id: 1, name: 'CI', head_sha: 'bsha'.padEnd(40, '0'), head_branch: 'queue/main/b-0001', run_attempt: 1, status: 'completed', conclusion: 'success', html_url: 'https://x/1' }] },
      });
      h.gh.on('GET', `${API}/actions/runs/1/attempts/1/jobs`, { status: 200, body: { total_count: greenJobs.length, jobs: greenJobs } });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('PUT', `${API}/pulls/1/merge`, { status: 200, body: { merged: true, sha: 'msha'.padEnd(40, '0') } });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      return h;
    };
    const t1 = setupGreen();
    await runTick({ storage, client: t1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect(t1.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
    expect(t1.gh.calls('PUT', /\/pulls\/1\/merge/)).toHaveLength(0);
    const savedJournal = storage.data.get('journal') as Journal;
    expect(savedJournal.items.some((it) => it.state === 'pending' && it.prepared.action.kind === 'label' && it.prepared.action.remove.includes('queue:hold'))).toBe(true);
    expect(savedJournal.items.some((it) => it.state === 'pending' && it.prepared.action.kind === 'mergeEntry' && it.prepared.action.pr === 1)).toBe(true);

    // Crash again right after failing the pending hold removal, before reaching mergeEntry, then recover a second time.
    storage.crashOnPut(2);
    const t2 = setupGreen();
    await runTick({ storage, client: t2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect(t2.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
    expect(t2.gh.calls('PUT', /\/pulls\/1\/merge/)).toHaveLength(0);

    const t3 = setupGreen();
    const r3 = await runTick({ storage, client: t3.client, repo: REPO, now: () => NOW + 10_000, grokManagerEnabled: false, budget: 200 });
    expect([r3.report.recovered, r3.report.ok]).toEqual([true, true]);
    expect(t3.gh.calls('DELETE', /\/issues\/1\/labels\//)).toHaveLength(0);
    expect(t3.gh.calls('PUT', /\/pulls\/1\/merge/)).toHaveLength(0);
  });

  it('prevents a held author-mismatched approval and equal-rank conflicting copies from authorizing workflows', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const pendingMismatch = {
      commentId: 865,
      target: 1,
      author: 'alice',
      authorCanWrite: false,
      body: APPROVE,
      grokRun: null,
      createdAt: NOW - 60_000,
      held: true as const,
    };
    const m = harness();
    scriptRepo(m.gh, { prs: [wfPr([louis(865, APPROVE, NOW - 60_000)])] });
    const rM = await read(m.client, { ...HEADS, pending: [pendingMismatch] });
    expect(rM.held?.map((c) => c.commentId)).toEqual([865]);
    expect(rM.world.prs[0].workflowApproval).toBeNull();
    expect(rM.world.prs[0].approvalUnread).toBe(true);
    expect(needsWorkflowApproval(rM.world.prs[0], policy)).toBe(true);

    // Equal-timestamp conflicting copies of comment #870 must fail closed identically in both window orders.
    const t = NOW - 60_000;
    const batchMem = buildingBatch(1, NOW);
    const plainCopy = louis(870, 'ordinary text', t);
    const approveCopy = louis(870, APPROVE, t);
    for (const [listNode, aliasNode] of [[plainCopy, approveCopy], [approveCopy, plainCopy]] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([listNode])], extras: { 1: wfPr([aliasNode]) } });
      const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(r.world.prs[0].approvalUnread).toBe(true);
      expect(needsWorkflowApproval(r.world.prs[0], policy)).toBe(true);
      expect(r.world.commands).toEqual([]);
    }
  });

  it('retains a null barrier through the entire second of a missing-id neighbour and enforces the 30-comment approval window', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const batchMem = buildingBatch(1, NOW);
    const t = NOW - 60_000;
    const missingIdNote: RawComment = { databaseId: null, body: 'note', createdAt: iso(t), updatedAt: iso(t), author: { login: 'dev', __typename: 'User' } };
    const approval = louis(880, APPROVE, t);
    for (const [listNodes, aliasNodes] of [
      [[null, missingIdNote], [approval]],
      [[approval], [null, missingIdNote]],
    ] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([...listNodes])], extras: { 1: wfPr([...aliasNodes]) } });
      gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
      const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(r.world.prs[0].approvalUnread).toBe(true);
      expect(needsWorkflowApproval(r.world.prs[0], policy)).toBe(true);
    }

    // Duplicate windows spanning 31 comments: approval #10 pushed past the newest 30 must not bind, while command history still sees #10.
    const base = NOW - 300_000;
    const w1 = [louis(10, APPROVE, base), ...Array.from({ length: 29 }, (_, i) => gql(11 + i, `c${11 + i}`, base + (i + 1) * 1_000))];
    const w2 = Array.from({ length: 30 }, (_, i) => gql(11 + i, `c${11 + i}`, base + (i + 1) * 1_000));
    const allRest = [rest(10, APPROVE, base, 'User', 'louistrue'), ...Array.from({ length: 30 }, (_, i) => rest(11 + i, `c${11 + i}`, base + (i + 1) * 1_000))];
    for (const [listNodes, aliasNodes] of [[w1, w2], [w2, w1]] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([...listNodes])], extras: { 1: wfPr([...aliasNodes]) } });
      gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: allRest });
      const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(needsWorkflowApproval(r.world.prs[0], policy)).toBe(true);
      expect(r.world.commands.map((c) => c.commentId)).toContain(10);
    }
  });

  it('requires hold-label continuity so a delayed release cannot remove a reapplied manual hold', async () => {
    const queueEvt = { __typename: 'LabeledEvent' as const, id: 'Q1', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue' } };
    const hold1 = { __typename: 'LabeledEvent' as const, id: 'H1', createdAt: iso(NOW - 200_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue' } };
    const unhold1 = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue:hold' } };
    const hold2 = { __typename: 'LabeledEvent' as const, id: 'H2', createdAt: iso(NOW - 30_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue' } };
    const bugEvt = { __typename: 'LabeledEvent' as const, id: 'B1', createdAt: iso(NOW - 30_000), label: { name: 'bug' }, actor: { login: 'louistrue' } };
    const full = (nodes: NonNullable<RawPr['timelineItems']>['nodes']) => ({ filteredCount: nodes.length, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes });

    const runCase = async (tl1: RawPr['timelineItems'], tl2: RawPr['timelineItems']) => {
      const storage = new MemoryStorage();
      storage.data.set('memory', emptyMemory());
      storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const rel = gql(890, '/queue release', NOW - 120_000, 'alice');
      const t1 = harness();
      scriptRepo(t1.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: tl1, comments: { nodes: [rel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      t1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
      t1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage, client: t1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });

      const t2 = harness();
      scriptRepo(t2.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: tl2, comments: { nodes: [rel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      t2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
      t2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      t2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      t2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r2 = await runTick({ storage, client: t2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
      expect(r2.report.ok).toBe(true);
      return t2.gh.calls('DELETE', /\/issues\/1\/labels\//).length;
    };

    // Removed and reapplied hold between ticks -> delayed release must NOT remove H2.
    expect(await runCase(full([queueEvt, hold1]), full([queueEvt, hold1, unhold1, hold2]))).toBe(0);
    // Unrelated label added between ticks while H1 stays intact -> delayed release still applies.
    expect(await runCase(full([queueEvt, hold1]), full([queueEvt, hold1, bugEvt]))).toBe(1);
    // Incomplete timeline whose filteredCount advanced cannot prove continuity -> fails closed.
    expect(await runCase({ filteredCount: 120, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [hold1] }, { filteredCount: 122, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [hold1] })).toBe(0);
  });

  it('preserves cutoff-tied missing-id approvals and multi-stage REST equal-rank conflicts', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const batchMem = buildingBatch(1, NOW);
    const base = NOW - 300_000;
    const noIdApprove: RawComment = { databaseId: null, body: APPROVE, createdAt: iso(base), updatedAt: iso(base), author: { login: 'louistrue', __typename: 'User' } };
    const newer29 = Array.from({ length: 29 }, (_, i) => gql(11 + i, `c${11 + i}`, base + (i + 1) * 1_000));
    const rest30 = [rest(10, APPROVE, base, 'User', 'louistrue'), ...Array.from({ length: 29 }, (_, i) => rest(11 + i, `c${11 + i}`, base + (i + 1) * 1_000))];
    // Finding 1: missing-id approval tied at cutoff second with approval #10 + 29 newer comments must not disappear or authorize #10.
    for (const [listNodes, aliasNodes] of [
      [[louis(10, APPROVE, base), ...newer29], [noIdApprove, ...newer29]],
      [[noIdApprove, ...newer29], [louis(10, APPROVE, base), ...newer29]],
    ] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([...listNodes])], extras: { 1: wfPr([...aliasNodes]) } });
      gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: rest30 });
      const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(r.world.prs[0].approvalUnread).toBe(true);
      expect(needsWorkflowApproval(r.world.prs[0], policy)).toBe(true);
    }

    // Finding 2: REST equal-rank conflict newer than GraphQL snapshot must survive merge over the older GraphQL copy.
    const t1 = NOW - 180_000;
    const t2 = NOW - 60_000;
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { comments: { nodes: [null, louis(910, 'plain', t1)] } })] });
    gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [
        { ...rest(910, 'plain', t1, 'User', 'louistrue'), updated_at: iso(t2) },
        { ...rest(910, '/queue hold', t1, 'User', 'louistrue'), updated_at: iso(t2) },
      ],
    });
    const rConflict = await read(client, CURSOR);
    expect(rConflict.world.commands).toEqual([]);
    expect(rConflict.held?.map((c) => c.commentId)).toEqual([910]);
  });

  it('enforces promoted-hold continuity on incomplete histories, compares GitHub timestamps without skew, and survives repeated 502s', async () => {
    const queueEvt = { __typename: 'LabeledEvent' as const, id: 'Q1', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } };
    const holdFromCmd = { __typename: 'LabeledEvent' as const, id: 'H1', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'queue-bot', __typename: 'Bot' } };
    const unhold = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue:hold' } };
    const holdReapplied = { __typename: 'LabeledEvent' as const, id: 'H2', createdAt: iso(NOW + 2_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const full = (nodes: NonNullable<RawPr['timelineItems']>['nodes']) => ({ filteredCount: nodes.length, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes });
    const olderHold = gql(920, '/queue hold', NOW - 120_000, 'bob');
    const newerRel = gql(921, '/queue release', NOW - 60_000, 'alice');

    // Finding 3: promoted hold on complete-tail truncated timeline (120 -> 123 vs 120 -> 121).
    const tail99 = Array.from({ length: 99 }, (_, i) => ({ __typename: 'LabeledEvent' as const, id: `T${i}`, label: { name: 'bug' }, actor: { login: 'louistrue', __typename: 'User' } }));
    for (const [nextCount, expectedDeletes] of [[123, 0], [121, 1]] as const) {
      const storage = new MemoryStorage();
      storage.data.set('memory', emptyMemory());
      storage.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const t1 = harness();
      scriptRepo(t1.gh, { prs: [rawPr(1, { timelineItems: { filteredCount: 120, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [...tail99, queueEvt] }, comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      t1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
      t1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
      t1.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
      t1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      t1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage, client: t1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });

      const t2 = harness();
      scriptRepo(t2.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: { filteredCount: nextCount, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [...tail99, holdFromCmd] }, comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      t2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
      t2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      t2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      t2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r2 = await runTick({ storage, client: t2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
      expect([r2.report.ok, t2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, expectedDeletes]);
    }

    // Finding 4: worker clock 30s ahead must not let a release written 15s BEFORE a manual hold remove that hold.
    const skewStore = new MemoryStorage();
    skewStore.data.set('memory', emptyMemory());
    skewStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const serverNow = NOW - 30_000;
    const manualHold = { __typename: 'LabeledEvent' as const, id: 'HM', createdAt: iso(serverNow - 15_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue' } };
    const earlierRel = gql(930, '/queue release', serverNow - 30_000, 'alice');
    for (const [at, aliceStatus] of [[NOW, 502], [NOW + 5_000, 200]] as const) {
      const h = harness();
      scriptRepo(h.gh, {
        prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: full([queueEvt, manualHold]), comments: { nodes: [earlierRel] } })],
        graphqlHeaders: { date: new Date(at - 30_000).toUTCString() },
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h.gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: 502, body: { message: 'err' } });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: skewStore, client: h.client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 200 });
      expect([res.report.ok, h.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
    }

    // Finding 5: older hold succeeds while newer release hits two consecutive 502s -> recovers on Tick 3 when H1 is unchanged, blocked if H2 replaced H1.
    for (const [tick3Nodes, expectedDeletes] of [
      [[queueEvt, holdFromCmd], 1],
      [[queueEvt, holdFromCmd, unhold, holdReapplied], 0],
    ] as const) {
      const repStore = new MemoryStorage();
      repStore.data.set('memory', emptyMemory());
      repStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const runRep = async (at: number, labels: Array<{ name: string }>, nodes: NonNullable<RawPr['timelineItems']>['nodes'], aliceStatus: number) => {
        const h = harness();
        scriptRepo(h.gh, { prs: [rawPr(1, { labels: { nodes: labels }, timelineItems: full(nodes), comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
        h.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
        h.gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: 502, body: { message: 'err' } });
        h.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
        h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
        h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
        h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
        const res = await runTick({ storage: repStore, client: h.client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
        return { res, deletes: h.gh.calls('DELETE', /\/issues\/1\/labels\//).length };
      };
      await runRep(NOW, [{ name: 'queue' }], [queueEvt], 502);
      await runRep(NOW + 5_000, [{ name: 'queue' }, { name: 'queue:hold' }], [queueEvt, holdFromCmd], 502);
      const t3 = await runRep(NOW + 10_000, [{ name: 'queue' }, { name: 'queue:hold' }], [...tick3Nodes], 200);
      expect([t3.res.report.ok, t3.deletes]).toEqual([true, expectedDeletes]);
    }

    // Finding 1 (R24): a partial PR read (null file node) between H1 -> H2 replacement must NOT lock H2 as holdFromOlderCmd.
    const partialStore = new MemoryStorage();
    partialStore.data.set('memory', emptyMemory());
    partialStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const runPartial = async (at: number, over: Partial<RawPr>, aliceStatus: number) => {
      const h = harness();
      scriptRepo(h.gh, { prs: [rawPr(1, { comments: { nodes: [olderHold, newerRel] }, ...over })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      h.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
      h.gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: 502, body: { message: 'err' } });
      h.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: partialStore, client: h.client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 200 });
      return { res, deletes: h.gh.calls('DELETE', /\/issues\/1\/labels\//).length };
    };
    await runPartial(NOW, { labels: { nodes: [{ name: 'queue' }] }, timelineItems: full([queueEvt]) }, 502);
    await runPartial(NOW + 5_000, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, files: { pageInfo: { hasNextPage: false }, nodes: [null] }, timelineItems: full([queueEvt, holdFromCmd, unhold, holdReapplied]) }, 502);
    const p3 = await runPartial(NOW + 10_000, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: full([queueEvt, holdFromCmd, unhold, holdReapplied]) }, 200);
    expect([p3.res.report.ok, p3.deletes]).toEqual([true, 0]);

    // Finding 2 (R24): truncated label history preserves visible manual-hold timestamp so stale delayed release cannot remove it.
    const truncStore = new MemoryStorage();
    truncStore.data.set('memory', emptyMemory());
    truncStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const laterManual = { __typename: 'LabeledEvent' as const, id: 'HT', createdAt: iso(NOW - 30_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue' } };
    const staleRel = gql(935, '/queue release', NOW - 90_000, 'alice');
    for (const [at, aliceStatus] of [[NOW, 502], [NOW + 5_000, 200]] as const) {
      const h = harness();
      scriptRepo(h.gh, {
        prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: { filteredCount: 121, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [laterManual] }, comments: { nodes: [staleRel] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h.gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: 502, body: { message: 'err' } });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: truncStore, client: h.client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 200 });
      expect([res.report.ok, h.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
    }
  });

  it('retains provably-included cutoff approvals and lets a strictly newer GraphQL copy clear an older REST conflict', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const batchMem = buildingBatch(1, NOW);
    const base = NOW - 300_000;
    const noIdNote: RawComment = { databaseId: null, body: 'note', createdAt: iso(base), updatedAt: iso(base), author: { login: 'dev', __typename: 'User' } };
    const newer28 = Array.from({ length: 28 }, (_, i) => gql(12 + i, `c${12 + i}`, base + (i + 1) * 1_000));
    // Finding 3 (R24): #11 has at most 28 + 0 + 1 = 29 newer comments -> provably inside the newest 30 and must bind.
    const { gh, client } = harness();
    scriptRepo(gh, {
      prs: [wfPr([gql(10, 'n10', base), louis(11, APPROVE, base), ...newer28])],
      extras: { 1: wfPr([noIdNote, louis(11, APPROVE, base), ...newer28]) },
    });
    gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [rest(10, 'n10', base), rest(11, APPROVE, base, 'User', 'louistrue'), ...Array.from({ length: 28 }, (_, i) => rest(12 + i, `c${12 + i}`, base + (i + 1) * 1_000))],
    });
    const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
    expect(r.world.prs[0].workflowApproval?.commentId).toBe(11);
    expect(r.world.prs[0].approvalUnread).toBeFalsy();
    expect(needsWorkflowApproval(r.world.prs[0], policy)).toBe(false);

    // Finding 4 (R24): REST conflict at T1 is cleared when GraphQL supplies an unambiguous copy at T2 > T1 as first insertion.
    const t1 = NOW - 180_000;
    const t2 = NOW - 60_000;
    const c = harness();
    scriptRepo(c.gh, { prs: [rawPr(1, { comments: { nodes: [null, louis(940, '/queue hold', t1, t2)] } })] });
    c.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [
        { ...rest(940, 'plain', t1, 'User', 'louistrue'), updated_at: iso(t1) },
        { ...rest(940, 'other', t1, 'User', 'louistrue'), updated_at: iso(t1) },
      ],
    });
    const rClr = await read(c.client, CURSOR);
    expect(rClr.world.commands.map((x) => x.commentId)).toEqual([940]);
    expect(rClr.held).toEqual([]);
  });

  it('rejects human-applied promoted holds, unreadable label events, and REST-duplicate eviction of valid approvals', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const queueEvt = { __typename: 'LabeledEvent' as const, id: 'Q1', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } };
    const humanHold = { __typename: 'LabeledEvent' as const, id: 'HH', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const unreadableEvt = { __typename: 'LabeledEvent' as const, label: null, actor: { login: 'louistrue', __typename: 'User' } };
    const full = (nodes: NonNullable<RawPr['timelineItems']>['nodes']) => ({ filteredCount: nodes.length, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes });

    // Finding 1 (R25): maintainer applies hold before bot's idempotent POST /labels (+1 event, human actor) -> delayed release must NOT delete it.
    const raceStore = new MemoryStorage();
    raceStore.data.set('memory', emptyMemory());
    raceStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const olderHold = gql(950, '/queue hold', NOW - 120_000, 'bob');
    const newerRel = gql(951, '/queue release', NOW - 60_000, 'alice');
    const r1 = harness();
    scriptRepo(r1.gh, { prs: [rawPr(1, { timelineItems: full([queueEvt]), comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    r1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    r1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    r1.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    r1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    r1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: raceStore, client: r1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });

    const r2 = harness();
    scriptRepo(r2.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: full([queueEvt, humanHold]), comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    r2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    r2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    r2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    r2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const resRace = await runTick({ storage: raceStore, client: r2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([resRace.report.ok, r2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Finding 2 (R25): LabeledEvent with label: null makes hold time unproven even with unchanged filteredCount -> delayed release fails closed.
    const nullLblStore = new MemoryStorage();
    nullLblStore.data.set('memory', emptyMemory());
    nullLblStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const rel = gql(952, '/queue release', NOW - 60_000, 'alice');
    for (const [at, aliceStatus] of [[NOW, 502], [NOW + 5_000, 200]] as const) {
      const h = harness();
      scriptRepo(h.gh, {
        prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: full([queueEvt, unreadableEvt]), comments: { nodes: [rel] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h.gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: 502, body: { message: 'err' } });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: nullLblStore, client: h.client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 200 });
      expect([res.report.ok, h.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
    }

    // Finding 3 (R25): 30-comment window where one note lacks GraphQL ID and REST returns all 30 with IDs must retain approval #10.
    const base = NOW - 300_000;
    const mid28 = Array.from({ length: 28 }, (_, i) => gql(11 + i, `c${11 + i}`, base + (i + 1) * 1_000));
    const tLast = base + 29_000;
    const noIdLast: RawComment = { databaseId: null, body: 'c39', createdAt: iso(tLast), updatedAt: iso(tLast), author: { login: 'dev', __typename: 'User' } };
    const restAll30 = [
      rest(10, APPROVE, base, 'User', 'louistrue'),
      ...Array.from({ length: 28 }, (_, i) => rest(11 + i, `c${11 + i}`, base + (i + 1) * 1_000)),
      rest(39, 'c39', tLast, 'User', 'dev'),
    ];
    const dupH = harness();
    scriptRepo(dupH.gh, { prs: [wfPr([louis(10, APPROVE, base), ...mid28, noIdLast])] });
    dupH.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: restAll30 });
    const rDup = await read(dupH.client, HEADS);
    expect(rDup.world.prs[0].workflowApproval?.commentId).toBe(10);
    expect(rDup.world.prs[0].approvalUnread).toBeFalsy();
    expect(needsWorkflowApproval(rDup.world.prs[0], policy)).toBe(false);
  });

  it('requires configured bot login for promoted holds, guards holdFromOlderCmd against unreadable history, preserves coexisting twins, and orders no-op releases/resumes', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const queueEvt = { __typename: 'LabeledEvent' as const, id: 'Q1', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } };
    const otherBotHold = { __typename: 'LabeledEvent' as const, id: 'OB1', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'github-actions[bot]', __typename: 'Bot' } };
    const queueBotHold = { __typename: 'LabeledEvent' as const, id: 'QB1', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'queue-bot', __typename: 'Bot' } };
    const full = (nodes: NonNullable<RawPr['timelineItems']>['nodes']) => ({ filteredCount: nodes.length, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes });
    const olderHold = gql(960, '/queue hold', NOW - 120_000, 'bob');
    const newerRel = gql(961, '/queue release', NOW - 60_000, 'alice');

    // Finding 1 (R26): another bot (`github-actions[bot]`) applying hold before idempotent POST must NOT satisfy botLogin='queue-bot'.
    const botStore = new MemoryStorage();
    botStore.data.set('memory', emptyMemory());
    botStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const b1 = harness();
    scriptRepo(b1.gh, { prs: [rawPr(1, { timelineItems: full([queueEvt]), comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    b1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    b1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    b1.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    b1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    b1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: botStore, client: b1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    const b2 = harness();
    scriptRepo(b2.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: full([queueEvt, otherBotHold]), comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    b2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    b2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    b2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    b2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rb2 = await runTick({ storage: botStore, client: b2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    expect([rb2.report.ok, b2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Finding 2 (R26): locked holdFromOlderCmd on fc:121 must still fail closed if tick 3 returns a null timeline event.
    const tail99 = Array.from({ length: 99 }, (_, i) => ({ __typename: 'LabeledEvent' as const, id: `E${i}`, label: { name: 'bug' }, actor: { login: 'louistrue', __typename: 'User' } }));
    const null3Store = new MemoryStorage();
    null3Store.data.set('memory', emptyMemory());
    null3Store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const runN3 = async (at: number, labels: Array<{ name: string }>, tl: RawPr['timelineItems'], aliceStatus: number) => {
      const h = harness();
      scriptRepo(h.gh, { prs: [rawPr(1, { labels: { nodes: labels }, timelineItems: tl, comments: { nodes: [olderHold, newerRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      h.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
      h.gh.on('GET', `${API}/collaborators/alice/permission`, aliceStatus === 200 ? { status: 200, body: { permission: 'write' } } : { status: 502, body: { message: 'err' } });
      h.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: null3Store, client: h.client, repo: REPO, now: () => at, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
      return { res, deletes: h.gh.calls('DELETE', /\/issues\/1\/labels\//).length };
    };
    await runN3(NOW, [{ name: 'queue' }], { filteredCount: 120, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [...tail99, queueEvt] }, 502);
    await runN3(NOW + 5_000, [{ name: 'queue' }, { name: 'queue:hold' }], { filteredCount: 121, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [...tail99, queueBotHold] }, 502);
    const n3 = await runN3(NOW + 10_000, [{ name: 'queue' }, { name: 'queue:hold' }], { filteredCount: 121, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: [...tail99, null] }, 200);
    expect([n3.res.report.ok, n3.deletes]).toEqual([true, 0]);

    // Finding 3 (R26): M and #40 coexisting in W2 proves distinctness -> approval #10 must NOT be resurrected past 30 newer comments.
    const base = NOW - 300_000;
    const mid28 = Array.from({ length: 28 }, (_, i) => gql(11 + i, `c${11 + i}`, base + (i + 1) * 1_000));
    const tLast = base + 29_000;
    const mNote: RawComment = { databaseId: null, body: 'same', createdAt: iso(tLast), updatedAt: iso(tLast), author: { login: 'dev', __typename: 'User' } };
    const c40: RawComment = { databaseId: 40, body: 'same', createdAt: iso(tLast), updatedAt: iso(tLast), author: { login: 'dev', __typename: 'User' } };
    const batchMem = buildingBatch(1, NOW);
    for (const [w1, w2] of [
      [[louis(10, APPROVE, base), ...mid28, mNote], [...mid28, mNote, c40]],
      [[...mid28, mNote, c40], [louis(10, APPROVE, base), ...mid28, mNote]],
    ] as const) {
      const { gh, client } = harness();
      scriptRepo(gh, { prs: [wfPr([...w1])], extras: { 1: wfPr([...w2]) } });
      gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(10, APPROVE, base, 'User', 'louistrue'), ...Array.from({ length: 28 }, (_, i) => rest(11 + i, `c${11 + i}`, base + (i + 1) * 1_000)), rest(40, 'same', tLast, 'User', 'dev')] });
      const r = await readWorld({ client, repo: REPO, memory: batchMem, now: NOW, cursor: HEADS });
      expect(r.world.prs[0].workflowApproval).toBeNull();
      expect(needsWorkflowApproval(r.world.prs[0], policy)).toBe(true);
    }

    // Finding 4 (R26): newer authorized no-op /queue release supersedes older held /queue hold; same for /queue resume over /queue pause.
    const noopHoldStore = new MemoryStorage();
    noopHoldStore.data.set('memory', emptyMemory());
    noopHoldStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hHold = gql(970, '/queue hold', NOW - 120_000, 'alice');
    const hNoopRel = gql(971, '/queue release', NOW - 60_000, 'bob');
    const nh1 = harness();
    scriptRepo(nh1.gh, { prs: [rawPr(1, { comments: { nodes: [hHold, hNoopRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    nh1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    nh1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    nh1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    nh1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: noopHoldStore, client: nh1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const nh2 = harness();
    scriptRepo(nh2.gh, { prs: [rawPr(1, { comments: { nodes: [hHold, hNoopRel] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    nh2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    nh2.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    nh2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    nh2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rnh2 = await runTick({ storage: noopHoldStore, client: nh2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([rnh2.report.ok, nh2.gh.calls('POST', `${API}/issues/1/labels`).length]).toEqual([true, 0]);

    const noopPauseStore = new MemoryStorage();
    noopPauseStore.data.set('memory', emptyMemory());
    noopPauseStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const ctrlPolicy = { status: 200, body: POLICY_TEXT.replace('control_issue: 0', 'control_issue: 99') };
    const cPause = gql(980, '/queue pause', NOW - 120_000, 'alice');
    const cNoopRes = gql(981, '/queue resume', NOW - 60_000, 'bob');
    const np1 = harness();
    scriptRepo(np1.gh, { policy: ctrlPolicy, prs: [], control: [cPause, cNoopRes], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    np1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    np1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    np1.gh.on('POST', `${API}/issues/99/comments`, { status: 201, body: {} });
    await runTick({ storage: noopPauseStore, client: np1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const np2 = harness();
    scriptRepo(np2.gh, { policy: ctrlPolicy, prs: [], control: [cPause, cNoopRes], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    np2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    np2.gh.on('POST', `${API}/issues/99/comments`, { status: 201, body: {} });
    const rnp2 = await runTick({ storage: noopPauseStore, client: np2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([rnp2.report.ok, (noopPauseStore.data.get('memory') as ReturnType<typeof emptyMemory>).pause.manual]).toEqual([true, null]);
  });

  it('rejects same-second lastEditedAt and REST-only approvals, newly read releases on unreadable hold history, and duplicate-PR replacement holds', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const t = NOW - 60_000;
    // Finding 1a (R27): same-second edit (`updatedAt === createdAt`, populated `lastEditedAt`) must be rejected even if REST returns equal timestamps.
    const sameSecEdit: RawComment = { ...louis(985, APPROVE, t), lastEditedAt: iso(t) };
    const e1 = harness();
    scriptRepo(e1.gh, { prs: [wfPr([null, sameSecEdit])] });
    e1.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(985, APPROVE, t, 'User', 'louistrue')] });
    const rE1 = await read(e1.client, HEADS);
    expect(rE1.world.prs[0].workflowApproval).toBeNull();
    expect(needsWorkflowApproval(rE1.world.prs[0], policy)).toBe(true);
    const replyE1 = step(rE1.world).actions.flatMap((a) => (a.kind === 'comment' && a.inReplyTo === 985 ? [a.body] : []));
    expect(replyE1).toEqual([expect.stringMatching(/^Not approved: edited comments cannot approve workflow changes/)]);

    // Finding 1b (R27): REST-only approval filling a GraphQL null lacks `lastEditedAt` and must fail closed as approvalUnread (preserving anchor).
    const anchor = { commentId: 4, atHeadSha: rawPr(1).headRefOid };
    const rOnly = harness();
    scriptRepo(rOnly.gh, { prs: [wfPr([gql(3, 'chatter', NOW - 90_000), null])] });
    rOnly.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(986, APPROVE, t, 'User', 'louistrue')] });
    const rRO = await read(rOnly.client, { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor } } });
    expect(rRO.world.prs[0].workflowApproval).toBeNull();
    expect(rRO.world.prs[0].approvalUnread).toBe(true);
    expect(rRO.heads?.['1'].workflowApproval).toEqual(anchor);

    // Finding 2 (R27): newly read `/queue release` (no prior heldAt) must NOT remove hold when timeline has an unreadable null event.
    const queueEvt = { __typename: 'LabeledEvent' as const, id: 'Q1', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } };
    const freshStore = new MemoryStorage();
    freshStore.data.set('memory', emptyMemory());
    freshStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const fH = harness();
    scriptRepo(fH.gh, {
      prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: { filteredCount: 2, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes: [queueEvt, null] }, comments: { nodes: [louis(987, '/queue release', t)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    fH.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    fH.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    fH.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rFresh = await runTick({ storage: freshStore, client: fH.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rFresh.report.ok, fH.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Finding 3 (R27): duplicate PR reads (listing shows H1, batch alias shows H1->unhold->H2) must fail closed and issue 0 DELETEs in both copy orders.
    const hold1 = { __typename: 'LabeledEvent' as const, id: 'H1', createdAt: iso(NOW - 200_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const unhold = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue:hold' } };
    const hold2 = { __typename: 'LabeledEvent' as const, id: 'H2', createdAt: iso(NOW - 10_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const full = (nodes: NonNullable<RawPr['timelineItems']>['nodes']) => ({ filteredCount: nodes.length, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes });
    const rel = gql(988, '/queue release', NOW - 120_000, 'alice');
    for (const [listTl, aliasTl] of [
      [full([queueEvt, hold1]), full([queueEvt, hold1, unhold, hold2])],
      [full([queueEvt, hold1, unhold, hold2]), full([queueEvt, hold1])],
    ] as const) {
      const dupStore = new MemoryStorage();
      dupStore.data.set('memory', buildingBatch(1, NOW));
      dupStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const d1 = harness();
      scriptRepo(d1.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: full([queueEvt, hold1]), comments: { nodes: [rel] } })], extras: { 1: rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: full([queueEvt, hold1]), comments: { nodes: [rel] } }) }, queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      d1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
      d1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage: dupStore, client: d1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });

      // Keep PR #1 in an active batch on tick 2 so GraphQL queries both the listing and batch alias `pr1`.
      dupStore.data.set('memory', buildingBatch(1, NOW + 5_000));
      const d2 = harness();
      scriptRepo(d2.gh, { prs: [rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: listTl, comments: { nodes: [rel] } })], extras: { 1: rawPr(1, { labels: { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] }, timelineItems: aliasTl, comments: { nodes: [rel] } }) }, queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      d2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
      d2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      d2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      d2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const rd2 = await runTick({ storage: dupStore, client: d2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
      expect([rd2.report.ok, d2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
    }
  });

  it('fails closed on duplicate-PR head/hold-label conflicts, equal-second lastEditedAt vs withdrawn REST, and approvals absent from a complete twin window', async () => {
    const t = NOW - 60_000;
    const headA = 'a'.repeat(40);
    const headB = 'b'.repeat(40);
    const anchor = { commentId: 4, atHeadSha: headA };

    // Finding 1 (R28): listing has head A and batch alias has head B + maintainer approval -> fail closed in both orders, invalidate heads['1'].sha, keep prior anchor.
    for (const [listHead, aliasHead] of [[headA, headB], [headB, headA]] as const) {
      const h1 = harness();
      const appr = louis(990, APPROVE, t);
      scriptRepo(h1.gh, {
        prs: [rawPr(1, { headRefOid: listHead, comments: { nodes: [appr] }, files: WF_FILES })],
        extras: { 1: rawPr(1, { headRefOid: aliasHead, comments: { nodes: [appr] }, files: WF_FILES }) },
      });
      const r1 = await readWorld({
        client: h1.client,
        repo: REPO,
        memory: buildingBatch(1, NOW),
        cursor: { ...HEADS, heads: { '1': { sha: headA, at: NOW - 120_000, workflowApproval: anchor } } },
        now: NOW,
      });
      expect(r1.world.prs[0].readIncomplete).toBe(true);
      expect(r1.world.prs[0].workflowApproval).toBeNull();
      expect(r1.world.prs[0].approvalUnread).toBe(true);
      expect(r1.heads?.['1']).toEqual({ sha: '', at: NOW, workflowApproval: anchor });
    }

    // Finding 2 (R28): listing lacks `queue:hold`, batch alias has `queue:hold` (and vice versa) -> defer hold/release commands, 0 POST /labels, 0 DELETE /labels.
    const holdEvt = { __typename: 'LabeledEvent' as const, id: 'H99', createdAt: iso(NOW - 5_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const noHoldLabels = { nodes: [{ name: 'queue' }] };
    const withHoldLabels = { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] };
    const cmds = [louis(991, '/queue hold', NOW - 120_000), louis(992, '/queue release', NOW - 60_000)];
    for (const [listLabels, aliasLabels] of [[noHoldLabels, withHoldLabels], [withHoldLabels, noHoldLabels]] as const) {
      const s2 = new MemoryStorage();
      s2.data.set('memory', buildingBatch(1, NOW));
      s2.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const h2 = harness();
      scriptRepo(h2.gh, {
        prs: [rawPr(1, { labels: listLabels, comments: { nodes: cmds } })],
        extras: { 1: rawPr(1, { labels: aliasLabels, timelineItems: { filteredCount: 1, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes: [holdEvt] }, comments: { nodes: cmds } }) },
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h2.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
      h2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r2 = await runTick({ storage: s2, client: h2.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
      const pendingIds = ((s2.data.get('cursor') as CommandCursor).pending ?? []).map((c) => c.commentId);
      expect([r2.report.ok, h2.gh.calls('POST', /\/issues\/1\/labels$/).length, h2.gh.calls('DELETE', /\/issues\/1\/labels\//).length, pendingIds]).toEqual([true, 0, 0, [991, 992]]);
    }

    // Finding 3 (R28): GraphQL edited `/queue release` (`updatedAt === T2`, `lastEditedAt === T2`) vs REST `'withdrawn'` (`updated_at === T2`) -> conflicted and held (0 DELETEs).
    const t2 = t + 10_000;
    const editedRel: RawComment = { ...louis(993, '/queue release', t), updatedAt: iso(t2), lastEditedAt: iso(t2) };
    const datedHoldBeforeT = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, id: 'Q993', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H993', createdAt: iso(NOW - 200_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
      ],
    };
    const s3 = new MemoryStorage();
    s3.data.set('memory', emptyMemory());
    s3.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const h3 = harness();
    scriptRepo(h3.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: datedHoldBeforeT, comments: { nodes: [null, editedRel] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    h3.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [{ ...rest(993, 'withdrawn', t, 'User', 'louistrue'), updated_at: iso(t2) }] });
    h3.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    h3.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    h3.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const r3 = await runTick({ storage: s3, client: h3.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const c3 = s3.data.get('cursor') as CommandCursor;
    expect([r3.report.ok, h3.gh.calls('DELETE', /\/issues\/1\/labels\//).length, (c3.pending ?? []).map((c) => c.commentId), hasIdInRanges(c3.evictedIds, 993)]).toEqual([true, 0, [993], false]);

    // Finding 4 (R28): approval present in one complete window and deleted from its twin complete window -> unverified, approvalUnread, anchor kept in both orders.
    const beforeC = gql(994, 'before', t - 10_000);
    const delAppr = louis(995, APPROVE, t);
    const afterC = gql(996, 'after', t + 10_000);
    const twinPairs: ReadonlyArray<readonly [RawComment[], RawComment[]]> = [
      [[beforeC, delAppr, afterC], [beforeC, afterC]],
      [[beforeC, afterC], [beforeC, delAppr, afterC]],
      [[delAppr], []],
      [[], [delAppr]],
    ];
    for (const [listNodes, aliasNodes] of twinPairs) {
      const h4 = harness();
      scriptRepo(h4.gh, {
        prs: [wfPr(listNodes)],
        extras: { 1: wfPr(aliasNodes) },
      });
      const r4 = await readWorld({
        client: h4.client,
        repo: REPO,
        memory: buildingBatch(1, NOW),
        cursor: { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor } } },
        now: NOW,
      });
      expect(r4.world.prs[0].workflowApproval).toBeNull();
      expect(r4.world.prs[0].approvalUnread).toBe(true);
      expect(r4.heads?.['1'].workflowApproval).toEqual(anchor);
    }

    // Finding 1 (R29): `[null, approval]` vs `[]` (REST empty) must still fail closed in both copy orders.
    const policy = parsePolicy(POLICY_TEXT);
    for (const [listNodes, aliasNodes] of [[[null, delAppr], []], [[], [null, delAppr]]] as Array<[Array<RawComment | null>, Array<RawComment | null>]>) {
      const h5 = harness();
      scriptRepo(h5.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      h5.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
      const r5 = await readWorld({
        client: h5.client,
        repo: REPO,
        memory: buildingBatch(1, NOW),
        cursor: { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor } } },
        now: NOW,
      });
      expect(r5.world.prs[0].workflowApproval).toBeNull();
      expect(r5.world.prs[0].approvalUnread).toBe(true);
      expect(needsWorkflowApproval(r5.world.prs[0], policy)).toBe(true);
      expect(r5.heads?.['1'].workflowApproval).toEqual(anchor);
    }

    // Finding 2 (R29): missing-ID approval with unedited vs edited (`lastEditedAt`) copy sharing `updatedAt` blocks older numbered approval symmetrically.
    const oldAppr = louis(997, APPROVE, t - 20_000);
    const noIdUnedited: RawComment = { databaseId: null, body: APPROVE, createdAt: iso(t), updatedAt: iso(t), lastEditedAt: null, author: { login: 'louistrue', __typename: 'User' } };
    const noIdEdited: RawComment = { ...noIdUnedited, lastEditedAt: iso(t) };
    for (const [listNodes, aliasNodes] of [
      [[oldAppr, noIdUnedited], [oldAppr, noIdEdited]],
      [[oldAppr, noIdEdited], [oldAppr, noIdUnedited]],
    ] as Array<[RawComment[], RawComment[]]>) {
      const h6 = harness();
      scriptRepo(h6.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      const r6 = await readWorld({ client: h6.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect(r6.world.prs[0].workflowApproval).toBeNull();
      expect(r6.world.prs[0].approvalUnread).toBe(true);
    }

    // Finding 3 (R29): truncated timeline (100 of 120 events) ending in UnlabeledEvent while `queue:hold` is present fails closed (0 DELETEs).
    const fillerEvt = { __typename: 'LabeledEvent' as const, id: 'F', createdAt: iso(NOW - 400_000), label: { name: 'other' }, actor: { login: 'louistrue', __typename: 'User' } };
    const unholdEvt = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue:hold' } };
    const truncNodes = [...Array.from({ length: 99 }, (_, i) => ({ ...fillerEvt, id: `F${i}` })), unholdEvt];
    const s7 = new MemoryStorage();
    s7.data.set('memory', emptyMemory());
    s7.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const h7 = harness();
    scriptRepo(h7.gh, {
      prs: [rawPr(1, {
        labels: withHoldLabels,
        timelineItems: { filteredCount: 120, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: truncNodes },
        comments: { nodes: [louis(998, '/queue release', t)] },
      })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    h7.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    h7.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    h7.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const r7 = await runTick({ storage: s7, client: h7.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([r7.report.ok, h7.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
  });

  it('handles mixed-case deleted approvals, fresher REST copies of absent commands, two-tick hold conflicts, and outsider non-interference', async () => {
    const policy = parsePolicy(POLICY_TEXT);
    const t = NOW - 60_000;
    const withHoldLabels = { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] };
    const noHoldLabels = { nodes: [{ name: 'queue' }] };

    // Finding 2 (R30): mixed-case `/QUEUE approve-workflows` in `[null, approval]` vs `[]` fails closed in both orders.
    const upperAppr = louis(1001, '/QUEUE approve-workflows', t);
    for (const [listNodes, aliasNodes] of [[[null, upperAppr], []], [[], [null, upperAppr]]] as Array<[Array<RawComment | null>, Array<RawComment | null>]>) {
      const h = harness();
      scriptRepo(h.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      h.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
      const r = await readWorld({ client: h.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect([r.world.prs[0].workflowApproval, r.world.prs[0].approvalUnread, needsWorkflowApproval(r.world.prs[0], policy)]).toEqual([null, true, true]);
    }

    // Finding 3 (R30): `[null, release]` vs `[]` with a fresher REST copy of the same ID still detects absence (0 DELETEs in both orders).
    const relGql = louis(1002, '/queue release', t);
    const holdBefore1002 = {
      filteredCount: 2,
      pageInfo: { hasPreviousPage: false, hasNextPage: false },
      nodes: [
        { __typename: 'LabeledEvent' as const, id: 'Q1002', createdAt: iso(NOW - 300_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } },
        { __typename: 'LabeledEvent' as const, id: 'H1002', createdAt: iso(NOW - 200_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
      ],
    };
    for (const [listNodes, aliasNodes] of [[[null, relGql], []], [[], [null, relGql]]] as Array<[Array<RawComment | null>, Array<RawComment | null>]>) {
      const s = new MemoryStorage();
      s.data.set('memory', buildingBatch(1, NOW));
      s.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const h = harness();
      scriptRepo(h.gh, {
        prs: [rawPr(1, { labels: withHoldLabels, timelineItems: holdBefore1002, comments: { nodes: listNodes } })],
        extras: { 1: rawPr(1, { labels: withHoldLabels, timelineItems: holdBefore1002, comments: { nodes: aliasNodes } }) },
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [{ ...rest(1002, '/queue release', t, 'User', 'louistrue'), updated_at: iso(t + 10_000) }] });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r = await runTick({ storage: s, client: h.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
      const cur = s.data.get('cursor') as CommandCursor;
      expect([r.report.ok, h.gh.calls('DELETE', /\/issues\/1\/labels\//).length, (cur.pending ?? []).map((c) => c.commentId), hasIdInRanges(cur.evictedIds, 1002)]).toEqual([true, 0, [1002], false]);
    }

    // Finding 4 (R30): conflicting hold-label presence with identical older hold timeline stays order-independent across ticks (0 DELETEs on tick 2 in both orders).
    const oldHold = { __typename: 'LabeledEvent' as const, id: 'H0', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const tl = { filteredCount: 1, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes: [oldHold] };
    const relCmd = louis(1003, '/queue release', t);
    for (const [listLabels, aliasLabels] of [[withHoldLabels, noHoldLabels], [noHoldLabels, withHoldLabels]] as const) {
      const s = new MemoryStorage();
      s.data.set('memory', buildingBatch(1, NOW));
      s.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const h1 = harness();
      scriptRepo(h1.gh, {
        prs: [rawPr(1, { labels: listLabels, timelineItems: tl, comments: { nodes: [relCmd] } })],
        extras: { 1: rawPr(1, { labels: aliasLabels, timelineItems: tl, comments: { nodes: [relCmd] } }) },
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage: s, client: h1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
      expect(((s.data.get('cursor') as CommandCursor).pending ?? []).map((c) => c.commentId)).toEqual([1003]);

      const h2 = harness();
      scriptRepo(h2.gh, {
        prs: [rawPr(1, { labels: withHoldLabels, timelineItems: tl, comments: { nodes: [relCmd] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r2 = await runTick({ storage: s, client: h2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
      expect([r2.report.ok, h2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
    }

    // Finding 5 (R30): outsider approval absent from one twin window cannot withdraw a valid maintainer approval, while a genuine author identity conflict still blocks.
    const validAppr = louis(1004, APPROVE, t - 10_000);
    const outsiderAppr = gql(1005, APPROVE, t, 'eve');
    for (const [listNodes, aliasNodes] of [[[validAppr, outsiderAppr], [validAppr]], [[validAppr], [validAppr, outsiderAppr]]] as Array<[RawComment[], RawComment[]]>) {
      const h = harness();
      scriptRepo(h.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      const r = await readWorld({ client: h.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect(r.world.prs[0].workflowApproval?.commentId).toBe(1004);
      expect(r.world.prs[0].approvalUnread).toBeUndefined();
    }
    const hId = harness();
    scriptRepo(hId.gh, {
      prs: [wfPr([validAppr, louis(1006, APPROVE, t)])],
      extras: { 1: wfPr([validAppr, gql(1006, APPROVE, t, 'eve')]) },
    });
    const rId = await readWorld({ client: hId.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
    expect([rId.world.prs[0].workflowApproval, rId.world.prs[0].approvalUnread]).toEqual([null, true]);

    // Finding 1 (R31): revoked maintainer's conflicting `/queue hold` vs `/queue approve-workflows` cannot withdraw a valid approval in either window order.
    const twoMaintPolicy = { status: 200, body: POLICY_TEXT.replace('maintainers: [louistrue]', 'maintainers: [louistrue, revoked]') };
    expect(twoMaintPolicy.body).toContain('revoked');
    const revHold = { ...gql(1007, '/queue hold', t, 'revoked'), updatedAt: iso(t) };
    const revAppr = { ...gql(1007, APPROVE, t, 'revoked'), updatedAt: iso(t) };
    for (const [listC, aliasC] of [[revHold, revAppr], [revAppr, revHold]] as const) {
      const hRev = harness();
      scriptRepo(hRev.gh, { policy: twoMaintPolicy, prs: [wfPr([validAppr, listC])], extras: { 1: wfPr([validAppr, aliasC]) } });
      hRev.gh.on('GET', `${API}/collaborators/revoked/permission`, { status: 200, body: { permission: 'read' } });
      const rRev = await readWorld({ client: hRev.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect([rRev.world.prs[0].workflowApproval?.commentId, rRev.world.prs[0].approvalUnread]).toEqual([1004, undefined]);
    }

    // Finding 2 (R31): conflicting maintainer approval cannot escape verification by injecting `<!-- queue-bot -->` in a twin copy.
    const plainAppr = { ...louis(1008, APPROVE, t), updatedAt: iso(t) };
    const markerAppr = { ...louis(1008, `\n${APPROVE}\n<!-- queue-bot -->`, t), updatedAt: iso(t) };
    for (const [listC, aliasC] of [[plainAppr, markerAppr], [markerAppr, plainAppr]] as const) {
      const hBot = harness();
      scriptRepo(hBot.gh, { prs: [wfPr([validAppr, listC])], extras: { 1: wfPr([validAppr, aliasC]) } });
      const rBot = await readWorld({ client: hBot.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect([rBot.world.prs[0].workflowApproval, rBot.world.prs[0].approvalUnread]).toEqual([null, true]);
    }

    // Finding 3 (R31): truncated 100-of-101-event timeline with no visible hold event marks active hold time unproven (0 DELETEs on fresh release).
    const filler100 = Array.from({ length: 100 }, (_, i) => ({ __typename: 'LabeledEvent' as const, id: `O${i}`, createdAt: iso(NOW - 10_000 + i), label: { name: 'other' }, actor: { login: 'louistrue', __typename: 'User' } }));
    const sTrunc = new MemoryStorage();
    sTrunc.data.set('memory', emptyMemory());
    sTrunc.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hTrunc = harness();
    scriptRepo(hTrunc.gh, {
      prs: [rawPr(1, {
        labels: withHoldLabels,
        timelineItems: { filteredCount: 101, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: filler100 },
        comments: { nodes: [louis(1009, '/queue release', t)] },
      })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hTrunc.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hTrunc.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hTrunc.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rTrunc = await runTick({ storage: sTrunc, client: hTrunc.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rTrunc.report.ok, hTrunc.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Finding 1 (R32): apparently complete timeline (`filteredCount: 1`) with no hold event while `queue:hold` is active fails closed (0 DELETEs).
    const sUndated = new MemoryStorage();
    sUndated.data.set('memory', emptyMemory());
    sUndated.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hUndated = harness();
    scriptRepo(hUndated.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, comments: { nodes: [louis(1010, '/queue release', t)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hUndated.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hUndated.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hUndated.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rUndated = await runTick({ storage: sUndated, client: hUndated.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rUndated.report.ok, hUndated.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Finding 2 (R32): discarded approval absent from a twin window cannot withdraw an earlier valid approval in either order.
    const keepAppr = louis(1011, APPROVE, t - 10_000);
    const discAppr = louis(1012, APPROVE, t);
    for (const [listNodes, aliasNodes] of [[[keepAppr, discAppr], [keepAppr]], [[keepAppr], [keepAppr, discAppr]]] as Array<[RawComment[], RawComment[]]>) {
      const hDisc = harness();
      scriptRepo(hDisc.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      const rDisc = await readWorld({
        client: hDisc.client,
        repo: REPO,
        memory: buildingBatch(1, NOW),
        cursor: { ...HEADS, evictedIds: [[1012, 1012]] },
        now: NOW,
      });
      expect([rDisc.world.prs[0].workflowApproval?.commentId, rDisc.world.prs[0].approvalUnread]).toEqual([1011, undefined]);
    }

    // Finding 3 (R32): older same-second conflict (#1013) does not block newer valid approval (#1014), while newer same-second conflict (#1014) still blocks (#1013).
    const sameSecOlder = louis(1013, APPROVE, t);
    const sameSecNewer = louis(1014, APPROVE, t);
    for (const [listNodes, aliasNodes] of [[[sameSecOlder, sameSecNewer], [sameSecNewer]], [[sameSecNewer], [sameSecOlder, sameSecNewer]]] as Array<[RawComment[], RawComment[]]>) {
      const hTie = harness();
      scriptRepo(hTie.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      const rTie = await readWorld({ client: hTie.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect([rTie.world.prs[0].workflowApproval?.commentId, rTie.world.prs[0].approvalUnread]).toEqual([1014, undefined]);
    }
    const hTieBlock = harness();
    scriptRepo(hTieBlock.gh, { prs: [wfPr([sameSecOlder, sameSecNewer])], extras: { 1: wfPr([sameSecOlder]) } });
    const rTieBlock = await readWorld({ client: hTieBlock.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
    expect([rTieBlock.world.prs[0].workflowApproval, rTieBlock.world.prs[0].approvalUnread]).toEqual([null, true]);

    // Finding 1 (R33): dated H1 -> removal -> undated H2 must mark hold time unproven (0 DELETEs for release after H1).
    const h1Evt = { __typename: 'LabeledEvent' as const, id: 'H1', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const unholdEvt = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue:hold' } };
    const h2Undated = { __typename: 'LabeledEvent' as const, id: 'H2', label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const sUndatedRe = new MemoryStorage();
    sUndatedRe.data.set('memory', emptyMemory());
    sUndatedRe.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hUndatedRe = harness();
    scriptRepo(hUndatedRe.gh, {
      prs: [rawPr(1, {
        labels: withHoldLabels,
        timelineItems: { filteredCount: 3, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes: [h1Evt, unholdEvt, h2Undated] },
        comments: { nodes: [louis(1015, '/queue release', t)] },
      })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hUndatedRe.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hUndatedRe.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hUndatedRe.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rUndatedRe = await runTick({ storage: sUndatedRe, client: hUndatedRe.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rUndatedRe.report.ok, hUndatedRe.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);

    // Finding 2 (R33): conflicted maintainer `/queue status`, edited approval, or Grok-marked approval cannot withdraw a valid approval.
    const nonQualifying: RawComment[] = [
      louis(1016, '/queue status', t),
      { ...louis(1017, APPROVE, t), updatedAt: iso(t + 5_000) },
      louis(1018, `${APPROVE}\n<!-- grok-bot-run: r-9 -->`, t),
    ];
    for (const extra of nonQualifying) {
      for (const [listNodes, aliasNodes] of [[[keepAppr, extra], [keepAppr]], [[keepAppr], [keepAppr, extra]]] as Array<[RawComment[], RawComment[]]>) {
        const hNonQ = harness();
        scriptRepo(hNonQ.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
        const rNonQ = await readWorld({ client: hNonQ.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
        expect([rNonQ.world.prs[0].workflowApproval?.commentId, rNonQ.world.prs[0].approvalUnread]).toEqual([1011, undefined]);
      }
    }

    // Finding 1 (R34): outsider missing-ID approval at the 30-comment boundary collapses against its numbered REST/cross-window twin instead of evicting valid approval #10.
    const baseAt = NOW - 300_000;
    const valid10 = louis(10, APPROVE, baseAt);
    const pad28 = Array.from({ length: 28 }, (_, i) => gql(11 + i, `note ${i}`, baseAt + (i + 1) * 1_000, 'eve'));
    const outsider39NoId: RawComment = { databaseId: null, body: APPROVE, createdAt: iso(baseAt + 29_000), updatedAt: iso(baseAt + 29_000), lastEditedAt: null, author: { login: 'eve', __typename: 'User' } };
    const outsider39Num = gql(39, APPROVE, baseAt + 29_000, 'eve');
    const rest30 = [
      rest(10, APPROVE, baseAt, 'User', 'louistrue'),
      ...pad28.map((c, i) => rest(11 + i, `note ${i}`, baseAt + (i + 1) * 1_000, 'User', 'eve')),
      rest(39, APPROVE, baseAt + 29_000, 'User', 'eve'),
    ];
    // Single window + REST fallback
    const hBound1 = harness();
    scriptRepo(hBound1.gh, { prs: [wfPr([valid10, ...pad28, outsider39NoId])] });
    hBound1.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: rest30 });
    const rBound1 = await readWorld({ client: hBound1.client, repo: REPO, memory: emptyMemory(), cursor: HEADS, now: NOW });
    expect([rBound1.world.prs[0].workflowApproval?.commentId, rBound1.world.prs[0].approvalUnread]).toEqual([10, undefined]);
    // Duplicate windows in both orders
    for (const [listNodes, aliasNodes] of [
      [[valid10, ...pad28, outsider39NoId], [valid10, ...pad28, outsider39Num]],
      [[valid10, ...pad28, outsider39Num], [valid10, ...pad28, outsider39NoId]],
    ] as Array<[RawComment[], RawComment[]]>) {
      const hBound2 = harness();
      scriptRepo(hBound2.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      hBound2.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: rest30 });
      const rBound2 = await readWorld({ client: hBound2.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect([rBound2.world.prs[0].workflowApproval?.commentId, rBound2.world.prs[0].approvalUnread]).toEqual([10, undefined]);
    }

    // Finding 1 (R35): unedited approval with `databaseId: null` and `author: null` at/after a valid approval blocks authorization (`approvalUnread: true`).
    const nullAuthorAppr: RawComment = { databaseId: null, body: APPROVE, createdAt: iso(t), updatedAt: iso(t), lastEditedAt: null, author: null };
    const hNullAuth = harness();
    scriptRepo(hNullAuth.gh, { prs: [wfPr([valid10, nullAuthorAppr])] });
    const rNullAuth = await readWorld({ client: hNullAuth.client, repo: REPO, memory: emptyMemory(), cursor: HEADS, now: NOW });
    expect([rNullAuth.world.prs[0].workflowApproval, rNullAuth.world.prs[0].approvalUnread]).toEqual([null, true]);

    // Finding 2 (R35): definitively revoked listed maintainer's missing-ID approval collapses against its REST twin (preserving #10), while a 502 stays fail-closed.
    const rev39NoId: RawComment = { databaseId: null, body: APPROVE, createdAt: iso(baseAt + 29_000), updatedAt: iso(baseAt + 29_000), lastEditedAt: null, author: { login: 'revoked', __typename: 'User' } };
    const rev39Num = gql(39, APPROVE, baseAt + 29_000, 'revoked');
    const restRev30 = [...rest30.slice(0, 29), rest(39, APPROVE, baseAt + 29_000, 'User', 'revoked')];
    for (const [listNodes, aliasNodes] of [
      [[valid10, ...pad28, rev39NoId], undefined],
      [[valid10, ...pad28, rev39NoId], [valid10, ...pad28, rev39Num]],
      [[valid10, ...pad28, rev39Num], [valid10, ...pad28, rev39NoId]],
    ] as Array<[RawComment[], RawComment[] | undefined]>) {
      const hRevBound = harness();
      scriptRepo(hRevBound.gh, { policy: twoMaintPolicy, prs: [wfPr(listNodes)], ...(aliasNodes ? { extras: { 1: wfPr(aliasNodes) } } : {}) });
      hRevBound.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: restRev30 });
      hRevBound.gh.on('GET', `${API}/collaborators/revoked/permission`, { status: 200, body: { permission: 'read' } });
      const rRevBound = await readWorld({ client: hRevBound.client, repo: REPO, memory: aliasNodes ? buildingBatch(1, NOW) : emptyMemory(), cursor: HEADS, now: NOW });
      expect([rRevBound.world.prs[0].workflowApproval?.commentId, rRevBound.world.prs[0].approvalUnread]).toEqual([10, undefined]);
    }
    const hRev502 = harness();
    scriptRepo(hRev502.gh, { policy: twoMaintPolicy, prs: [wfPr([valid10, ...pad28, rev39NoId])] });
    hRev502.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: restRev30 });
    hRev502.gh.on('GET', `${API}/collaborators/revoked/permission`, { status: 502, body: { message: 'err' } });
    const rRev502 = await readWorld({ client: hRev502.client, repo: REPO, memory: emptyMemory(), cursor: HEADS, now: NOW });
    expect(rRev502.world.prs[0].workflowApproval).toBeNull();

    // Finding 3 (R35): alternating missing IDs for two same-second outsider comments (#38 and #39) with distinct bodies do not evict #10 in either window order.
    const pad27 = pad28.slice(0, 27);
    const sameSec = baseAt + 28_000;
    const out38Num = gql(38, 'body A', sameSec, 'eve');
    const out38NoId: RawComment = { ...out38Num, databaseId: null };
    const out39Num = gql(39, 'body B', sameSec, 'eve');
    const out39NoId: RawComment = { ...out39Num, databaseId: null };
    const restAlt30 = [
      rest(10, APPROVE, baseAt, 'User', 'louistrue'),
      ...pad27.map((c, i) => rest(11 + i, `note ${i}`, baseAt + (i + 1) * 1_000, 'User', 'eve')),
      rest(38, 'body A', sameSec, 'User', 'eve'),
      rest(39, 'body B', sameSec, 'User', 'eve'),
    ];
    for (const [listNodes, aliasNodes] of [
      [[valid10, ...pad27, out38NoId, out39Num], [valid10, ...pad27, out38Num, out39NoId]],
      [[valid10, ...pad27, out38Num, out39NoId], [valid10, ...pad27, out38NoId, out39Num]],
    ] as Array<[RawComment[], RawComment[]]>) {
      const hAlt = harness();
      scriptRepo(hAlt.gh, { prs: [wfPr(listNodes)], extras: { 1: wfPr(aliasNodes) } });
      hAlt.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: restAlt30 });
      const rAlt = await readWorld({ client: hAlt.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect([rAlt.world.prs[0].workflowApproval?.commentId, rAlt.world.prs[0].approvalUnread]).toEqual([10, undefined]);
    }

    // Finding 1 (R36): ordinary text with an author identity conflict (`eve` vs `null`) does not withdraw valid approval #10 in either window order.
    const textEve = gql(1019, 'ordinary text', t, 'eve');
    const textNull: RawComment = { ...textEve, author: null };
    for (const [listC, aliasC] of [[textEve, textNull], [textNull, textEve]] as const) {
      const hTxt = harness();
      scriptRepo(hTxt.gh, { prs: [wfPr([valid10, listC])], extras: { 1: wfPr([valid10, aliasC]) } });
      const rTxt = await readWorld({ client: hTxt.client, repo: REPO, memory: buildingBatch(1, NOW), cursor: HEADS, now: NOW });
      expect([rTxt.world.prs[0].workflowApproval?.commentId, rTxt.world.prs[0].approvalUnread]).toEqual([10, undefined]);
    }

    // Finding 2 (R36): permission 502 on listed maintainer approval #11 still sets `approvalUnread: true` and keeps anchor when newer unedited approval #12 has `author: null`.
    const anchor10 = { commentId: 10, atHeadSha: rawPr(1).headRefOid };
    const rev11 = gql(1020, APPROVE, t - 5_000, 'revoked');
    const nullAuth12: RawComment = { databaseId: 1021, body: APPROVE, createdAt: iso(t), updatedAt: iso(t), lastEditedAt: null, author: null };
    const hPermNull = harness();
    scriptRepo(hPermNull.gh, { policy: twoMaintPolicy, prs: [wfPr([valid10, rev11, nullAuth12])] });
    hPermNull.gh.on('GET', `${API}/collaborators/revoked/permission`, { status: 502, body: { message: 'err' } });
    const rPermNull = await readWorld({
      client: hPermNull.client,
      repo: REPO,
      memory: emptyMemory(),
      cursor: { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor10 } } },
      now: NOW,
    });
    expect([rPermNull.world.prs[0].workflowApproval, rPermNull.world.prs[0].approvalUnread, rPermNull.heads?.['1'].workflowApproval]).toEqual([null, true, anchor10]);

    // Finding 1 (R37): pending edited or Grok-marked approvals held on 502 do not withdraw valid approval #10 when their author becomes unreadable on tick 2.
    for (const badAppr of [
      { ...gql(1022, APPROVE, t, 'alice'), updatedAt: iso(t + 5_000) },
      gql(1023, `${APPROVE}\n<!-- grok-bot-run: r-10 -->`, t, 'alice'),
    ]) {
      const sPend = new MemoryStorage();
      sPend.data.set('memory', emptyMemory());
      sPend.data.set('cursor', { ...HEADS, seen: [] });
      const hp1 = harness();
      scriptRepo(hp1.gh, { prs: [wfPr([valid10, badAppr])], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      hp1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
      hp1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage: sPend, client: hp1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });

      const hp2 = harness();
      scriptRepo(hp2.gh, { prs: [wfPr([valid10, { ...badAppr, author: null }])], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      const rp2 = await readWorld({ client: hp2.client, repo: REPO, memory: emptyMemory(), cursor: sPend.data.get('cursor') as CommandCursor, now: NOW + 5_000 });
      expect([rp2.world.prs[0].workflowApproval?.commentId, rp2.world.prs[0].approvalUnread]).toEqual([10, undefined]);
    }

    // Finding 1 (R38): unedited outsider approval held on 502 then edited (or changed to `/queue hold`) with `author: null` does not withdraw valid approval #10.
    const uneditedOut = gql(1025, APPROVE, t, 'eve');
    for (const editedNow of [
      { ...uneditedOut, updatedAt: iso(t + 5_000), author: null },
      { ...uneditedOut, body: '/queue hold', updatedAt: iso(t + 5_000), author: null },
    ] as RawComment[]) {
      const sEditPend = new MemoryStorage();
      sEditPend.data.set('memory', emptyMemory());
      sEditPend.data.set('cursor', { ...HEADS, seen: [] });
      const he1 = harness();
      scriptRepo(he1.gh, { prs: [wfPr([valid10, uneditedOut])], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      he1.gh.on('GET', `${API}/collaborators/eve/permission`, { status: 502, body: { message: 'err' } });
      he1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage: sEditPend, client: he1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });

      const he2 = harness();
      scriptRepo(he2.gh, { prs: [wfPr([valid10, editedNow])], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      const re2 = await readWorld({ client: he2.client, repo: REPO, memory: emptyMemory(), cursor: sEditPend.data.get('cursor') as CommandCursor, now: NOW + 5_000 });
      expect([re2.world.prs[0].workflowApproval?.commentId, re2.world.prs[0].approvalUnread, re2.held?.map((c) => c.commentId)]).toEqual([10, undefined, [1025]]);
    }

    // Finding 2 (R37): second permission-502 return (conflicting non-approval/approval copies of #1024 + newer null-author #1021) still sets `approvalUnread: true` and keeps anchor.
    const rev11Non = { ...gql(1024, '/queue hold', t - 5_000, 'revoked'), updatedAt: iso(t - 5_000) };
    const rev11App = { ...gql(1024, APPROVE, t - 5_000, 'revoked'), updatedAt: iso(t - 5_000) };
    for (const [listC, aliasC] of [[rev11Non, rev11App], [rev11App, rev11Non]] as const) {
      const hPerm2 = harness();
      scriptRepo(hPerm2.gh, { policy: twoMaintPolicy, prs: [wfPr([valid10, listC, nullAuth12])], extras: { 1: wfPr([valid10, aliasC, nullAuth12]) } });
      hPerm2.gh.on('GET', `${API}/collaborators/revoked/permission`, { status: 502, body: { message: 'err' } });
      const rPerm2 = await readWorld({
        client: hPerm2.client,
        repo: REPO,
        memory: buildingBatch(1, NOW),
        cursor: { ...HEADS, heads: { '1': { ...HEADS.heads['1'], workflowApproval: anchor10 } } },
        now: NOW,
      });
      expect([rPerm2.world.prs[0].workflowApproval, rPerm2.world.prs[0].approvalUnread, rPerm2.heads?.['1'].workflowApproval]).toEqual([null, true, anchor10]);
    }
  });

  it('handles first-boot same-second commands, REST hold lookup on incomplete timelines, reply crash recovery, and status-vs-train conflicts', async () => {
    const t = NOW - 60_000;
    const withHoldLabels = { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] };
    const filler100 = Array.from({ length: 100 }, (_, i) => ({
      __typename: 'LabeledEvent' as const,
      id: `F${i}`,
      createdAt: iso(NOW - 20_000 + i),
      label: { name: 'other' },
      actor: { login: 'louistrue', __typename: 'User' },
    }));
    const truncTl = { filteredCount: 101, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: filler100 };

    // 1. First-boot same-second Date header: pre-boot (NOW - 1s) never replays, same-second (NOW) is skipped on tick 1 and runs on tick 2.
    const bootStore = new MemoryStorage();
    const b1 = await tickWith(bootStore, NOW, {
      graphqlHeaders: { date: new Date(NOW).toUTCString() },
      prs: [rawPr(1, { comments: { nodes: [louis(1101, '/queue hold', NOW - 1_000), louis(1102, '/queue hold', NOW)] } })],
    });
    expect(b1.report.commands).toEqual([]);
    expect((bootStore.data.get('cursor') as CommandCursor).since).toBe(NOW);
    const b2 = await tickWith(bootStore, NOW + 5_000, {
      graphqlHeaders: { date: new Date(NOW + 5_000).toUTCString() },
      prs: [rawPr(1, { comments: { nodes: [louis(1101, '/queue hold', NOW - 1_000), louis(1102, '/queue hold', NOW)] } })],
    });
    expect(b2.report.commands.map((c) => c.commentId)).toEqual([1102]);

    // 2a & 2b. Fresh `/queue release` on truncated GraphQL timeline uses REST `/events`: older hold allows DELETE; newer hold expires with 0 DELETEs.
    for (const [id, holdAt, expectedDeletes] of [[1110, NOW - 600_000, 1], [1111, NOW - 30_000, 0]] as const) {
      const store = new MemoryStorage();
      store.data.set('memory', emptyMemory());
      store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const h = harness();
      scriptRepo(h.gh, {
        prs: [rawPr(1, { labels: withHoldLabels, timelineItems: truncTl, comments: { nodes: [louis(id, '/queue release', t)] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h.gh.on('GET', `${API}/issues/1/events`, { status: 200, body: [{ event: 'labeled', label: { name: 'queue:hold' }, created_at: iso(holdAt) }] });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: store, client: h.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
      expect([res.report.ok, h.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, expectedDeletes]);
    }

    // 2c. Transient REST 502 on tick 1 holds the fresh release (does not expire it); tick 2 succeeds once REST dates the older hold.
    const restRetryStore = new MemoryStorage();
    restRetryStore.data.set('memory', emptyMemory());
    restRetryStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const rr1 = harness();
    scriptRepo(rr1.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: truncTl, comments: { nodes: [louis(1112, '/queue release', t)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    rr1.gh.on('GET', `${API}/issues/1/events`, { status: 502, body: { message: 'err' } });
    rr1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rrRes1 = await runTick({ storage: restRetryStore, client: rr1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rrRes1.report.ok, (restRetryStore.data.get('cursor') as CommandCursor).pending?.map((c) => c.commentId)]).toEqual([true, [1112]]);

    const rr2 = harness();
    scriptRepo(rr2.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: truncTl, comments: { nodes: [louis(1112, '/queue release', t)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    rr2.gh.on('GET', `${API}/issues/1/events`, { status: 200, body: [{ event: 'labeled', label: { name: 'queue:hold' }, created_at: iso(NOW - 600_000) }] });
    rr2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    rr2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    rr2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rrRes2 = await runTick({ storage: restRetryStore, client: rr2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([rrRes2.report.ok, rr2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // 2d. Clean REST 200 with contradictory `unlabeled` or no hold event refuses honestly without telling the user to post a fresh comment.
    for (const [id, events] of [[1113, [{ event: 'unlabeled', label: { name: 'queue:hold' }, created_at: iso(NOW - 300_000) }]], [1114, []]] as const) {
      const store = new MemoryStorage();
      store.data.set('memory', emptyMemory());
      store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const h = harness();
      scriptRepo(h.gh, {
        prs: [rawPr(1, { labels: withHoldLabels, timelineItems: truncTl, comments: { nodes: [louis(id, '/queue release', t)] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h.gh.on('GET', `${API}/issues/1/events`, { status: 200, body: events });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: store, client: h.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
      const replyBody = (h.gh.calls('POST', `${API}/issues/1/comments`)[0]?.body as { body: string } | undefined)?.body ?? '';
      expect([res.report.ok, h.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
      expect(replyBody).toContain('Remove the hold label directly to release.');
      expect(replyBody).not.toContain('Post a fresh comment to retry');
    }

    // 3a. Crash after persisting `started` BEFORE reply POST: recovery verifies absence via GET, retries on 502 without dropping `pendingReplies`, and sends once.
    const crashBeforeStore = new MemoryStorage();
    crashBeforeStore.data.set('memory', emptyMemory());
    crashBeforeStore.data.set('cursor', {
      since: NOW - 7_200_000,
      seen: [],
      readAt: READ_AT,
      pending: [{ commentId: 1120, target: 1, author: 'louistrue', authorCanWrite: false, body: '/queue hold', grokRun: null, createdAt: NOW - 3_601_000, held: true }],
    });
    const cb1 = harness();
    scriptRepo(cb1.gh, { prs: [] });
    cb1.gh.on('POST', `${API}/issues/1/comments`, () => { throw new Error('worker evicted before request left'); });
    // Put 1: journal+cursor, Put 2: started+ledger -> throw before POST leaves item `started` with 0 POSTs sent.
    let putCount = 0;
    const origPut = crashBeforeStore.put.bind(crashBeforeStore);
    crashBeforeStore.put = async (entries) => {
      putCount++;
      await origPut(entries);
      if (putCount === 2) throw new Error('worker died after persisting started');
    };
    await runTick({ storage: crashBeforeStore, client: cb1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 50 });
    crashBeforeStore.put = origPut;
    expect(cb1.gh.calls('POST', `${API}/issues/1/comments`)).toHaveLength(0);
    expect((crashBeforeStore.data.get('cursor') as CommandCursor).pendingReplies).toEqual([{ target: 1, kind: 'expired', ids: [[1120, 1120]] }]);

    // Tick 2: GET comments returns 502 -> recovery fails retryably, keeps journal + pendingReplies, sends 0 POSTs.
    const cb2 = harness();
    scriptRepo(cb2.gh, { prs: [] });
    cb2.gh.on('GET', `${API}/issues/1/comments`, { status: 502, body: { message: 'err' } });
    cb2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const cbRes2 = await runTick({ storage: crashBeforeStore, client: cb2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 50 });
    expect([cbRes2.report.recovered, cbRes2.report.ok, cb2.gh.calls('POST', `${API}/issues/1/comments`).length]).toEqual([true, false, 0]);
    expect((crashBeforeStore.data.get('cursor') as CommandCursor).pendingReplies).toEqual([{ target: 1, kind: 'expired', ids: [[1120, 1120]] }]);

    // Tick 3: GET comments returns `[]` -> recovery confirms reply was never sent, POSTs it once, and drops `pendingReplies`.
    const cb3 = harness();
    scriptRepo(cb3.gh, { prs: [] });
    cb3.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
    cb3.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const cbRes3 = await runTick({ storage: crashBeforeStore, client: cb3.client, repo: REPO, now: () => NOW + 10_000, grokManagerEnabled: false, budget: 50 });
    expect([cbRes3.report.recovered, cbRes3.report.ok, cb3.gh.calls('POST', `${API}/issues/1/comments`).length]).toEqual([true, true, 1]);
    expect((crashBeforeStore.data.get('cursor') as CommandCursor).pendingReplies).toBeUndefined();

    // 3b. Equal-rank conflict between `/queue status` and `/queue train weekly` is held (not executed as `status`), then runs `/queue train weekly` once settled.
    const statusTrainStore = new MemoryStorage();
    statusTrainStore.data.set('memory', emptyMemory());
    statusTrainStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const st1 = harness();
    scriptRepo(st1.gh, {
      policy: CONTROL,
      prs: [],
      control: [null, louis(1130, '/queue status', t)],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    st1.gh.on('GET', `${API}/issues/77/comments`, { status: 200, body: [rest(1130, '/queue train weekly', t, 'User', 'louistrue')] });
    st1.gh.on('POST', `${API}/issues/77/comments`, { status: 201, body: {} });
    const stRes1 = await runTick({ storage: statusTrainStore, client: st1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 100 });
    const stCursor1 = statusTrainStore.data.get('cursor') as CommandCursor;
    expect([stRes1.report.ok, stRes1.report.commands.length, st1.gh.calls('POST', `${API}/issues/77/comments`).length]).toEqual([true, 0, 0]);
    expect([stCursor1.seen.includes(1130), stCursor1.pending?.map((c) => c.commentId)]).toEqual([false, [1130]]);

    const st2 = harness();
    scriptRepo(st2.gh, {
      policy: CONTROL,
      prs: [],
      control: [louis(1130, '/queue train weekly', t)],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    st2.gh.on('POST', `${API}/issues/77/comments`, { status: 201, body: {} });
    const stRes2 = await runTick({ storage: statusTrainStore, client: st2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 100 });
    expect([stRes2.report.ok, stRes2.report.commands.map((c) => [c.commentId, c.body])]).toEqual([true, [[1130, '/queue train weekly']]]);

    // 4. Permission 502 and equal-rank conflict on tick 1 preserve REST hold fallback on tick 2 (incomplete GraphQL timeline).
    for (const mode of ['perm502', 'conflict'] as const) {
      const store = new MemoryStorage();
      store.data.set('memory', emptyMemory());
      store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const rel = gql(mode === 'perm502' ? 1140 : 1141, '/queue release', t, 'alice');
      const h1 = harness();
      scriptRepo(h1.gh, {
        prs: [rawPr(1, { labels: withHoldLabels, timelineItems: truncTl, comments: { nodes: mode === 'conflict' ? [null, rel] : [rel] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h1.gh.on('GET', `${API}/collaborators/alice/permission`, mode === 'perm502' ? { status: 502, body: { message: 'err' } } : { status: 200, body: { permission: 'write' } });
      if (mode === 'conflict') h1.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(rel.databaseId!, '/queue hold', t, 'User', 'alice')] });
      h1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r1 = await runTick({ storage: store, client: h1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
      expect([r1.report.ok, (store.data.get('cursor') as CommandCursor).pending?.map((c) => c.commentId)]).toEqual([true, [rel.databaseId]]);

      const h2 = harness();
      scriptRepo(h2.gh, {
        prs: [rawPr(1, { labels: withHoldLabels, timelineItems: truncTl, comments: { nodes: [rel] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
      });
      h2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
      h2.gh.on('GET', `${API}/issues/1/events`, { status: 200, body: [{ event: 'labeled', label: { name: 'queue:hold' }, created_at: iso(NOW - 600_000) }] });
      h2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const r2 = await runTick({ storage: store, client: h2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
      expect([r2.report.ok, h2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);
    }

    // 5. Unproven hold history on a Grok budget-held PR acknowledges the budget hold for an unmarked writer (0 DELETEs) and refuses Grok-marked releases.
    for (const [id, body, expectAck] of [
      [1150, '/queue release', true],
      [1151, '/queue release\n<!-- grok-bot-run: r-1 -->', false],
    ] as const) {
      const store = new MemoryStorage();
      const mem = emptyMemory();
      mem.entries['1'] = { readySince: NOW - 500_000, headSha: 'h1', admitted: true, admitDecisionId: null, ejectedHead: null };
      mem.grok = { budgetHolds: { '1': { reason: '6 Grok Bot commits', since: NOW - 300_000 } }, budgetAcks: {}, retries: {} };
      store.data.set('memory', mem);
      store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const h = harness();
      const grokCommits = Array.from({ length: 6 }, (_, i) => ({
        commit: { oid: `g${i}`, message: `fix: g${i}\n\nGrok-Bot-Run: r-${i}`, committedDate: iso(NOW - 400_000 + i * 1_000) },
      }));
      scriptRepo(h.gh, {
        prs: [rawPr(1, { labels: withHoldLabels, timelineItems: truncTl, commits: { totalCount: 6, nodes: grokCommits }, comments: { nodes: [louis(id, body, t)] } })],
        queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
        killSwitch: { status: 200, body: { name: 'GROK_BOT_KILL_SWITCH', value: 'off' } },
      });
      h.gh.on('GET', `${API}/issues/1/events`, {
        status: 200,
        body: [{ event: 'labeled', label: { name: 'queue' }, actor: { login: 'louistrue' }, created_at: iso(NOW - 500_000) }],
      });
      h.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      h.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      h.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const res = await runTick({ storage: store, client: h.client, repo: REPO, now: () => NOW, grokManagerEnabled: true, budget: 200 });
      const postMem = store.data.get('memory') as ReturnType<typeof emptyMemory>;
      const replyBody = (h.gh.calls('POST', `${API}/issues/1/comments`)[0]?.body as { body: string } | undefined)?.body ?? '';
      expect([res.report.ok, h.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0]);
      if (expectAck) {
        expect(postMem.grok?.budgetHolds['1']).toBeUndefined();
        expect(postMem.grok?.budgetAcks['1']).toBe(NOW);
        expect(replyBody).toContain('Grok Bot budget hold acknowledged');
        expect(replyBody).toContain('Remove the hold label directly to release.');
      } else {
        expect(postMem.grok?.budgetHolds['1']).toBeDefined();
        expect(replyBody).toContain('only a comment without the Grok Bot marker can release it');
      }
    }

    // 6. Ordinary command replies are tagged uniquely (two identical `/queue hold` comments don't collide) and recovery POST transport/budget failures keep `started`.
    const ordStore = new MemoryStorage();
    ordStore.data.set('memory', emptyMemory());
    ordStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const o1 = harness();
    scriptRepo(o1.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, comments: { nodes: [louis(1160, '/queue hold', t), louis(1161, '/queue hold', t)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    o1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    o1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    // Put 1: journal, Put 2: started(#1160), Put 3: done(#1160), Put 4: started(#1161) -> die before POST(#1161).
    let oPut = 0;
    const oOrigPut = ordStore.put.bind(ordStore);
    ordStore.put = async (entries) => {
      oPut++;
      await oOrigPut(entries);
      if (oPut === 4) throw new Error('worker died after persisting started for #1161');
    };
    await runTick({ storage: ordStore, client: o1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 100, botLogin: 'queue-bot' });
    ordStore.put = oOrigPut;
    const reply1160 = (o1.gh.calls('POST', `${API}/issues/1/comments`)[0].body as { body: string }).body;
    expect(reply1160).toContain('<!-- queue-bot:reply-to=1160 -->');

    // Tick 2: GET returns #1160's reply (same visible text, different tag) and POST throws ECONNREFUSED -> keeps journal `started` (no lost reply!).
    const o2 = harness();
    scriptRepo(o2.gh, { prs: [] });
    o2.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [{ id: 1, body: reply1160, created_at: iso(NOW), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    o2.gh.on('POST', `${API}/issues/1/comments`, () => { throw new Error('ECONNREFUSED'); });
    const oRes2 = await runTick({ storage: ordStore, client: o2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 100, botLogin: 'queue-bot' });
    expect([oRes2.report.recovered, oRes2.report.ok, ordStore.data.get('journal') !== null]).toEqual([true, false, true]);

    // Tick 3: GET still has only #1160's reply and POST hits budget limit -> still keeps journal `started` (ordinary reply not lost!).
    const o3Budget = harness();
    scriptRepo(o3Budget.gh, { prs: [] });
    o3Budget.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [{ id: 1, body: reply1160, created_at: iso(NOW), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    o3Budget.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const oRes3b = await runTick({ storage: ordStore, client: o3Budget.client, repo: REPO, now: () => NOW + 8_000, grokManagerEnabled: false, budget: 1, botLogin: 'queue-bot' });
    expect([oRes3b.report.recovered, oRes3b.report.ok, ordStore.data.get('journal') !== null]).toEqual([true, false, true]);

    // Tick 4: GET still has only #1160's reply and POST succeeds -> #1161's reply lands cleanly with its own tag and journal clears!
    const o3 = harness();
    scriptRepo(o3.gh, { prs: [] });
    o3.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [{ id: 1, body: reply1160, created_at: iso(NOW), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    o3.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const oRes3 = await runTick({ storage: ordStore, client: o3.client, repo: REPO, now: () => NOW + 10_000, grokManagerEnabled: false, budget: 100, botLogin: 'queue-bot' });
    expect([oRes3.report.recovered, oRes3.report.ok, ordStore.data.get('journal')]).toEqual([true, true, null]);
    expect((o3.gh.calls('POST', `${API}/issues/1/comments`)[0].body as { body: string }).body).toContain('<!-- queue-bot:reply-to=1161 -->');
  });

  it('addresses all CodeRabbit review findings (batch hold block, dependent no-op order, unknown removal reply, conflicted unread, ungated REST-only, delete+add continuity, token failure, ambiguous DELETE)', async () => {
    const t = NOW - 60_000;
    const withHoldLabels = { nodes: [{ name: 'queue' }, { name: 'queue:hold' }] };
    const queueEvt = { __typename: 'LabeledEvent' as const, id: 'Q0', createdAt: iso(NOW - 400_000), label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } };
    const holdEvt = { __typename: 'LabeledEvent' as const, id: 'H0', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } };
    const full = (nodes: NonNullable<RawPr['timelineItems']>['nodes']) => ({ filteredCount: nodes.length, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes });

    // CR #1: batch [#1, #2] is green; #2's hold DELETE fails (422) -> #1's mergeEntry MUST be skipped even though #2 has no mergeEntry action.
    const batchStore = new MemoryStorage();
    const bMem = emptyMemory();
    bMem.baseSha = MAIN_SHA;
    const pr1 = rawPr(1);
    const pr2 = rawPr(2, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [louis(1201, '/queue release', t)] } });
    bMem.entries['1'] = { readySince: NOW - 500_000, headSha: pr1.headRefOid, admitted: true, admitDecisionId: null, ejectedHead: null };
    bMem.entries['2'] = { readySince: NOW - 500_000, headSha: pr2.headRefOid, admitted: true, admitDecisionId: null, ejectedHead: null };
    bMem.batches.push({
      id: 'b-0002',
      ref: 'queue/main/b-0002',
      baseSha: MAIN_SHA,
      status: 'testing',
      entries: [
        { pr: 1, headSha: pr1.headRefOid, tree: 't1'.padEnd(40, '0'), merged: false },
        { pr: 2, headSha: pr2.headRefOid, tree: 't2'.padEnd(40, '0'), merged: false },
      ],
      refSha: 'bsha2'.padEnd(40, '0'),
      createdAt: NOW - 120_000,
      testingSince: NOW - 60_000,
      singleton: false,
      conflict: null,
    });
    batchStore.data.set('memory', bMem);
    batchStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hb = harness();
    scriptRepo(hb.gh, {
      prs: [pr1, pr2],
      extras: { 1: pr1, 2: pr2 },
      queueRefs: [{ name: 'queue/main/b-0002', sha: 'bsha2'.padEnd(40, '0') }],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    const requiredGreenJobs = POLICY.queueRef.requiredChecks.map((name, i) => ({ id: 200 + i, name, status: 'completed', conclusion: 'success', steps: [] }));
    hb.gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 2, name: 'CI', head_sha: 'bsha2'.padEnd(40, '0'), head_branch: 'queue/main/b-0002', run_attempt: 1, status: 'completed', conclusion: 'success', html_url: 'https://x/2' }] } });
    hb.gh.on('GET', `${API}/actions/runs/2/attempts/1/jobs`, { status: 200, body: { total_count: requiredGreenJobs.length, jobs: requiredGreenJobs } });
    hb.gh.on('DELETE', `${API}/issues/2/labels/queue%3Ahold`, { status: 422, body: { message: 'Validation Failed' } });
    hb.gh.on('PUT', `${API}/pulls/1/merge`, { status: 200, body: { merged: true, sha: 'm1'.padEnd(40, '0') } });
    hb.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    hb.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rb = await runTick({ storage: batchStore, client: hb.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rb.report.ok, hb.gh.calls('PUT', `${API}/pulls/1/merge`).length]).toEqual([true, 0]);
    expect(rb.report.actions.some((a) => a.kind === 'mergeEntry' && a.pr === 1 && a.status === 'skipped')).toBe(true);

    // CR #2: dependent no-op release (#1212) after a refused DELETE (#1211 -> 422) must NOT advance appliedOrder or expire held older release (#1210).
    const noopStore = new MemoryStorage();
    noopStore.data.set('memory', emptyMemory());
    noopStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const n10 = gql(1210, '/queue release', NOW - 120_000, 'alice');
    const n11 = gql(1211, '/queue release', NOW - 90_000, 'bob');
    const n12 = gql(1212, '/queue release', NOW - 60_000, 'bob');
    const hn1 = harness();
    scriptRepo(hn1.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [n10, n11, n12] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hn1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    hn1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    hn1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 422, body: { message: 'err' } });
    hn1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hn1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: noopStore, client: hn1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect((noopStore.data.get('cursor') as CommandCursor).appliedOrder).toBeUndefined();
    const hn2 = harness();
    scriptRepo(hn2.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [n10, n11, n12] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hn2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    hn2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hn2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hn2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rn2 = await runTick({ storage: noopStore, client: hn2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([rn2.report.ok, hn2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // CR #3: started in-flight hold DELETE recovered after restart replies with "outcome could not be verified after a restart", NOT "did not take effect".
    const unkStore = new MemoryStorage();
    unkStore.data.set('memory', emptyMemory());
    unkStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hu1 = harness();
    scriptRepo(hu1.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [louis(1220, '/queue release', t)] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hu1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hu1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hu1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    unkStore.crashOnPut(3); // Put 1 journal, Put 2 started(label), DELETE runs, crash on Put 3 before recording done
    await runTick({ storage: unkStore, client: hu1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const hu2 = harness();
    scriptRepo(hu2.gh, { prs: [], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hu2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const ru2 = await runTick({ storage: unkStore, client: hu2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    const unkReply = (hu2.gh.calls('POST', `${API}/issues/1/comments`)[0]?.body as { body: string } | undefined)?.body ?? '';
    expect([ru2.report.recovered, ru2.report.ok, hu2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, true, 0]);
    expect(unkReply).toContain('outcome could not be verified');
    expect(unkReply).not.toContain('did not take effect');

    // CR #4: conflicted pending command is NOT expired against its stale stored body while conflicted; once settled on edited `/queue priority high`, it runs.
    const confStore = new MemoryStorage();
    confStore.data.set('memory', emptyMemory());
    confStore.data.set('cursor', {
      since: CURSOR.since,
      seen: [],
      readAt: READ_AT,
      pending: [{ commentId: 1230, target: 1, author: 'alice', authorCanWrite: false, body: '/queue release', grokRun: null, createdAt: NOW - 120_000, held: true, heldAt: { holdLabel: false } }],
      appliedOrder: { '1:hold': { at: NOW - 30_000, id: 1231 } },
    });
    const hc1 = harness();
    scriptRepo(hc1.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [null, gql(1230, '/queue release', NOW - 120_000, 'alice')] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hc1.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(1230, '/queue priority high', NOW - 120_000, 'User', 'alice')] });
    hc1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: confStore, client: hc1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const cc1 = confStore.data.get('cursor') as CommandCursor;
    expect([(cc1.pending ?? []).map((c) => c.commentId), hasIdInRanges(cc1.evictedIds, 1230)]).toEqual([[1230], false]);
    const hc2 = harness();
    scriptRepo(hc2.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [gql(1230, '/queue priority high', NOW - 120_000, 'alice')] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hc2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    hc2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hc2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: confStore, client: hc2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect((confStore.data.get('memory') as ReturnType<typeof emptyMemory>).priorities['1']).toBe('high');

    // CR #5: ungated PR (no workflow changes) does NOT bind a REST-only `/queue approve-workflows` comment.
    const hUngated = harness();
    scriptRepo(hUngated.gh, { prs: [rawPr(1, { comments: { nodes: [null] } })] });
    hUngated.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [rest(1240, APPROVE, t, 'User', 'louistrue')] });
    const rUngated = await readWorld({ client: hUngated.client, repo: REPO, memory: emptyMemory(), cursor: HEADS, now: NOW });
    expect(rUngated.world.prs[0].workflowApproval).toBeNull();

    // CR #6: release (#1250 DELETE) + hold (#1251 POST) + held release (#1252 perm 502) preserves awaited-ADD count baseline accounting for the DELETE so #1252 applies on tick 2.
    const daStore = new MemoryStorage();
    daStore.data.set('memory', emptyMemory());
    daStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const d50 = gql(1250, '/queue release', NOW - 150_000, 'bob');
    const d51 = gql(1251, '/queue hold', NOW - 120_000, 'bob');
    const d52 = gql(1252, '/queue release', NOW - 90_000, 'alice');
    const hd1 = harness();
    scriptRepo(hd1.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [d50, d51, d52] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hd1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    hd1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    hd1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hd1.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    hd1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hd1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: daStore, client: hd1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    const unholdEvt = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue:hold' } };
    const botHoldEvt = { __typename: 'LabeledEvent' as const, id: 'HB', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'queue-bot', __typename: 'Bot' } };
    const hd2 = harness();
    scriptRepo(hd2.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt, unholdEvt, botHoldEvt]), comments: { nodes: [d50, d51, d52] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hd2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    hd2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hd2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hd2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rd2 = await runTick({ storage: daStore, client: hd2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    expect([rd2.report.ok, hd2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // CR #7: installation token 502 before comment POST preserves queued pendingReplies and clears ledger key so next tick sends the reply.
    const tokStore = new MemoryStorage();
    tokStore.data.set('memory', emptyMemory());
    tokStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT, pendingReplies: [{ target: 1, kind: 'expired', ids: [[1260, 1260]] }] });
    const ht1 = harness();
    scriptRepo(ht1.gh, { prs: [] });
    const origPost = ht1.client.post.bind(ht1.client);
    ht1.client.post = async (path, body, opts) => {
      if (path === `${API}/issues/1/comments`) {
        throw new GitHubApiError({ status: 502, method: 'POST', path: '/app/installations/42/access_tokens', githubMessage: 'Bad Gateway' });
      }
      return origPost(path, body, opts);
    };
    await runTick({ storage: tokStore, client: ht1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 50 });
    expect((tokStore.data.get('cursor') as CommandCursor).pendingReplies).toEqual([{ target: 1, kind: 'expired', ids: [[1260, 1260]] }]);
    const ht2 = harness();
    scriptRepo(ht2.gh, { prs: [] });
    ht2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    await runTick({ storage: tokStore, client: ht2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 50 });
    expect([ht2.gh.calls('POST', `${API}/issues/1/comments`).length, (tokStore.data.get('cursor') as CommandCursor).pendingReplies]).toEqual([1, undefined]);

    // CR #8: ambiguous 502 on an older release DELETE (#1270) must NOT mark holdLabel:false on a newer held release (#1271), so #1271 still applies when the hold remained intact.
    const ambStore = new MemoryStorage();
    ambStore.data.set('memory', emptyMemory());
    ambStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const a70 = gql(1270, '/queue release', NOW - 120_000, 'bob');
    const a71 = gql(1271, '/queue release', NOW - 60_000, 'alice');
    const ha1 = harness();
    scriptRepo(ha1.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [a70, a71] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    ha1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    ha1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    ha1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 502, body: { message: 'Bad Gateway' } });
    ha1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    ha1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: ambStore, client: ha1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const ha2 = harness();
    scriptRepo(ha2.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [a70, a71] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    ha2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    ha2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    ha2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    ha2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const ra2 = await runTick({ storage: ambStore, client: ha2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([ra2.report.ok, ha2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // Astra R2 #1: recovered journal with a pending mergeEntry defers merge to fresh planning so a newly added queue:hold blocks merge (0 PUTs).
    const r2mStore = new MemoryStorage();
    const r2mMem = emptyMemory();
    r2mMem.baseSha = MAIN_SHA;
    const r2Pr1 = rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]) });
    r2mMem.entries['1'] = { readySince: NOW - 500_000, headSha: r2Pr1.headRefOid, admitted: true, admitDecisionId: null, ejectedHead: null };
    r2mMem.batches.push({
      id: 'b-0009',
      ref: 'queue/main/b-0009',
      baseSha: MAIN_SHA,
      status: 'testing',
      entries: [{ pr: 1, headSha: r2Pr1.headRefOid, tree: 't9'.padEnd(40, '0'), merged: false }],
      refSha: 'bsha9'.padEnd(40, '0'),
      createdAt: NOW - 120_000,
      testingSince: NOW - 60_000,
      singleton: false,
      conflict: null,
    });
    r2mStore.data.set('memory', r2mMem);
    r2mStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    r2mStore.data.set('journal', {
      tickId: 't-prev',
      startedAt: NOW - 5_000,
      controlIssue: 0,
      holdLabel: 'queue:hold',
      memory: r2mMem,
      items: [
        { prepared: { key: '-|1|1280|comment', action: { kind: 'comment', target: 1, inReplyTo: 1280, body: 'ok\n<!-- queue-bot:reply-to=1280 -->' } }, state: 'started' },
        { prepared: { key: 'b-0009|1|h1|mergeEntry', action: { kind: 'mergeEntry', batchId: 'b-0009', pr: 1, headSha: r2Pr1.headRefOid, expectTree: 't9'.padEnd(40, '0') }, expectedBaseSha: MAIN_SHA, ref: 'queue/main/b-0009' }, state: 'pending' },
      ],
    } as Journal);
    const hm = harness();
    scriptRepo(hm.gh, { prs: [r2Pr1], extras: { 1: r2Pr1 }, queueRefs: [{ name: 'queue/main/b-0009', sha: 'bsha9'.padEnd(40, '0') }], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hm.gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: [] });
    hm.gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 9, name: 'CI', head_sha: 'bsha9'.padEnd(40, '0'), head_branch: 'queue/main/b-0009', run_attempt: 1, status: 'completed', conclusion: 'success', html_url: 'https://x/9' }] } });
    hm.gh.on('GET', `${API}/actions/runs/9/attempts/1/jobs`, { status: 200, body: { total_count: requiredGreenJobs.length, jobs: requiredGreenJobs } });
    hm.gh.on('PUT', `${API}/pulls/1/merge`, { status: 200, body: { merged: true, sha: 'm9'.padEnd(40, '0') } });
    hm.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hm.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rmRes = await runTick({ storage: r2mStore, client: hm.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    expect([rmRes.report.recovered, rmRes.report.ok, hm.gh.calls('PUT', `${API}/pulls/1/merge`).length]).toEqual([true, true, 0]);

    // Astra R2 #3 + #4: ordinary `/queue status` reply encountering installation-token 502 on initial attempt (and 401 on recovery) stays in journal and lands once healthy.
    const stTokStore = new MemoryStorage();
    stTokStore.data.set('memory', emptyMemory());
    stTokStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hs1 = harness();
    scriptRepo(hs1.gh, { prs: [rawPr(1, { comments: { nodes: [louis(1285, '/queue status', t)] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hs1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const hs1OrigPost = hs1.client.post.bind(hs1.client);
    hs1.client.post = async (path, body, opts) => {
      if (path === `${API}/issues/1/comments`) throw new GitHubApiError({ status: 502, method: 'POST', path: '/app/installations/42/access_tokens', githubMessage: 'Bad Gateway' });
      return hs1OrigPost(path, body, opts);
    };
    const rs1 = await runTick({ storage: stTokStore, client: hs1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 100 });
    expect([rs1.report.ok, stTokStore.data.get('journal') !== null]).toEqual([false, true]);
    const hs2 = harness();
    scriptRepo(hs2.gh, { prs: [rawPr(1, { comments: { nodes: [louis(1285, '/queue status', t)] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hs2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hs2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rs2 = await runTick({ storage: stTokStore, client: hs2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 100 });
    expect([rs2.report.recovered, rs2.report.ok, hs2.gh.calls('POST', `${API}/issues/1/comments`).length]).toEqual([true, true, 1]);

    // Astra R2 #5: two consecutive `/queue release` commands with 422 DELETE -> BOTH replies say `did not take effect` (no false `#1 is not on hold.`).
    const dupRelStore = new MemoryStorage();
    dupRelStore.data.set('memory', emptyMemory());
    dupRelStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hdr = harness();
    scriptRepo(hdr.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [louis(1290, '/queue release', t - 5_000), louis(1291, '/queue release', t)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hdr.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 422, body: { message: 'Validation Failed' } });
    hdr.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hdr.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: dupRelStore, client: hdr.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const dupReplies = hdr.gh.calls('POST', `${API}/issues/1/comments`).map((c) => (c.body as { body: string }).body);
    expect(dupReplies).toHaveLength(2);
    expect(dupReplies.every((b) => b.includes('did not take effect') && !b.includes('not on hold'))).toBe(true);

    // Astra R2 #6: unrelated partial PR read (null file node) + truncated hold timeline + perm 502 still preserves REST hold recovery on tick 2.
    const filler100 = Array.from({ length: 100 }, (_, i) => ({ __typename: 'LabeledEvent' as const, id: `RF${i}`, createdAt: iso(NOW - 20_000 + i), label: { name: 'other' }, actor: { login: 'louistrue', __typename: 'User' } }));
    const trunc101 = { filteredCount: 101, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: filler100 };
    const partStore = new MemoryStorage();
    partStore.data.set('memory', emptyMemory());
    partStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const hp1 = harness();
    scriptRepo(hp1.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: trunc101, files: { pageInfo: { hasNextPage: false }, nodes: [null] }, comments: { nodes: [gql(1295, '/queue release', t, 'alice')] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hp1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    hp1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: partStore, client: hp1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const hp2 = harness();
    scriptRepo(hp2.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: trunc101, comments: { nodes: [gql(1295, '/queue release', t, 'alice')] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hp2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    hp2.gh.on('GET', `${API}/issues/1/events`, { status: 200, body: [{ event: 'labeled', label: { name: 'queue:hold' }, created_at: iso(NOW - 600_000) }] });
    hp2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hp2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hp2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rp2 = await runTick({ storage: partStore, client: hp2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200 });
    expect([rp2.report.ok, hp2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // Astra R2 #7: legacy untagged journal failure reply already posted before upgrade does NOT duplicate after upgrade.
    const upgStore = new MemoryStorage();
    upgStore.data.set('memory', emptyMemory());
    upgStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    upgStore.data.set('journal', {
      tickId: 't-old',
      startedAt: NOW - 5_000,
      controlIssue: 0,
      holdLabel: 'queue:hold',
      memory: emptyMemory(),
      items: [
        { prepared: { key: null, action: { kind: 'label', pr: 1, add: [], remove: ['queue:hold'] } }, state: 'failed', detail: '422 err' },
        { prepared: { key: '-|1|1299|comment', action: { kind: 'comment', target: 1, inReplyTo: 1299, body: '#1 is released from hold.', confirms: { from: 0, to: 1, command: '/queue release' } } }, state: 'started' },
      ],
    } as Journal);
    const hu = harness();
    scriptRepo(hu.gh, { prs: [] });
    hu.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [{ id: 1300, body: '<!-- queue-bot -->\n`/queue release` did not take effect: 422 err\n\nComment again to retry.', created_at: iso(NOW - 4_000), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    hu.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const ru = await runTick({ storage: upgStore, client: hu.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 50, botLogin: 'queue-bot' });
    expect([ru.report.recovered, ru.report.ok, hu.gh.calls('POST', `${API}/issues/1/comments`).length]).toEqual([true, true, 0]);

    // Legacy untagged reply with an identical earlier-command reply within 15 min (id < inReplyTo, created_at < startedAt) still sends the new reply.
    const upgStore2 = new MemoryStorage();
    upgStore2.data.set('memory', emptyMemory());
    upgStore2.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    upgStore2.data.set('journal', {
      tickId: 't-old2',
      startedAt: NOW - 5_000,
      controlIssue: 0,
      holdLabel: 'queue:hold',
      memory: emptyMemory(),
      items: [
        { prepared: { key: null, action: { kind: 'label', pr: 1, add: [], remove: ['queue:hold'] } }, state: 'failed', detail: '422 err' },
        { prepared: { key: '-|1|1299|comment', action: { kind: 'comment', target: 1, inReplyTo: 1299, body: '#1 is released from hold.', confirms: { from: 0, to: 1, command: '/queue release' } } }, state: 'started' },
      ],
    } as Journal);
    const huOld = harness();
    scriptRepo(huOld.gh, { prs: [] });
    huOld.gh.on('GET', `${API}/issues/1/comments`, {
      status: 200,
      body: [{ id: 1250, body: '<!-- queue-bot -->\n`/queue release` did not take effect: 422 err\n\nComment again to retry.', created_at: iso(NOW - 120_000), user: { login: 'queue-bot[bot]', type: 'Bot' } }],
    });
    huOld.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    const ruOld = await runTick({ storage: upgStore2, client: huOld.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 50, botLogin: 'queue-bot' });
    expect([ruOld.report.recovered, ruOld.report.ok, huOld.gh.calls('POST', `${API}/issues/1/comments`).length]).toEqual([true, true, 1]);

    // Astra R3 #3: starting unheld, `hold -> release -> hold` + newer held `release` (perm 502) tracks final ADD index and counts so tick 2 applies release (1 DELETE).
    const multiStore = new MemoryStorage();
    multiStore.data.set('memory', emptyMemory());
    multiStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const m1 = gql(1300, '/queue hold', NOW - 180_000, 'bob');
    const m2 = gql(1301, '/queue release', NOW - 150_000, 'bob');
    const m3 = gql(1302, '/queue hold', NOW - 120_000, 'bob');
    const m4 = gql(1303, '/queue release', NOW - 90_000, 'alice');
    const hm1 = harness();
    scriptRepo(hm1.gh, { prs: [rawPr(1, { timelineItems: full([queueEvt]), comments: { nodes: [m1, m2, m3, m4] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hm1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    hm1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    hm1.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    hm1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hm1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hm1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: multiStore, client: hm1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    const bHold1 = { __typename: 'LabeledEvent' as const, id: 'BH1', createdAt: iso(NOW), label: { name: 'queue:hold' }, actor: { login: 'queue-bot', __typename: 'Bot' } };
    const bUnhold = { __typename: 'UnlabeledEvent' as const, label: { name: 'queue:hold' } };
    const bHold2 = { __typename: 'LabeledEvent' as const, id: 'BH2', createdAt: iso(NOW + 1_000), label: { name: 'queue:hold' }, actor: { login: 'queue-bot', __typename: 'Bot' } };
    const hm2 = harness();
    scriptRepo(hm2.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, bHold1, bUnhold, bHold2]), comments: { nodes: [m1, m2, m3, m4] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hm2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    hm2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hm2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hm2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rm2 = await runTick({ storage: multiStore, client: hm2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    expect([rm2.report.ok, hm2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // Astra R3 #4: ambiguous transport failure on hold DELETE reports "outcome could not be verified" (not "did not take effect") for both consecutive release replies.
    const ambReplyStore = new MemoryStorage();
    ambReplyStore.data.set('memory', emptyMemory());
    ambReplyStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const har = harness();
    scriptRepo(har.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, holdEvt]), comments: { nodes: [louis(1310, '/queue release', t - 5_000), louis(1311, '/queue release', t)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    har.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, () => { throw new Error('connection reset after delete'); });
    har.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    har.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: ambReplyStore, client: har.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const ambReplies = har.gh.calls('POST', `${API}/issues/1/comments`).map((c) => (c.body as { body: string }).body);
    expect(ambReplies).toHaveLength(2);
    expect(ambReplies.every((b) => b.includes('outcome could not be verified') && !b.includes('did not take effect'))).toBe(true);

    // Astra R4 #2: `hold -> release -> hold` + delayed `release` preserves continuity across (a) first ADD 422 + DELETE 404 + final ADD 200
    // and (b) first ADD 200 + DELETE 422 + final redundant ADD 200 (both produce only 1 LabeledEvent / 0 UnlabeledEvent; next tick sends 1 DELETE).
    for (const mode of ['add422-del404', 'del422-redundantAdd'] as const) {
      const fStore = new MemoryStorage();
      fStore.data.set('memory', emptyMemory());
      fStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
      const hf1 = harness();
      let addCalls = 0;
      scriptRepo(hf1.gh, { prs: [rawPr(1, { timelineItems: full([queueEvt]), comments: { nodes: [m1, m2, m3, m4] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      hf1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
      hf1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
      hf1.gh.on('POST', `${API}/issues/1/labels`, () => (mode === 'add422-del404' && ++addCalls === 1 ? { status: 422, body: { message: 'rejected' } } : { status: 200, body: [] }));
      hf1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, () => (mode === 'add422-del404' ? { status: 404, body: { message: 'Label does not exist' } } : { status: 422, body: { message: 'rejected' } }));
      hf1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      hf1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      await runTick({ storage: fStore, client: hf1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
      const hf2 = harness();
      scriptRepo(hf2.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, bHold1]), comments: { nodes: [m1, m2, m3, m4] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
      hf2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
      hf2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
      hf2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
      hf2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
      const rf2 = await runTick({ storage: fStore, client: hf2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
      expect([mode, rf2.report.ok, hf2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([mode, true, 1]);
    }

    // Pre-tick hold + failed DELETE (422) + redundant ADD (200) preserves the pre-tick holdToken so delayed release still runs on tick 2.
    const preStore = new MemoryStorage();
    preStore.data.set('memory', emptyMemory());
    preStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const preHoldEvt = { __typename: 'LabeledEvent' as const, id: 'PRE_H1', createdAt: iso(NOW - 300_000), label: { name: 'queue:hold' }, actor: { login: 'alice', __typename: 'User' } };
    const hpre1 = harness();
    scriptRepo(hpre1.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, preHoldEvt]), comments: { nodes: [m2, m3, m4] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hpre1.gh.on('GET', `${API}/collaborators/bob/permission`, { status: 200, body: { permission: 'write' } });
    hpre1.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 502, body: { message: 'err' } });
    hpre1.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 422, body: { message: 'rejected' } });
    hpre1.gh.on('POST', `${API}/issues/1/labels`, { status: 200, body: [] });
    hpre1.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hpre1.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    await runTick({ storage: preStore, client: hpre1.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    const hpre2 = harness();
    scriptRepo(hpre2.gh, { prs: [rawPr(1, { labels: withHoldLabels, timelineItems: full([queueEvt, preHoldEvt]), comments: { nodes: [m2, m3, m4] } })], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hpre2.gh.on('GET', `${API}/collaborators/alice/permission`, { status: 200, body: { permission: 'write' } });
    hpre2.gh.on('DELETE', `${API}/issues/1/labels/queue%3Ahold`, { status: 200, body: [] });
    hpre2.gh.on('POST', `${API}/issues/1/comments`, { status: 201, body: {} });
    hpre2.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rpre2 = await runTick({ storage: preStore, client: hpre2.client, repo: REPO, now: () => NOW + 5_000, grokManagerEnabled: false, budget: 200, botLogin: 'queue-bot' });
    expect([rpre2.report.ok, hpre2.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1]);

    // Astra R5 #1+#2: full-tick recovery of a legacy journal (no `holdLabel`) defers the `started` merge, then the immediate
    // replan from a stale GraphQL PR snapshot without `queue:hold` still defers when `mergeEntry`'s final REST read sees `queue:hold` (0 PUTs).
    const r5Store = new MemoryStorage();
    const r5Pr = rawPr(1, { timelineItems: full([queueEvt]), comments: { nodes: [] } });
    const r5Tree = 't5'.padEnd(40, '0');
    const r5Mem = emptyMemory();
    r5Mem.baseSha = MAIN_SHA;
    r5Mem.entries['1'] = { readySince: NOW - 500_000, headSha: r5Pr.headRefOid, admitted: true, admitDecisionId: null, ejectedHead: null };
    r5Mem.batches.push({
      id: 'b-0005',
      ref: 'queue/main/b-0005',
      baseSha: MAIN_SHA,
      refSha: 'b5'.padEnd(40, '0'),
      status: 'testing',
      createdAt: NOW - 30_000,
      testingSince: NOW - 20_000,
      singleton: false,
      conflict: null,
      tipTree: r5Tree,
      entries: [{ pr: 1, headSha: r5Pr.headRefOid, tree: r5Tree, merged: false }],
    });
    r5Store.data.set('memory', r5Mem);
    r5Store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    r5Store.data.set('journal', {
      tickId: 't-legacy',
      startedAt: NOW - 5_000,
      controlIssue: 0,
      memory: r5Mem,
      items: [{ prepared: { key: `b-0005|1|${r5Pr.headRefOid}|mergeEntry`, action: { kind: 'mergeEntry', batchId: 'b-0005', pr: 1, headSha: r5Pr.headRefOid, expectTree: r5Tree }, expectedBaseSha: MAIN_SHA, ref: 'queue/main/b-0005' }, state: 'started' }],
    } as Journal);
    const hr5 = harness();
    scriptRepo(hr5.gh, { prs: [r5Pr], extras: { 1: r5Pr }, queueRefs: [{ name: 'queue/main/b-0005', sha: 'b5'.padEnd(40, '0') }], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hr5.gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: MAIN_SHA } } });
    hr5.gh.on('GET', `${API}/pulls/1`, { status: 200, body: { number: 1, state: 'open', merged: false, merge_commit_sha: null, draft: false, title: 'T', body: null, user: { login: 'u' }, head: { sha: r5Pr.headRefOid }, base: { ref: 'main' }, labels: [{ name: 'queue' }, { name: 'queue:hold' }] } });
    hr5.gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 501, name: 'CI', head_sha: 'b5'.padEnd(40, '0'), head_branch: 'queue/main/b-0005', status: 'completed', conclusion: 'success', run_attempt: 1, html_url: 'https://x/501' }] } });
    hr5.gh.on('GET', `${API}/actions/runs/501/attempts/1/jobs`, { status: 200, body: { total_count: requiredGreenJobs.length, jobs: requiredGreenJobs } });
    hr5.gh.on('PUT', `${API}/pulls/1/merge`, { status: 200, body: { sha: 'm5'.padEnd(40, '0'), merged: true } });
    hr5.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rr5 = await runTick({ storage: r5Store, client: hr5.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const r5Merges = rr5.report.actions.filter((a) => a.kind === 'mergeEntry');
    expect([rr5.report.recovered, rr5.report.ok, r5Merges.length, r5Merges.every((a) => a.status === 'skipped'), hr5.gh.calls('PUT', `${API}/pulls/1/merge`).length]).toEqual([true, true, 2, true, 0]);
    expect((r5Store.data.get('ledger') as Record<string, unknown>)[`b-0005|1|${r5Pr.headRefOid}|mergeEntry`]).toBeUndefined();

    // Astra R6 #1: green multi-PR batch [#1, #2] recovers `started` merge of #1; GraphQL shows both ready while REST shows `queue:hold` on sibling #2 -> 0 merge PUTs and >=1 REST read of #2.
    const r6Store = new MemoryStorage();
    const r6Pr1 = rawPr(1, { timelineItems: full([queueEvt]), comments: { nodes: [] } });
    const r6Pr2 = rawPr(2, { timelineItems: full([queueEvt]), comments: { nodes: [] } });
    const r6Tree1 = 't61'.padEnd(40, '0');
    const r6Tree2 = 't62'.padEnd(40, '0');
    const r6Mem = emptyMemory();
    r6Mem.baseSha = MAIN_SHA;
    r6Mem.entries['1'] = { readySince: NOW - 500_000, headSha: r6Pr1.headRefOid, admitted: true, admitDecisionId: null, ejectedHead: null };
    r6Mem.entries['2'] = { readySince: NOW - 499_000, headSha: r6Pr2.headRefOid, admitted: true, admitDecisionId: null, ejectedHead: null };
    r6Mem.batches.push({
      id: 'b-0006',
      ref: 'queue/main/b-0006',
      baseSha: MAIN_SHA,
      refSha: 'b6'.padEnd(40, '0'),
      status: 'testing',
      createdAt: NOW - 30_000,
      testingSince: NOW - 20_000,
      singleton: false,
      conflict: null,
      tipTree: r6Tree2,
      entries: [
        { pr: 1, headSha: r6Pr1.headRefOid, tree: r6Tree1, merged: false },
        { pr: 2, headSha: r6Pr2.headRefOid, tree: r6Tree2, merged: false },
      ],
    });
    r6Store.data.set('memory', r6Mem);
    r6Store.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    r6Store.data.set('journal', {
      tickId: 't-r6',
      startedAt: NOW - 5_000,
      controlIssue: 0,
      holdLabel: 'queue:hold',
      memory: r6Mem,
      items: [{ prepared: { key: `b-0006|1|${r6Pr1.headRefOid}|mergeEntry`, action: { kind: 'mergeEntry', batchId: 'b-0006', pr: 1, headSha: r6Pr1.headRefOid, expectTree: r6Tree1 }, expectedBaseSha: MAIN_SHA, ref: 'queue/main/b-0006' }, state: 'started' }],
    } as Journal);
    const hr6 = harness();
    scriptRepo(hr6.gh, { prs: [r6Pr1, r6Pr2], extras: { 1: r6Pr1, 2: r6Pr2 }, queueRefs: [{ name: 'queue/main/b-0006', sha: 'b6'.padEnd(40, '0') }], queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } } });
    hr6.gh.on('GET', `${API}/git/ref/heads/main`, { status: 200, body: { object: { sha: MAIN_SHA } } });
    hr6.gh.on('GET', `${API}/pulls/1`, { status: 200, body: { number: 1, state: 'open', merged: false, merge_commit_sha: null, draft: false, title: 'T1', body: null, user: { login: 'u' }, head: { sha: r6Pr1.headRefOid }, base: { ref: 'main' }, labels: [{ name: 'queue' }] } });
    hr6.gh.on('GET', `${API}/pulls/2`, { status: 200, body: { number: 2, state: 'open', merged: false, merge_commit_sha: null, draft: false, title: 'T2', body: null, user: { login: 'u' }, head: { sha: r6Pr2.headRefOid }, base: { ref: 'main' }, labels: [{ name: 'queue' }, { name: 'queue:hold' }] } });
    hr6.gh.on('GET', `${API}/actions/runs`, { status: 200, body: { workflow_runs: [{ id: 601, name: 'CI', head_sha: 'b6'.padEnd(40, '0'), head_branch: 'queue/main/b-0006', status: 'completed', conclusion: 'success', run_attempt: 1, html_url: 'https://x/601' }] } });
    hr6.gh.on('GET', `${API}/actions/runs/601/attempts/1/jobs`, { status: 200, body: { total_count: requiredGreenJobs.length, jobs: requiredGreenJobs } });
    hr6.gh.on('PUT', `${API}/pulls/1/merge`, { status: 200, body: { sha: 'm6'.padEnd(40, '0'), merged: true } });
    hr6.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const rr6 = await runTick({ storage: r6Store, client: hr6.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    const r6Merges = rr6.report.actions.filter((a) => a.kind === 'mergeEntry');
    expect([rr6.report.recovered, rr6.report.ok, r6Merges.length, r6Merges.every((a) => a.status === 'skipped'), hr6.gh.calls('GET', `${API}/pulls/2`).length, hr6.gh.calls('PUT', `${API}/pulls/1/merge`).length]).toEqual([true, true, 2, true, 1, 0]);
    expect((r6Store.data.get('ledger') as Record<string, unknown>)[`b-0006|1|${r6Pr1.headRefOid}|mergeEntry`]).toBeUndefined();

    // Claude PRRT_kwDOQ3UF-87FoMZ3: filteredCount=150 with 100 oldest nodes and both pageInfo flags false is unproven (falls back to REST and expires release predating newer hold).
    const oldest100 = [
      ...Array.from({ length: 99 }, () => ({ __typename: 'LabeledEvent' as const, label: { name: 'queue' }, actor: { login: 'louistrue', __typename: 'User' } })),
      { __typename: 'LabeledEvent' as const, id: 'H_OLD', createdAt: iso(NOW - 600_000), label: { name: 'queue:hold' }, actor: { login: 'louistrue', __typename: 'User' } },
    ];
    const hGap = harness();
    scriptRepo(hGap.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: { filteredCount: 150, pageInfo: { hasPreviousPage: false, hasNextPage: false }, nodes: oldest100 }, comments: { nodes: [louis(1400, '/queue release', NOW - 120_000)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hGap.gh.on('GET', `${API}/issues/1/events`, { status: 200, body: [{ event: 'labeled', label: { name: 'queue:hold' }, created_at: iso(NOW - 60_000) }] });
    hGap.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 200, body: [] });
    hGap.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    hGap.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const gapStore = new MemoryStorage();
    gapStore.data.set('memory', emptyMemory());
    gapStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const rGap = await runTick({ storage: gapStore, client: hGap.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rGap.report.ok, hGap.gh.calls('GET', `${API}/issues/1/events`).length, hGap.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 1, 0]);

    // Genuine tail page (filteredCount=150, 100 nodes, hasPreviousPage:true, hasNextPage:false) still proves the tail without REST fallback.
    const hTail = harness();
    scriptRepo(hTail.gh, {
      prs: [rawPr(1, { labels: withHoldLabels, timelineItems: { filteredCount: 150, pageInfo: { hasPreviousPage: true, hasNextPage: false }, nodes: oldest100 }, comments: { nodes: [louis(1401, '/queue release', NOW - 120_000)] } })],
      queueEnabled: { status: 200, body: { name: 'QUEUE_ENABLED', value: 'true' } },
    });
    hTail.gh.on('DELETE', /\/issues\/1\/labels\//, { status: 200, body: [] });
    hTail.gh.on('POST', /\/issues\/\d+\/comments$/, { status: 201, body: {} });
    hTail.gh.on('POST', `${API}/check-runs`, { status: 201, body: {} });
    const tailStore = new MemoryStorage();
    tailStore.data.set('memory', emptyMemory());
    tailStore.data.set('cursor', { since: CURSOR.since, seen: [], readAt: READ_AT });
    const rTail = await runTick({ storage: tailStore, client: hTail.client, repo: REPO, now: () => NOW, grokManagerEnabled: false, budget: 200 });
    expect([rTail.report.ok, hTail.gh.calls('GET', `${API}/issues/1/events`).length, hTail.gh.calls('DELETE', /\/issues\/1\/labels\//).length]).toEqual([true, 0, 1]);

    // Claude PRRT_kwDOQ3UF-87FoMco: duplicate snapshots disagreeing between two non-maintainer authors on a newer approval
    // comment must NOT withdraw an earlier valid maintainer approval (while an outsider-vs-maintainer disagreement still blocks it).
    for (const [secondAuthor, expectApproved] of [['outsider2', true], ['louistrue', false]] as const) {
      for (const wfFiles of [[], ['.github/workflows/ci.yml']] as const) {
        const hDup = harness();
        const memDup = emptyMemory();
        memDup.batches.push({ id: 'b-dup', ref: 'queue/main/b-dup', baseSha: MAIN_SHA, refSha: 'bd'.padEnd(40, '0'), status: 'testing', createdAt: NOW - 60_000, testingSince: NOW - 30_000, singleton: false, conflict: null, entries: [{ pr: 1, headSha: 'h1'.padEnd(40, '0'), tree: 't1'.padEnd(40, '0'), merged: false }] });
        const validAppr = louis(1410, '/queue approve-workflows', NOW - 120_000);
        const dupCopy1 = gql(1420, '/queue approve-workflows', NOW - 60_000, 'outsider1');
        const dupCopy2 = gql(1420, '/queue approve-workflows', NOW - 60_000, secondAuthor);
        const filesNode = { pageInfo: { hasNextPage: false }, nodes: wfFiles.map((path) => ({ path })) };
        const prListing = rawPr(1, { headRefOid: 'h1'.padEnd(40, '0'), files: filesNode, comments: { nodes: [validAppr, dupCopy1] } });
        const prAlias = rawPr(1, { headRefOid: 'h1'.padEnd(40, '0'), files: filesNode, comments: { nodes: [validAppr, dupCopy2] } });
        scriptRepo(hDup.gh, { prs: [prListing], extras: { 1: prAlias }, writers: ['louistrue'] });
        const rd = await read(hDup.client, CURSOR, memDup);
        const prState = rd.world.prs.find((p) => p.number === 1);
        expect([secondAuthor, wfFiles.length > 0, prState?.workflowApproval?.commentId ?? null, prState?.approvalUnread ?? false]).toEqual([
          secondAuthor,
          wfFiles.length > 0,
          expectApproved ? 1410 : null,
          !expectApproved,
        ]);
      }
    }

    // Astra R15: a pending maintainer approval (#1431) whose next-tick duplicate snapshots conflict as outsider-only (`eve1`/`eve2`)
    // preserves the pending maintainer identity and still blocks #1430, whereas a pending outsider (`eve0`) -> `eve1`/`eve2` conflict does NOT withdraw #1430.
    for (const [pendingAuthor, expectApproved] of [['louistrue', false], ['eve0', true]] as const) {
      const h15 = harness();
      const mem15 = emptyMemory();
      mem15.batches.push({ id: 'b-r15', ref: 'queue/main/b-r15', baseSha: MAIN_SHA, refSha: 'b15'.padEnd(40, '0'), status: 'testing', createdAt: NOW - 60_000, testingSince: NOW - 30_000, singleton: false, conflict: null, entries: [{ pr: 1, headSha: 'h1'.padEnd(40, '0'), tree: 't1'.padEnd(40, '0'), merged: false }] });
      const valid1430 = louis(1430, '/queue approve-workflows', NOW - 120_000);
      const conflict1 = gql(1431, '/queue approve-workflows', NOW - 60_000, 'eve1');
      const conflict2 = gql(1431, '/queue approve-workflows', NOW - 60_000, 'eve2');
      const wfNodes = { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/ci.yml' }] };
      const prL = rawPr(1, { headRefOid: 'h1'.padEnd(40, '0'), files: wfNodes, comments: { nodes: [valid1430, conflict1] } });
      const prA = rawPr(1, { headRefOid: 'h1'.padEnd(40, '0'), files: wfNodes, comments: { nodes: [valid1430, conflict2] } });
      scriptRepo(h15.gh, { prs: [prL], extras: { 1: prA }, writers: ['louistrue'] });
      const pendingCursor: CommandCursor = {
        ...CURSOR,
        pending: [{ commentId: 1431, target: 1, author: pendingAuthor, authorCanWrite: false, body: '/queue approve-workflows', grokRun: null, createdAt: NOW - 60_000, held: true }],
      };
      const r15 = await read(h15.client, pendingCursor, mem15);
      const pr15 = r15.world.prs.find((p) => p.number === 1);
      expect([pendingAuthor, pr15?.workflowApproval?.commentId ?? null, pr15?.approvalUnread ?? false]).toEqual([
        pendingAuthor,
        expectApproved ? 1430 : null,
        !expectApproved,
      ]);
    }

    // Astra R16: pending outsider (`eve0`) must NOT mask a current maintainer body-only conflict (`louistrue` approval vs hold)
    // or window-absence conflict (`louistrue` approval vs absent) on #1431 — both must still block #1430.
    for (const aliasNodes of [[louis(1430, '/queue approve-workflows', NOW - 120_000), louis(1431, '/queue hold', NOW - 60_000)], [louis(1430, '/queue approve-workflows', NOW - 120_000)]] as const) {
      const h16 = harness();
      const mem16 = emptyMemory();
      mem16.batches.push({ id: 'b-r16', ref: 'queue/main/b-r16', baseSha: MAIN_SHA, refSha: 'b16'.padEnd(40, '0'), status: 'testing', createdAt: NOW - 60_000, testingSince: NOW - 30_000, singleton: false, conflict: null, entries: [{ pr: 1, headSha: 'h1'.padEnd(40, '0'), tree: 't1'.padEnd(40, '0'), merged: false }] });
      const wfNodes = { pageInfo: { hasNextPage: false }, nodes: [{ path: '.github/workflows/ci.yml' }] };
      const prL = rawPr(1, { headRefOid: 'h1'.padEnd(40, '0'), files: wfNodes, comments: { nodes: [louis(1430, '/queue approve-workflows', NOW - 120_000), louis(1431, '/queue approve-workflows', NOW - 60_000)] } });
      const prA = rawPr(1, { headRefOid: 'h1'.padEnd(40, '0'), files: wfNodes, comments: { nodes: [...aliasNodes] } });
      scriptRepo(h16.gh, { prs: [prL], extras: { 1: prA }, writers: ['louistrue'] });
      const pendingEve0: CommandCursor = {
        ...CURSOR,
        pending: [{ commentId: 1431, target: 1, author: 'eve0', authorCanWrite: false, body: '/queue approve-workflows', grokRun: null, createdAt: NOW - 60_000, held: true }],
      };
      const r16 = await read(h16.client, pendingEve0, mem16);
      const pr16 = r16.world.prs.find((p) => p.number === 1);
      expect([aliasNodes.length, pr16?.workflowApproval?.commentId ?? null, pr16?.approvalUnread ?? false]).toEqual([aliasNodes.length, null, true]);
    }
  });
});
