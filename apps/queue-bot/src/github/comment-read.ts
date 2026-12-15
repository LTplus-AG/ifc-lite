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
 * A REST read that fails stops the tick, as does one that may have skipped a control-issue comment; a PR it may have
 * skipped comments on is read in part instead.
 */

import { orderCommands } from '../core/commands.js';
import type { Command, Millis } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { BudgetExceededError, GitHubApiError, RateLimitError } from './errors.js';
import type { LabelEventCache } from './label-provenance.js';
import { byCreation, inOrder } from './null-nodes.js';
import { CONTROL_COMMENT_WINDOW, grokMarker, headAtComment, isBotComment, isQueueCommand, PR_COMMENT_WINDOW, type RawComment, type RawPr } from './read-world-query.js';
import type { ReviewProgress } from './review-threads.js';
import type { WorkflowApprovalAnchor } from './workflow-approval.js';

const REST_PAGES = 10;
const HOUR_MS = 3_600_000;
/** A comment made this long before a read may still have been missing from it (clock skew, replication). */
export const READ_SKEW_MS = 5 * 60_000;
/** How far back a REST read reaches, however long ticks failed: older commands past the window are lost (#13724 review). */
export const READ_HORIZON_MS = 3_600_000;

/** Every comment on `target` created at or after this must be read: the last read's `readAt` (or the target's own held floor), at most `READ_HORIZON_MS` back. */
export function commentFloor(cursor: CommandCursor, now: Millis, target?: number | 'control'): Millis {
  return Math.max(cursor.floors?.[String(target)] ?? cursor.readAt ?? cursor.since, now - READ_HORIZON_MS);
}

