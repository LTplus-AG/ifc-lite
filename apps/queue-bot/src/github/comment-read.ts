/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reads `/queue` commands from the comment windows returned by the world query (#13724).
 * Trusts a GraphQL window when it reaches past `readAt` without nulls; otherwise falls back to REST since `floor`.
 * A failed or capped control-issue REST read stops the tick; a capped PR is marked read-in-part so its commands wait.
 */

import { commandVerb, orderCommands } from '../core/commands.js';
import type { Command, DoMemory, Millis, PrState } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { boundFloors, FLOORS_MAX, hasIdInRanges, isSuperseded, isSupersededBySafeguard, READ_HORIZON_MS, type HeldSafeguards, type IdRange, type PendingReplyGroup } from './comment-cursor.js';
import { absentAcrossCompleteWindows, isUneditedApproval, mergeComment, reconcileCommentWindows, type CommentConflict } from './comment-windows.js';
import { makeIncompleteHoldReleaseCheck, type HoldLabelInfo, type ReleaseHoldVerdict } from './hold-continuity.js';
import { BudgetExceededError, GitHubApiError, isTokenAcquisitionError, RateLimitError } from './errors.js';
import type { LabelEventCache } from './label-provenance.js';
import { byCreation } from './null-nodes.js';
import { CONTROL_COMMENT_WINDOW, grokMarker, headAtComment, isBotComment, isQueueCommand, PR_COMMENT_WINDOW, type RawComment, type RawPr } from './read-world-query.js';
import type { ReviewProgress } from './review-threads.js';
import type { WorkflowApprovalAnchor } from './workflow-approval.js';

const REST_PAGES = 10;
const HOUR_MS = 3_600_000;
/** A comment made this long before a read may still have been missing from it (clock skew, replication). */
export const READ_SKEW_MS = 5 * 60_000;
export { boundFloors, FLOORS_MAX, READ_HORIZON_MS };

/** Every comment on `target` created at or after this must be read: the last read's `readAt` (or the target's own held floor), at most `READ_HORIZON_MS` back. */
export function commentFloor(cursor: CommandCursor, now: Millis, target?: number | 'control'): Millis {
  return Math.max(cursor.floors?.[String(target)] ?? cursor.readAt ?? cursor.since, now - READ_HORIZON_MS);
}

/** A command stored in `CommandCursor.pending`; `held` distinguishes unreadable-fetch/permission holds from PR-wait deferrals (#13786). */
export type PendingCommand = Command & { held?: true; heldAt?: HeldSafeguards };
/** Expired or unproven-hold-refused command returned by `collectCommands` for one-time reply queueing (#13786). */
export type ExpiredCommand = Command & { replyKind?: 'unproven-hold' };

/** Which `/queue` comments were already handed to a tick. */
export interface CommandCursor {
  /** Comments older than this are never commands (set at first boot: no replay of history). */
  since: Millis;
  /** True only on an unpersisted first-boot cursor so `readWorld` can anchor `since` to GitHub's HTTP Date (#13786). */
  boot?: true;
  /** Comment ids already processed at or after `since`. Bounded by the runtime. */
  seen: number[];
  /** Every comment created before this was read in full by an earlier tick (#13724). Missing: `since`. */
  readAt?: Millis;
  /** A PR whose comments REST did not reach keeps its own older floor until it does (#13768 review). */
  floors?: Record<string, Millis>;
  /** Commands read but not applied yet (their PR was read in part, or held unread), kept so they need no re-read (#13724, #13786). */
  pending?: PendingCommand[];
  /** Exact merged id ranges of applied commands that rolled off `seen`, so they never replay (#13786). */
  seenRanges?: IdRange[];
  /** Highest rolled-off seen id if `seenRanges` overflows `EVICTED_RANGES_MAX` (commands only, never approvals, #13786). */
  seenFloor?: number;
  /** Exact merged id ranges of expired/evicted commands, so large overflows never replay and unseen gaps are never suppressed (#13786). */
  evictedIds?: IdRange[];
  /** Highest discarded id dropped if `evictedIds` overflows `EVICTED_RANGES_MAX` (fail-closed dedup for commands & approvals, #13786). */
  discardedFloor?: number;
  /** Newest applied command per `<target>:<conflictGroup>`, preventing an older held command from reversing a newer applied one (#13786). */
  appliedOrder?: Record<string, { at: Millis; id: number }>;
  /** Unsent expiry/eviction retry replies preserved when a tick exhausts budget or hits a transient error (#13786). */
  pendingReplies?: PendingReplyGroup[];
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

/** A target's comments since `floor` by REST, plus fresher edit copies for ids already in the GraphQL window (#13786). */
async function restComments(
  client: GitHubClient,
  api: string,
  issue: number,
  floor: Millis,
  now: Millis,
  windowIds: ReadonlySet<number>,
  conflicts: Map<number, CommentConflict>,
): Promise<{ rows: RawComment[]; edits: RawComment[]; capped: boolean }> {
  const since = new Date(floor - (floor % HOUR_MS)).toISOString(); // a whole hour: the URL repeats, so a repeat read can be a free 304
  const { pages, truncated } = await client.paginateChecked<RestComment[]>(`${api}/issues/${issue}/comments`, { query: { since } }, REST_PAGES);
  const rows = new Map<number, RawComment>();
  const edits = new Map<number, RawComment>();
  for (const r of pages.flat()) {
    const c = fromRest(r);
    const created = Date.parse(r.created_at);
    if (created >= floor && created < now) mergeComment(rows, c, conflicts);
    else if (windowIds.has(r.id)) mergeComment(edits, c, conflicts);
  }
  return { rows: [...rows.values()], edits: [...edits.values()], capped: truncated };
}

function fromRest(r: RestComment): RawComment {
  return { databaseId: r.id, body: r.body ?? '', createdAt: r.created_at, updatedAt: r.updated_at, restOnly: true, author: r.user ? { login: r.user.login, __typename: r.user.type === 'Bot' ? 'Bot' : 'User' } : null };
}

export interface CommentRead {
  /** Every target's readable comments, merged by id, oldest first. */
  comments: Map<number | 'control', RawComment[]>;
  /** True when every comment on the target created at or after `at` is in `comments`. */
  covered(target: number | 'control', at: Millis): boolean;
  /** PRs with more comments since `floor` than REST reads: read in part, so their commands wait (#13724 review). */
  capped: Set<number>;
  /** The window cut at `now`, with nulls filled when REST accounts for them or refreshed with newer REST edits (#13768, #13786). */
  fill(target: number | 'control', nodes: ReadonlyArray<RawComment | null>): ReadonlyArray<RawComment | null>;
  /** Numbered comment ids whose duplicate copies had equal editRank with conflicting body/author or window absence (#13786). */
  conflictedIds: ReadonlySet<number>;
  /** Subset of `conflictedIds` where at least one conflicting copy could constitute a qualifying approval, mapped to observed non-bot logins (`''` if unreadable, #13786). */
  approvalConflictAuthors: ReadonlyMap<number, ReadonlySet<string>>;
  /** Subset of `conflictedIds` where at least one conflicting copy could constitute a qualifying approval (#13786). */
  approvalConflictedIds: ReadonlySet<number>;
}

/** Every target's readable comments: window comments plus REST since `floor` when uncovered. Control overflow stops the tick; PR overflow marks it capped. */
export async function readComments(client: GitHubClient, api: string, windows: readonly CommentWindow[], floorOf: (target: number | 'control') => Millis, controlIssue: number, now: Millis, maintainers?: ReadonlySet<string>): Promise<CommentRead> {
  const byTarget = new Map<number | 'control', CommentWindow[]>();
  for (const w of windows) byTarget.set(w.target, [...(byTarget.get(w.target) ?? []), w]);
  const comments = new Map<number | 'control', RawComment[]>();
  const viaRest = new Map<number | 'control', RawComment[]>(); // the rows a full REST read listed
  const capped = new Set<number>();
  const conflicts = new Map<number, CommentConflict>();
  // One made after the tick began may postdate the head it would bind to, by GraphQL as by REST: the next tick reads it.
  const beforeTick = (c: RawComment | null) => c === null || Date.parse(c.createdAt) < now;
  for (const [target, ws] of byTarget) {
    const read = ws.flatMap((w) => w.nodes.filter(beforeTick)).filter((c): c is RawComment => c !== null);
    const floor = floorOf(target);
    if (!ws.every((w) => covers(w, floor))) {
      const issue = target === 'control' ? controlIssue : target;
      const windowIds = new Set(read.flatMap((c) => (c.databaseId !== null ? [c.databaseId] : [])));
      const rest = await restComments(client, api, issue, floor, now, windowIds, conflicts);
      if (rest.capped && target === 'control') throw new Error(`#${issue} has more than ${REST_PAGES} pages of comments since the last read; the tick stops rather than skip one (#13724)`);
      if (rest.capped) capped.add(issue);
      else viaRest.set(target, rest.rows);
      read.push(...rest.rows, ...rest.edits);
    }
    // Merged by id, keeping the copy with the newer edit timestamp and marking equal-rank conflicts (#13786).
    const byId = new Map<number, RawComment>();
    for (const c of read) mergeComment(byId, c, conflicts);
    const mergedList = [...byId.values(), ...read.filter((c) => c.databaseId === null)].sort(byCreation);
    comments.set(target, mergedList);
    const limit = target === 'control' ? CONTROL_COMMENT_WINDOW : PR_COMMENT_WINDOW;
    for (const id of absentAcrossCompleteWindows(ws.map((w) => w.nodes), mergedList, limit)) {
      const prev = conflicts.get(id);
      const copy = byId.get(id);
      conflicts.set(id, { rank: Number.POSITIVE_INFINITY, identity: prev?.identity === true, approval: prev?.approval === true || (copy !== undefined && isUneditedApproval(copy)), authors: new Set([...(prev?.authors ?? []), ...(copy && !isBotComment(copy) ? [copy.author?.login ?? ''] : [])]) });
    }
  }
  const covered = (target: number | 'control', at: Millis) => (viaRest.has(target) && at >= floorOf(target)) || (byTarget.get(target) ?? []).some((w) => covers(w, at));
  const fill = (target: number | 'control', nodes: ReadonlyArray<RawComment | null>) =>
    reconcileCommentWindows(nodes.filter(beforeTick), (byTarget.get(target) ?? []).map((w) => w.nodes.filter(beforeTick)), comments.get(target) ?? [], viaRest.get(target), floorOf(target), target === 'control' ? CONTROL_COMMENT_WINDOW : PR_COMMENT_WINDOW, maintainers);
  const approvalConflictAuthors = new Map<number, ReadonlySet<string>>([...conflicts.entries()].flatMap(([id, v]) => (v.approval ? [[id, v.authors] as const] : [])));
  return { comments, covered, capped, fill, conflictedIds: new Set(conflicts.keys()), approvalConflictAuthors, approvalConflictedIds: new Set(approvalConflictAuthors.keys()) };
}

type RefreshedPending = { kind: 'ok'; command: Command } | { kind: 'gone' } | { kind: 'unread'; command: PendingCommand };

/** Pending command about to apply, re-read as it stands now; preserves refreshed content when only permission/identity is unread (#13724, #13786). */
async function refreshPending(client: GitHubClient, api: string, c: PendingCommand, read: CommentRead, ask: WriteAccess, unverified?: Map<number, Set<string>>): Promise<RefreshedPending> {
  if (read.conflictedIds.has(c.commentId)) {
    if (unverified && read.approvalConflictedIds.has(c.commentId)) unverified.set(c.commentId, new Set([...(unverified.get(c.commentId) ?? []), c.author]));
    return { kind: 'unread', command: c };
  }
  const list = read.comments.get(c.target);
  let now: RawComment | null | 'unread' | undefined = list?.find((x) => x.databaseId === c.commentId);
  // A window with a missing-id comment cannot prove `c.commentId` was deleted, so fall back to `commentById` (#13786).
  if (!now && ((list?.some((x) => x.databaseId === null) ?? false) || !read.covered(c.target, c.createdAt))) now = await commentById(client, api, c.commentId);
  if (now === 'unread') return { kind: 'unread', command: c };
  if (!now || isBotComment(now) || !isQueueCommand(now.body)) return { kind: 'gone' };
  const refreshed: PendingCommand = { ...c, body: now.body, grokRun: grokMarker(now.body), updatedAt: editedAt(now) };
  const verb = commandVerb(now.body);
  const author = now.author?.login ?? '';
  // Require a readable, matching refreshed author for privileged commands; hold on ambiguous identity and enforce expiry (#13786).
  if (verb !== 'status' && (!author || (c.author !== '' && author.toLowerCase() !== c.author.toLowerCase()))) {
    if (c.author === '' && !author) {
      const { held: _held, heldAt: _heldAt, ...plain } = refreshed;
      return { kind: 'ok', command: { ...plain, author: '', authorCanWrite: false } };
    }
    if (isUneditedApproval(now) && unverified) unverified.set(c.commentId, new Set([...(unverified.get(c.commentId) ?? []), c.author, author]));
    return { kind: 'unread', command: refreshed };
  }
  const writes = author ? await ask(author) : false;
  if (writes === 'unread' && verb !== 'status') return { kind: 'unread', command: refreshed };
  const { held: _held, heldAt: _heldAt, ...plain } = refreshed;
  return { kind: 'ok', command: { ...plain, author, authorCanWrite: writes === true } };
}

/** The comment now; null when GitHub says it is gone; `unread` on any other error, so it waits (#13768 review). */
async function commentById(client: GitHubClient, api: string, id: number): Promise<RawComment | null | 'unread'> {
  try {
    return fromRest((await client.get<RestComment>(`${api}/issues/comments/${id}`)).data);
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
    if (error instanceof GitHubApiError && (error.status === 404 || error.status === 410) && !isTokenAcquisitionError(error)) return null;
    /* swallow-ok: the command stays pending, unapplied, and is fetched again next tick */
    return 'unread';
  }
}

/** When the comment was last written; bumps past `createdAt` when `lastEditedAt` proves a same-second edit (#13786). */
function editedAt(c: RawComment): Millis | undefined {
  const created = Date.parse(c.createdAt);
  const at = Date.parse(c.updatedAt ?? '');
  if (c.lastEditedAt !== undefined && c.lastEditedAt !== null) {
    if (!Number.isFinite(created)) return undefined;
    const edited = Date.parse(c.lastEditedAt);
    return Math.max(created + 1, Number.isFinite(at) ? at : created + 1, Number.isFinite(edited) ? edited : created + 1);
  }
  return Number.isFinite(at) ? Math.max(at, created) : undefined;
}

/** Unprocessed and pending commands, oldest first; unreadable commands go to `held` and age out to `expired` past `READ_HORIZON_MS` (#13786). */
export async function collectCommands(
  client: GitHubClient,
  api: string,
  read: CommentRead,
  cursor: CommandCursor,
  prs: ReadonlyMap<number, RawPr>,
  seenAt: (pr: RawPr) => Millis,
  waits: (target: number) => boolean,
  held: PendingCommand[],
  ask: WriteAccess,
  now: Millis,
  expired: ExpiredCommand[],
  memory: DoMemory,
  prStates: ReadonlyMap<number, PrState>,
  holdLabelName: string,
  skewMs = 0,
  controlIssue = 0,
  retired: number[] = [],
  unverified?: Map<number, Set<string>>,
  holdInfo?: ReadonlyMap<number, HoldLabelInfo>,
): Promise<Command[]> {
  const stored = cursor.pending ?? [];
  const seen = new Set([...cursor.seen, ...stored.map((c) => c.commentId)]);
  const out: Command[] = [];
  const strip = (c: PendingCommand): Command => {
    const { held: _held, heldAt: _heldAt, ...plain } = c;
    return plain;
  };
  const keepHeld = (c: PendingCommand): PendingCommand => {
    const plain = strip(c);
    return c.heldAt !== undefined ? { ...plain, heldAt: c.heldAt } : plain;
  };
  const holdOrExpire = (c: PendingCommand): void => {
    if (c.createdAt < now - READ_HORIZON_MS) expired.push(strip(c));
    else held.push(keepHeld(c));
  };
  const expire = (c: PendingCommand, replyKind?: 'unproven-hold'): void => {
    expired.push(replyKind ? { ...strip(c), replyKind } : strip(c));
  };
  const hasHoldNow = (target: number | 'control'): boolean =>
    typeof target === 'number' && (prStates.get(target)?.labels.includes(holdLabelName) ?? false);
  const holdOf = (target: number | 'control'): HoldLabelInfo | undefined => (typeof target === 'number' ? holdInfo?.get(target) : undefined);
  const checkIncompleteHold = makeIncompleteHoldReleaseCheck(client, api, holdLabelName);
  const withRestHold = (c: PendingCommand): PendingCommand => {
    const budget = typeof c.target === 'number' ? memory.grok?.budgetHolds[String(c.target)]?.since : undefined;
    return { ...c, heldAt: { ...c.heldAt, awaitingRestHold: true, ...(budget !== undefined ? { budget } : {}) } };
  };
  const checkSafeguard = async (c: PendingCommand, body: string, authorCanWrite: boolean): Promise<ReleaseHoldVerdict> => {
    if (isSuperseded(cursor.appliedOrder, c.target, body, c.createdAt, c.commentId)) return 'expire';
    const hasHold = hasHoldNow(c.target);
    const info = holdOf(c.target);
    if (commandVerb(body) === 'release' && typeof c.target === 'number' && hasHold && (c.heldAt === undefined || c.heldAt.awaitingRestHold) && (info === undefined || info.unprovenHoldTime === true || info.token === undefined)) {
      if (isSupersededBySafeguard(memory, c.target, body, c.createdAt, c.heldAt, skewMs, false)) return 'expire';
      return checkIncompleteHold(c.target, c.createdAt, info, authorCanWrite);
    }
    return isSupersededBySafeguard(memory, c.target, body, c.createdAt, c.heldAt, skewMs, hasHold, info) ? 'expire' : 'allow';
  };
  const hasBudgetHold = (target: number | 'control'): boolean => typeof target === 'number' && Boolean(memory.grok?.budgetHolds[String(target)]);
  const applyRefreshed = async (c: PendingCommand, pr: RawPr | undefined, next: RefreshedPending): Promise<void> => {
    if (next.kind === 'gone') { retired.push(c.commentId); return; }
    if (next.kind === 'unread' && read.conflictedIds.has(c.commentId)) { holdOrExpire(next.command); return; }
    const v = await checkSafeguard(c, next.command.body, next.kind === 'ok' && next.command.authorCanWrite);
    if (v === 'expire') expire(next.command);
    else if (v === 'unproven-hold' && !hasBudgetHold(c.target)) expire(next.command, v);
    else if (next.kind === 'unread') holdOrExpire(next.command);
    else if (v === 'hold-rest') holdOrExpire(withRestHold({ ...next.command, heldAt: c.heldAt }));
    else out.push({ ...(pr ? { ...next.command, prHeadSha: headAtComment(pr, next.command.createdAt, seenAt(pr)) } : next.command), ...(v === 'unproven-hold' ? { holdLabelUnproven: true as const } : {}) });
  };
  for (const c of stored) {
    if (c.target === 'control' && (controlIssue <= 0 || (c.heldAt?.controlIssue !== undefined && c.heldAt.controlIssue !== controlIssue))) {
      expire(controlIssue > 0 && c.heldAt?.controlIssue ? { ...c, target: c.heldAt.controlIssue } : c);
      continue;
    }
    const n = typeof c.target === 'number' ? c.target : null;
    const pr = n === null ? undefined : prs.get(n);
    const verb = commandVerb(c.body);
    // Persisted `held` commands stay classified as held across partial reads; legacy cursors guard `!authorCanWrite`.
    const isHeld = c.held === true || (!c.authorCanWrite && verb !== 'status');
    if (isHeld) {
      if (c.createdAt < now - READ_HORIZON_MS) { expire(c); continue; }
      if (n !== null && waits(n) && verb !== 'decide') { held.push(keepHeld(c)); continue; }
      await applyRefreshed(c, pr, await refreshPending(client, api, c, read, ask, unverified));
      continue;
    }
    if (n !== null && waits(n)) {
      out.push(pr ? { ...keepHeld(c), prHeadSha: headAtComment(pr, c.createdAt, seenAt(pr)) } : keepHeld(c));
      continue;
    }
    await applyRefreshed(c, pr, await refreshPending(client, api, c, read, ask, unverified));
  }
  for (const [target, list] of read.comments) {
    for (const comment of list) {
      if (
        comment.databaseId === null ||
        hasIdInRanges(cursor.evictedIds, comment.databaseId) ||
        (cursor.discardedFloor !== undefined && comment.databaseId <= cursor.discardedFloor) ||
        hasIdInRanges(cursor.seenRanges, comment.databaseId) ||
        (cursor.seenFloor !== undefined && comment.databaseId <= cursor.seenFloor) ||
        seen.has(comment.databaseId) ||
        isBotComment(comment)
      ) continue;
      const createdAt = Date.parse(comment.createdAt);
      if (!Number.isFinite(createdAt) || createdAt < cursor.since || !isQueueCommand(comment.body)) continue;
      seen.add(comment.databaseId);
      const author = comment.author?.login ?? '';
      const writes = author ? await ask(author) : false;
      const pr = typeof target === 'number' ? prs.get(target) : undefined;
      const cmd: Command = {
        commentId: comment.databaseId,
        target,
        author,
        authorCanWrite: writes === true,
        body: comment.body,
        grokRun: grokMarker(comment.body),
        createdAt,
        updatedAt: editedAt(comment),
        prHeadSha: pr ? headAtComment(pr, createdAt, seenAt(pr)) : null,
      };
      const conflicted = read.conflictedIds.has(comment.databaseId);
      if (conflicted || (writes === 'unread' && commandVerb(comment.body) !== 'status')) holdOrExpire(cmd);
      else if (typeof target === 'number' && waits(target) && commandVerb(comment.body) !== 'decide') out.push(cmd);
      else {
        const v = await checkSafeguard(cmd, comment.body, writes === true);
        if (v === 'expire') expire(cmd);
        else if (v === 'unproven-hold' && !hasBudgetHold(target)) expire(cmd, v);
        else if (v === 'hold-rest') holdOrExpire(withRestHold(cmd));
        else out.push(v === 'unproven-hold' ? { ...cmd, holdLabelUnproven: true } : cmd);
      }
    }
  }
  return orderCommands(out);
}

const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

/** Write access, asked once per login per tick, for commands and the approval a PR reads. */
export type WriteAccess = (login: string) => Promise<boolean | 'unread'>;

/** Whether a login holds write on the repo; `unread` on transient errors (rate-limit and budget errors rethrow). */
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
    if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
    /* swallow-ok: commands stay held until permission reads; approvals keep their anchor fail-closed (#13768, #13786) */
    return error instanceof GitHubApiError && error.status === 404 && !isTokenAcquisitionError(error) ? false : 'unread';
  }
}
