/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Comment windows that GraphQL returns with a null node or that newer comments overran (#13724). */

import { describe, expect, it } from 'vitest';

import { emptyMemory } from '../../src/core/world.js';
import { readWorld } from '../../src/github/read-world.js';
import { advanceCursor, PENDING_MAX } from '../../src/runtime/state.js';
import type { RawComment } from '../../src/github/read-world-query.js';
import { POLICY_TEXT } from '../helpers.js';
import { API, REPO, harness } from '../github/fake-github.js';
import { MAIN_SHA, rawPr, scriptRepo } from './github-fixture.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
/** The last read that handed its commands over: comments before it were read then. */
const READ_AT = NOW - 600_000;
const CURSOR = { since: NOW - 3_600_000, seen: [], readAt: READ_AT };
const CONTROL = { status: 200, body: POLICY_TEXT.replace('control_issue: 0', 'control_issue: 77') };

const iso = (at: number) => new Date(at).toISOString();
const gql = (id: number, body: string, at = NOW - 60_000): RawComment => ({ databaseId: id, body, createdAt: iso(at), author: { login: 'maintainer', __typename: 'User' } });
const rest = (id: number, body: string, at = NOW - 60_000, type = 'User') => ({ id, body, created_at: iso(at), updated_at: iso(at), user: { login: 'maintainer', type } });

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
    const memory = emptyMemory();
    memory.batches.push({ id: 'b-0001', ref: 'queue/main/b-0001', baseSha: MAIN_SHA, status: 'building', entries: [{ pr: 9, headSha: rawPr(9).headRefOid, tree: null, merged: false }], refSha: null, createdAt: NOW, testingSince: null, singleton: false, conflict: null });
    expect((await read(client, CURSOR, memory)).world.commands.map((c) => c.commentId)).toEqual([12]);
    expect(restCalls(9)).toHaveLength(1);
  });

  it('never takes a REST comment from a bot account as a command', async () => {
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [null] } })] }, { 1: [rest(12, '/queue hold', NOW - 60_000, 'Bot')] });
    expect((await read(client)).world.commands).toEqual([]);
  });

  it('stops the tick when REST has more comments since the last read than it reads, rather than skip one', async () => {
    const page = Array.from({ length: 100 }, (_, i) => rest(1000 + i, 'chatter'));
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { comments: { nodes: [null] } })] });
    gh.on('GET', `${API}/issues/1/comments`, { status: 200, body: page, headers: { link: `<https://api.github.com${API}/issues/1/comments?page=2>; rel="next"` } });
    await expect(read(client)).rejects.toThrow('#1 has 1000 or more comments since');
  });

  it('hands a pending command over again without re-reading it or asking for its author\'s permission (#13724)', async () => {
    const release = { commentId: 12, target: 1, author: 'maintainer', authorCanWrite: true, body: '/queue release', grokRun: null, createdAt: NOW - 3_000_000 };
    const { gh, client } = harness();
    scriptRepo(gh, { prs: [rawPr(1, { comments: { nodes: [gql(12, '/queue release', NOW - 3_000_000)] } })] });
    const { world } = await read(client, { ...CURSOR, pending: [{ ...release, prHeadSha: 'from the partial read' }] });
    expect(world.commands).toEqual([{ ...release, prHeadSha: null }]); // its head is taken again: #1 is first seen now, after the comment
    expect(gh.calls('GET', `${API}/collaborators/maintainer/permission`)).toHaveLength(0);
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

  it('drops a pending command whose comment was deleted, and keeps one older than the read', async () => {
    const base = { target: 1, author: 'maintainer', authorCanWrite: true, body: '/queue hold', grokRun: null };
    const deleted = { ...base, commentId: 12, createdAt: NOW - 60_000 };
    const old = { ...base, commentId: 11, createdAt: READ_AT - 60_000 };
    const elsewhere = { ...base, commentId: 10, target: 2, createdAt: NOW - 60_000 }; // #2 was not read: kept
    const { client } = setup({ prs: [rawPr(1, { comments: { nodes: [gql(13, 'chatter')] } })] });
    expect((await read(client, { ...CURSOR, pending: [deleted, old, elsewhere] })).world.commands.map((c) => c.commentId)).toEqual([11, 10]);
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