/** Which `/queue` comments were already handed to a tick. */
export interface CommandCursor {
  /** Comments older than this are never commands (set at first boot: no replay of history). */
  since: Millis;
  /** Comment ids already processed at or after `since`. Bounded by the runtime. */
  seen: number[];
  /** Every comment created before this was read in full by an earlier tick (#13724). Missing: `since`. */
  readAt?: Millis;
  /** A PR whose comments REST did not reach keeps its own older floor until it does (#13768 review). */
  floors?: Record<string, Millis>;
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

/** A target's comments since `floor` by REST; `capped` when more than `REST_PAGES` pages remain. */
async function restComments(client: GitHubClient, api: string, issue: number, floor: Millis, now: Millis): Promise<{ rows: RawComment[]; capped: boolean }> {
  const since = new Date(floor - (floor % HOUR_MS)).toISOString(); // a whole hour: the URL repeats, so a repeat read can be a free 304
  const { pages, truncated } = await client.paginateChecked<RestComment[]>(`${api}/issues/${issue}/comments`, { query: { since } }, REST_PAGES);
  // `since` filters on the last edit: an older comment edited since is no new command (#13724 review). One made after the
  // tick began may postdate the GraphQL head it would bind to; the next tick reads it (#13768 review).
  // A page can repeat a row when a comment lands mid-read and shifts the pages: each id is kept once (#13768 review).
  const rows = new Map(pages.flat().filter((r) => Date.parse(r.created_at) >= floor && Date.parse(r.created_at) < now).map((r) => [r.id, fromRest(r)]));
  return { rows: [...rows.values()], capped: truncated };
}

function fromRest(r: RestComment): RawComment {
  return { databaseId: r.id, body: r.body ?? '', createdAt: r.created_at, updatedAt: r.updated_at, author: r.user ? { login: r.user.login, __typename: r.user.type === 'Bot' ? 'Bot' : 'User' } : null };
}

export interface CommentRead {
  /** Every target's readable comments, merged by id, oldest first. */
  comments: Map<number | 'control', RawComment[]>;
  /** True when every comment on the target created at or after `at` is in `comments`. */
  covered(target: number | 'control', at: Millis): boolean;
  /** PRs with more comments since `floor` than REST reads: read in part, so their commands wait (#13724 review). */
  capped: Set<number>;
  /**
   * The window cut at `now`, as every comment read is. When the REST read accounts for each null, it is the target's
   * merged comments instead, nulls filled; else the nulls stay and may hide a newer approval (#13768 review).
   */
  fill(target: number | 'control', nodes: ReadonlyArray<RawComment | null>): ReadonlyArray<RawComment | null>;
}

/**
 * Every target's readable comments: its windows' when they all cover, else those and a REST read since `floor`.
 * Null nodes are dropped: once covered, a null is older than the last read, or REST read it. A control issue with
 * more comments than REST reads stops the tick; a PR is read in part.
 */
export async function readComments(client: GitHubClient, api: string, windows: readonly CommentWindow[], floorOf: (target: number | 'control') => Millis, controlIssue: number, now: Millis): Promise<CommentRead> {
  const byTarget = new Map<number | 'control', CommentWindow[]>();
  for (const w of windows) byTarget.set(w.target, [...(byTarget.get(w.target) ?? []), w]);
  const comments = new Map<number | 'control', RawComment[]>();
  const viaRest = new Map<number | 'control', RawComment[]>(); // the rows a full REST read listed
  const capped = new Set<number>();
  // One made after the tick began may postdate the head it would bind to, by GraphQL as by REST: the next tick reads it.
  const beforeTick = (c: RawComment | null) => c === null || Date.parse(c.createdAt) < now;
  for (const [target, ws] of byTarget) {
    const read = ws.flatMap((w) => w.nodes.filter(beforeTick)).filter((c): c is RawComment => c !== null);
    const floor = floorOf(target);
    if (!ws.every((w) => covers(w, floor))) {
      const issue = target === 'control' ? controlIssue : target;
      const rest = await restComments(client, api, issue, floor, now);
      if (rest.capped && target === 'control') throw new Error(`#${issue} has more than ${REST_PAGES} pages of comments since the last read; the tick stops rather than skip one (#13724)`);
      if (rest.capped) capped.add(issue);
      else viaRest.set(target, rest.rows);
      read.push(...rest.rows);
    }
    // Merged by id; a comment without one is kept as it came, never folded into another (#13768 review).
    const byId = new Map(read.filter((c) => c.databaseId !== null).map((c) => [c.databaseId, c]));
    comments.set(target, [...byId.values(), ...read.filter((c) => c.databaseId === null)].sort(byCreation));
  }
  const covered = (target: number | 'control', at: Millis) => (viaRest.has(target) && at >= floorOf(target)) || (byTarget.get(target) ?? []).some((w) => covers(w, at));
  const fill = (target: number | 'control', nodes: ReadonlyArray<RawComment | null>) => {
    const cut = nodes.filter(beforeTick);
    const merged = comments.get(target) ?? [];
    const first = cut.find((c): c is RawComment => c !== null);
    const listed = viaRest.get(target);
    // Approvals read only the window: one that newer comments pushed out of it, even in the same second, no longer binds (README).
    return first && listed && nullsListed(cut, listed, floorOf(target)) ? merged.filter((c) => byCreation(c, first) >= 0) : cut;
  };
  return { comments, covered, capped, fill };
}

/**
 * True when the REST rows account for every null: each run of nulls lies after a readable comment made since `floor`,
 * and REST listed at least as many comments the window lacks strictly between its neighbours, each for one null. Only
 * REST rows count, not another window's copy. A null REST left out (hidden, or made after `now`) is not accounted for,
 * so it is not taken for the comment before it (#13768 review).
 */
function nullsListed(nodes: ReadonlyArray<RawComment | null>, rest: readonly RawComment[], floor: Millis): boolean {
  const inWindow = new Set(nodes.map((c) => c?.databaseId));
  if (!inOrder(nodes)) return false; // a null's neighbours date it only in creation order
  const extra = rest.filter((c) => !inWindow.has(c.databaseId)).sort(byCreation);
  let k = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i] !== null) continue;
    let j = i;
    while (j < nodes.length && nodes[j] === null) j++;
    const prev = nodes[i - 1], next = nodes[j];
    if (!prev || Date.parse(prev.createdAt) < floor) return false; // nothing dates a leading null
    while (k < extra.length && byCreation(extra[k], prev) <= 0) k++;
    for (let need = j - i; need > 0; need--, k++) if (!(k < extra.length && (!next || byCreation(extra[k], next) < 0))) return false;
    i = j;
  }
  return true;
}

/**
 * A pending command about to apply, as its comment reads now: edited, deleted or no longer a command, it changes or
 * goes (#13724 review). Its author's write permission and the head it was made on are read again.
 */
