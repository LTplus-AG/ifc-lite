/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reads `/queue` commands from the comment windows the world query returns (#13724).
 *
 * The query reads the last `PR_COMMENT_WINDOW` comments per PR and the last `CONTROL_COMMENT_WINDOW` on the control
 * issue. A window is trusted when it reaches back past `readAt`, the last read whose commands were handed over, with
 * no null node (#13700) in that span. Otherwise the target's comments since then are read by REST, so neither a null
 * node nor a window that newer comments overran stops the tick or loses a command. REST leaves out comments GitHub
 * hides (a suspended author), which nobody can see either, so a null that only GraphQL returns cannot hold the queue.
 * A REST read that fails, or that may have skipped a comment, stops the tick.
 */

import type { Command, Millis } from '../core/world.js';
import type { GitHubClient } from './client.js';
import type { LabelEventCache } from './label-provenance.js';
import { CONTROL_COMMENT_WINDOW, grokMarker, headAtComment, isBotComment, isQueueCommand, PR_COMMENT_WINDOW, type RawComment, type RawPr } from './read-world-query.js';
import type { ReviewProgress } from './review-threads.js';
import type { WorkflowApprovalAnchor } from './workflow-approval.js';

const REST_PAGES = 10;
const HOUR_MS = 3_600_000;
/** A comment made this long before a read may still have been missing from it (clock skew, replication). */
export const READ_SKEW_MS = 5 * 60_000;
/** How far back a REST read reaches, however long ticks failed: older commands past the window are lost (#13724 review). */
export const READ_HORIZON_MS = 3_600_000;

/** Every comment created at or after this must be read: the last read's `readAt`, at most `READ_HORIZON_MS` back. */
export function commentFloor(cursor: CommandCursor, now: Millis): Millis {
  return Math.max(cursor.readAt ?? cursor.since, now - READ_HORIZON_MS);
}

/** Which `/queue` comments were already handed to a tick. */
export interface CommandCursor {
  /** Comments older than this are never commands (set at first boot: no replay of history). */
  since: Millis;
  /** Comment ids already processed at or after `since`. Bounded by the runtime. */
  seen: number[];
  /** Every comment created before this was read in full by an earlier tick (#13724). Missing: `since`. */
  readAt?: Millis;
  /** Commands read but not applied yet (their PR was read in part), kept so they need no re-read (#13724). */
  pending?: Command[];
  /**
   * When the reader first saw each read PR at its current head. An approval
   * comment binds to a head only when written after this (`headAtComment`).
   * Rebuilt each read from the PRs read; optional for older stored cursors.
   */
  heads?: Record<string, { sha: string; at: Millis; workflowApproval?: WorkflowApprovalAnchor; labelEvents?: LabelEventCache; review?: ReviewProgress }>;
}

/** One target's comment window as GraphQL returned it, oldest first. A PR read twice has a window per copy. */
export interface CommentWindow {
  target: number | 'control';
  nodes: ReadonlyArray<RawComment | null>;
}

/** True when the window holds every comment created at or after `floor`, each readable. */
function covers(w: CommentWindow, floor: Millis): boolean {
  for (let i = w.nodes.length - 1; i >= 0; i--) {
    const c = w.nodes[i];
    if (c === null) return false;
    if (Date.parse(c.createdAt) < floor) return true;
  }
  return w.nodes.length < (w.target === 'control' ? CONTROL_COMMENT_WINDOW : PR_COMMENT_WINDOW);
}

interface RestComment {
  id: number;
  body?: string | null;
  created_at: string;
  updated_at: string;
  user: { login: string; type: string } | null;
}

async function restComments(client: GitHubClient, api: string, issue: number, floor: Millis): Promise<RawComment[]> {
  const since = new Date(floor - (floor % HOUR_MS)).toISOString(); // a whole hour: the URL repeats, so a repeat read can be a free 304
  const rows = await client.paginate<RestComment>(`${api}/issues/${issue}/comments`, { query: { since } }, REST_PAGES);
  if (rows.length >= REST_PAGES * 100) throw new Error(`#${issue} has ${REST_PAGES * 100} or more comments since ${since}; the tick stops rather than skip one (#13724)`);
  // `since` filters on the last edit: an older comment edited since is no new command (#13724 review).
  return rows.filter((r) => Date.parse(r.created_at) >= floor).map((r) => ({
    databaseId: r.id,
    body: r.body ?? '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    author: r.user ? { login: r.user.login, __typename: r.user.type === 'Bot' ? 'Bot' : 'User' } : null,
  }));
}

/**
 * Every target's readable comments: its windows' when they all cover, else those and a REST read since `readAt`,
 * merged by id, oldest first. Null nodes are dropped: once covered, a null is older than the last read, or REST read it.
 */
export async function readComments(client: GitHubClient, api: string, windows: readonly CommentWindow[], floor: Millis, controlIssue: number): Promise<Map<number | 'control', RawComment[]>> {
  const byTarget = new Map<number | 'control', CommentWindow[]>();
  for (const w of windows) byTarget.set(w.target, [...(byTarget.get(w.target) ?? []), w]);
  const out = new Map<number | 'control', RawComment[]>();
  for (const [target, ws] of byTarget) {
    const read = ws.flatMap((w) => w.nodes).filter((c): c is RawComment => c !== null);
    if (!ws.every((w) => covers(w, floor))) read.push(...(await restComments(client, api, target === 'control' ? controlIssue : target, floor)));
    const byId = new Map(read.map((c) => [c.databaseId, c]));
    out.set(target, [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)));
  }
  return out;
}

/** The commands among `comments` not handed over yet, with the pending ones, oldest first. */
export async function collectCommands(
  client: GitHubClient,
  api: string,
  comments: ReadonlyMap<number | 'control', readonly RawComment[]>,
  cursor: CommandCursor,
  floor: Millis,
  prs: ReadonlyMap<number, RawPr>,
  seenAt: (pr: RawPr) => Millis,
): Promise<Command[]> {
  const listed = new Set([...comments.values()].flat().map((c) => c.databaseId));
  // A target read now lists every comment since `floor`: a pending command missing from it was deleted (#13724 review).
  const pending = (cursor.pending ?? []).filter((c) => listed.has(c.commentId) || !comments.has(c.target) || c.createdAt < floor);
  const seen = new Set([...cursor.seen, ...pending.map((c) => c.commentId)]);
  const permission = new Map<string, boolean>();
  // A pending command was read on a PR read in part: its head is taken again from this read (#13724 review).
  const out: Command[] = pending.map((c) => {
    const pr = typeof c.target === 'number' ? prs.get(c.target) : undefined;
    return pr ? { ...c, prHeadSha: headAtComment(pr, c.createdAt, seenAt(pr)) } : c;
  });
  for (const [target, list] of comments) for (const comment of list) {
    if (comment.databaseId === null || seen.has(comment.databaseId) || isBotComment(comment)) continue;
    const createdAt = Date.parse(comment.createdAt);
    if (!Number.isFinite(createdAt) || createdAt < cursor.since || !isQueueCommand(comment.body)) continue;
    seen.add(comment.databaseId);
    const author = comment.author?.login ?? '';
    if (author && !permission.has(author)) permission.set(author, await canWrite(client, api, author));
    const updatedAt = Date.parse(comment.updatedAt ?? '');
    const pr = typeof target === 'number' ? prs.get(target) : undefined;
    out.push({
      commentId: comment.databaseId,
      target,
      author,
      authorCanWrite: permission.get(author) ?? false,
      body: comment.body,
      grokRun: grokMarker(comment.body),
      createdAt,
      updatedAt: Number.isFinite(updatedAt) ? Math.max(updatedAt, createdAt) : createdAt,
      prHeadSha: pr ? headAtComment(pr, createdAt, seenAt(pr)) : null,
    });
  }
  return out.sort((a, b) => a.createdAt - b.createdAt || a.commentId - b.commentId);
}

const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

async function canWrite(client: GitHubClient, api: string, login: string): Promise<boolean> {
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return false; // bots (`name[bot]`) never hold repo write through a comment
  try {
    const res = await client.get<{ permission: string }>(`${api}/collaborators/${login}/permission`);
    return WRITE_PERMISSIONS.has(res.data.permission);
  } catch {
    /* swallow-ok: an unreadable permission is no permission; the command is refused with a reply */
    return false;
  }
}