async function refreshPending(client: GitHubClient, api: string, c: Command, read: CommentRead, ask: WriteAccess): Promise<Command | null | 'unread'> {
  let now: RawComment | null | 'unread' | undefined = read.comments.get(c.target)?.find((x) => x.databaseId === c.commentId);
  if (!now && !read.covered(c.target, c.createdAt)) now = await commentById(client, api, c.commentId);
  if (now === 'unread') return now;
  if (!now || isBotComment(now) || !isQueueCommand(now.body)) return null;
  return { ...c, body: now.body, grokRun: grokMarker(now.body), updatedAt: editedAt(now), authorCanWrite: (await ask(c.author)) === true };
}

/** The comment now; null when GitHub says it is gone; `unread` on any other error, so it waits (#13768 review). */
async function commentById(client: GitHubClient, api: string, id: number): Promise<RawComment | null | 'unread'> {
  try {
    return fromRest((await client.get<RestComment>(`${api}/issues/comments/${id}`)).data);
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
    if (error instanceof GitHubApiError && (error.status === 404 || error.status === 410)) return null;
    /* swallow-ok: the command stays pending, unapplied, and is fetched again next tick */
    return 'unread';
  }
}

/** When the comment was last written; unknown when GitHub gives no time (a `decide` is then judged at read time). */
function editedAt(c: RawComment): Millis | undefined {
  const at = Date.parse(c.updatedAt ?? '');
  return Number.isFinite(at) ? Math.max(at, Date.parse(c.createdAt)) : undefined;
}

/**
 * The commands among the comments read not handed over yet, with the pending ones, oldest first. A pending command
 * whose PR reads in full now applies, so it is read again first; one still waiting is kept as stored. `held` gets the
 * pending ones whose comment could not be read: they are not applied and stay pending.
 */
export async function collectCommands(
  client: GitHubClient,
  api: string,
  read: CommentRead,
  cursor: CommandCursor,
  prs: ReadonlyMap<number, RawPr>,
  seenAt: (pr: RawPr) => Millis,
  waits: (target: number) => boolean,
  held: Command[],
  ask: WriteAccess,
): Promise<Command[]> {
  const stored = cursor.pending ?? [];
  const seen = new Set([...cursor.seen, ...stored.map((c) => c.commentId)]);
  const out: Command[] = [];
  for (const c of stored) {
    const n = typeof c.target === 'number' ? c.target : null;
    const pr = n === null ? undefined : prs.get(n);
    const next = n !== null && waits(n) ? c : await refreshPending(client, api, c, read, ask);
    if (next === 'unread') held.push(c);
    else if (next) out.push(pr ? { ...next, prHeadSha: headAtComment(pr, next.createdAt, seenAt(pr)) } : next);
  }
  for (const [target, list] of read.comments) for (const comment of list) {
    if (comment.databaseId === null || seen.has(comment.databaseId) || isBotComment(comment)) continue;
    const createdAt = Date.parse(comment.createdAt);
    if (!Number.isFinite(createdAt) || createdAt < cursor.since || !isQueueCommand(comment.body)) continue;
    seen.add(comment.databaseId);
    const author = comment.author?.login ?? '';
    const pr = typeof target === 'number' ? prs.get(target) : undefined;
    out.push({
      commentId: comment.databaseId,
      target,
      author,
      authorCanWrite: author ? (await ask(author)) === true : false,
      body: comment.body,
      grokRun: grokMarker(comment.body),
      createdAt,
      updatedAt: editedAt(comment),
      prHeadSha: pr ? headAtComment(pr, createdAt, seenAt(pr)) : null,
    });
  }
  return orderCommands(out);
}

const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

/** Write access, asked once per login per tick, for commands and the approval a PR reads. */
export type WriteAccess = (login: string) => Promise<boolean | 'unread'>;

/** Whether a login holds write on the repo; `unread` when GitHub did not say (a command takes that as no). */
export function writeAccess(client: GitHubClient, api: string): WriteAccess {
  const permission = new Map<string, Promise<boolean | 'unread'>>();
  return (login) => {
    let p = permission.get(login);
    if (!p) permission.set(login, (p = canWrite(client, api, login)));
    return p;
  };
}

async function canWrite(client: GitHubClient, api: string, login: string): Promise<boolean | 'unread'> {
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return false; // bots (`name[bot]`) never hold repo write through a comment
  try {
    const res = await client.get<{ permission: string }>(`${api}/collaborators/${login}/permission`);
    return WRITE_PERMISSIONS.has(res.data.permission);
  } catch (error) {
    /* swallow-ok: a command is refused with a reply; an approval keeps its anchor and approves nothing (#13768 review) */
    return error instanceof GitHubApiError && error.status === 404 ? false : 'unread';
  }
}
