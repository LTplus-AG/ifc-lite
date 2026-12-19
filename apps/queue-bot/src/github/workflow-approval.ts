/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { commandVerb, extractGrokRun } from '../core/commands.js';
import { matchesAny } from '../core/glob.js';
import { approvalMatters, WORKFLOW_PATHS } from '../core/readiness.js';
import type { Command, Millis, PrState, QueuePolicy } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { hasIdInRanges, type IdRange } from './comment-cursor.js';
import type { CommentWindow, WriteAccess } from './comment-read.js';
import { isUneditedApproval } from './comment-windows.js';
import { approvalUnread, byCreation } from './null-nodes.js';
import { headAtComment, isBotComment, isEditedComment, type RawComment, type RawPr } from './read-world-query.js';

export interface WorkflowApprovalAnchor {
  commentId: number;
  atHeadSha: string;
  comparison?: { headSha: string; unchanged: boolean };
}

type CompareWorkflows = (approved: string, head: string) => Promise<boolean | undefined>;

const MAX_WORKFLOW_COMPARES_PER_TICK = 8;
/** Requests left untouched by optional reads (workflow compares, REST label provenance) and run reads for the tick's queue actions. */
export const QUEUE_ACTION_REQUEST_RESERVE = 10;

/** Called after required reads so optional comparisons leave room for queue actions. */
export function workflowComparisonBudget(client: GitHubClient, api: string): CompareWorkflows {
  let remaining = MAX_WORKFLOW_COMPARES_PER_TICK;
  return async (approved, head) => {
    if (remaining === 0 || client.remainingBudget <= QUEUE_ACTION_REQUEST_RESERVE) return undefined;
    remaining--;
    return workflowsUnchanged(client, api, approved, head);
  };
}

export interface DiscardedApprovals {
  ranges?: readonly IdRange[];
  floor?: number;
  thisTick?: ReadonlySet<number>;
  /** Comment ids with unverified identity, equal-rank conflicting copies, or cross-window absence (#13786). */
  unverified?: ReadonlySet<number>;
  /** Subset of `unverified` with an author-identity mismatch or unreadable identity (#13786). */
  identityUnverified?: ReadonlySet<number>;
  /** Observed non-bot logins (`''` if unreadable) for ids in `identityUnverified`, so outsider-only author conflicts never withdraw maintainer approvals (#13786). */
  identityAuthors?: ReadonlyMap<number, ReadonlySet<string>>;
  /** Subset of `unverified` where at least one conflicting copy could constitute a qualifying approval (#13786). */
  approvalUnverified?: ReadonlySet<number>;
}

/**
 * Excludes definitively revoked maintainers (`ask(login) === false`) from missing-ID approval barriers while preserving
 * active maintainers and unreadable (`'unread'`) permission checks fail-closed (#13786).
 */
export async function resolveApprovalBarriers(
  windows: readonly CommentWindow[],
  maintainers: ReadonlySet<string>,
  ask: WriteAccess,
): Promise<ReadonlySet<string>> {
  const logins = new Map<string, string>();
  for (const w of windows) {
    for (const c of w.nodes) {
      if (!c || c.databaseId !== null || !isUneditedApproval(c)) continue;
      const login = c.author?.login ?? '';
      const lower = login.toLowerCase();
      if (lower && maintainers.has(lower) && !logins.has(lower)) logins.set(lower, login);
    }
  }
  if (logins.size === 0) return maintainers;
  const active = new Set(maintainers);
  for (const [lower, login] of logins) {
    if ((await ask(login)) === false) active.delete(lower);
  }
  return active;
}

/**
 * Picks the latest unmarked, unedited `/queue approve-workflows` comment by a policy maintainer who still holds write,
 * excluding any approval command previously discarded on expiry or pending-queue overflow (#13786).
 * Resolves write access before evaluating `approvalUnread` so a revoked maintainer cannot clear a prior `null` barrier.
 * Returns true when a relevant maintainer's write permission could not be read so the caller keeps any stored anchor.
 */
export async function resolveWorkflowApproval(
  raw: RawPr,
  state: PrState,
  policy: QueuePolicy,
  headSeenAt: Millis,
  ask: WriteAccess,
  discarded: DiscardedApprovals = {},
): Promise<boolean> {
  const maintainers = new Set(policy.maintainers.map((m) => m.toLowerCase()));
  const isDiscarded = (id: number): boolean =>
    discarded.thisTick?.has(id) === true ||
    hasIdInRanges(discarded.ranges, id) ||
    (discarded.floor !== undefined && id <= discarded.floor);
  const isSyntaxCandidate = (c: RawComment): boolean =>
    !isBotComment(c) &&
    !isEditedComment(c) &&
    commandVerb(c.body) === 'approve-workflows' &&
    extractGrokRun(c.body) === null &&
    maintainers.has(c.author?.login.toLowerCase() ?? '') &&
    (c.databaseId === null || !isDiscarded(c.databaseId));
  const bind = (c: RawComment): void => {
    state.workflowApproval = {
      by: c.author?.login ?? '',
      atHeadSha: headAtComment(raw, Date.parse(c.createdAt), headSeenAt) ?? '',
      grokRun: null,
      commentId: c.databaseId,
    };
  };
  const isUnreadableAuthorApproval = (c: RawComment): boolean =>
    isUneditedApproval(c) && !(c.author?.login ?? '') && (c.databaseId === null || !isDiscarded(c.databaseId));
  const hasUnreadableAuthorBarrier = (best: RawComment | null): boolean =>
    raw.comments.nodes.some(
      (c) =>
        c !== null &&
        isUnreadableAuthorApproval(c) &&
        (!best || (c.databaseId === null ? Date.parse(c.createdAt) >= Date.parse(best.createdAt) : byCreation(c, best) >= 0)),
    );
  const isUnverified = (c: RawComment): boolean => c.databaseId !== null && discarded.unverified?.has(c.databaseId) === true;
  const hasQualifyingLogin = (logins: Iterable<string>, writesByLogin?: ReadonlyMap<string, boolean>): boolean => {
    for (const rawLogin of logins) {
      const login = rawLogin.toLowerCase();
      if (!login) return true;
      if (maintainers.has(login) && (writesByLogin ? writesByLogin.get(login) !== false : true)) return true;
    }
    return false;
  };
  const isBlockingUnverified = (c: RawComment, writesByLogin?: ReadonlyMap<string, boolean>): boolean => {
    if (c.databaseId === null || isDiscarded(c.databaseId)) return false;
    if (discarded.identityUnverified?.has(c.databaseId) === true) {
      const seen = discarded.identityAuthors?.get(c.databaseId);
      return seen && seen.size > 0 ? hasQualifyingLogin(seen, writesByLogin) : true;
    }
    if (discarded.approvalUnverified?.has(c.databaseId) !== true) return false;
    return hasQualifyingLogin([c.author?.login ?? ''], writesByLogin);
  };
  const hasUnverifiedAtOrAfter = (
    best: RawComment | null,
    writesByLogin?: ReadonlyMap<string, boolean>,
    restOnlyCandidate?: (c: RawComment) => boolean,
  ): boolean =>
    hasUnreadableAuthorBarrier(best) ||
    raw.comments.nodes.some(
      (c) =>
        c !== null &&
        ((isBlockingUnverified(c, writesByLogin) && (!best || byCreation(c, best) >= 0)) ||
          (restOnlyCandidate !== undefined && c.restOnly === true && restOnlyCandidate(c) && (!best || byCreation(c, best) >= 0))),
    );
  const candidates = raw.comments.nodes
    .filter((c): c is RawComment => c !== null && isSyntaxCandidate(c))
    .sort((a, b) => byCreation(b, a));
  if (!approvalMatters(state, policy)) {
    const best = candidates.find((c) => c.databaseId !== null && c.restOnly !== true && !isUnverified(c)) ?? null;
    const isUngatedQualifying = (c: RawComment): boolean => isSyntaxCandidate(c) && !isUnverified(c);
    const blocked = hasUnverifiedAtOrAfter(best, undefined, isUngatedQualifying);
    const unread = approvalUnread(raw.comments.nodes, isSyntaxCandidate) || blocked;
    if (unread) state.approvalUnread = true;
    else delete state.approvalUnread;
    if (unread || !best) {
      state.workflowApproval = null;
      return blocked;
    }
    bind(best);
    return false;
  }
  const writesByLogin = new Map<string, boolean>();
  let winner: RawComment | null = null;
  for (const c of candidates) {
    if (winner) {
      if (Date.parse(c.createdAt) < Date.parse(winner.createdAt)) break;
      if (c.databaseId !== null) continue; // candidates is sorted by byCreation descending: only missing-id ties can still block winner
    }
    if (c.databaseId !== null && discarded.identityUnverified?.has(c.databaseId) === true) continue;
    const login = (c.author?.login ?? '').toLowerCase();
    let writes = writesByLogin.get(login);
    if (writes === undefined) {
      const res = await ask(c.author?.login ?? '');
      if (res === 'unread') {
        if (hasUnreadableAuthorBarrier(winner)) state.approvalUnread = true;
        state.workflowApproval = null;
        return true;
      }
      writesByLogin.set(login, (writes = res));
    }
    if (writes && c.databaseId !== null && c.restOnly !== true && !isUnverified(c) && !winner) winner = c;
  }
  for (const c of raw.comments.nodes) {
    if (c === null || c.databaseId === null || isDiscarded(c.databaseId)) continue;
    const isId = discarded.identityUnverified?.has(c.databaseId) === true;
    const isApp = discarded.approvalUnverified?.has(c.databaseId) === true;
    if (!isId && !isApp) continue;
    if (winner && byCreation(c, winner) < 0) continue;
    const logins = isId ? [...(discarded.identityAuthors?.get(c.databaseId) ?? [])] : [c.author?.login ?? ''];
    for (const rawLogin of logins) {
      const login = rawLogin.toLowerCase();
      if (!login || !maintainers.has(login) || writesByLogin.has(login)) continue;
      const res = await ask(rawLogin);
      if (res === 'unread') {
        if (hasUnreadableAuthorBarrier(winner)) state.approvalUnread = true;
        state.workflowApproval = null;
        return true;
      }
      writesByLogin.set(login, res);
    }
  }
  const isQualifying = (c: RawComment): boolean =>
    isSyntaxCandidate(c) && !isUnverified(c) && writesByLogin.get((c.author?.login ?? '').toLowerCase()) === true;
  const blocked = hasUnverifiedAtOrAfter(winner, writesByLogin, isQualifying);
  const unread = approvalUnread(raw.comments.nodes, isQualifying) || blocked;
  if (unread) state.approvalUnread = true;
  else delete state.approvalUnread;
  if (unread || !winner) {
    state.workflowApproval = null;
    return blocked;
  }
  bind(winner);
  return false;
}

interface RefActivity {
  ref: string;
  after: string;
  activity_type: string;
  timestamp: string;
}

/**
 * A PR can first enter the queue after its approval (#14273). A check suite alone
 * can't date a branch update. Ask GitHub for the latest movement of this exact
 * ref, including force pushes and deletion. Never backdate the cursor for other
 * commands or re-evaluate an already consumed comment.
 */
export async function bindFirstWorkflowApprovals(
  client: GitHubClient, api: string, policy: QueuePolicy, raws: readonly RawPr[],
  prs: readonly PrState[], commands: readonly Command[], prior: Readonly<Record<string, unknown>> | undefined,
): Promise<void> {
  let remaining = MAX_WORKFLOW_COMPARES_PER_TICK;
  for (const [i, pr] of prs.entries()) {
    const approval = pr.workflowApproval;
    if (!approval || approval.atHeadSha || pr.approvalUnread || pr.readIncomplete || prior?.[pr.number] ||
        pr.headRepoIsFork || !pr.headRef || !approvalMatters(pr, policy)) continue;
    const cmd = commands.find(c => c.target === pr.number && c.commentId === approval.commentId);
    if (!cmd?.authorCanWrite || cmd.grokRun !== null || commandVerb(cmd.body) !== 'approve-workflows' ||
        !headAtComment(raws[i], cmd.createdAt, 0)) continue;
    if (!remaining || client.remainingBudget <= QUEUE_ACTION_REQUEST_RESERVE) return;
    remaining--;
    const ref = `refs/heads/${pr.headRef}`;
    try {
      const { data } = await client.get<RefActivity[]>(`${api}/activity`, {
        query: { ref, direction: 'desc', per_page: 1 }, cache: false, retry: false,
      });
      const latest = Array.isArray(data) && data.length === 1 ? data[0] : null;
      if (latest?.ref !== ref || latest.after !== pr.headSha ||
          !['push', 'force_push', 'branch_creation'].includes(latest.activity_type) ||
          typeof latest.timestamp !== 'string') continue;
      // Timestamps are second-granularity. A tie cannot prove ordering.
      const moved = Date.parse(latest.timestamp);
      if (!Number.isFinite(moved) || Math.floor(moved / 1000) >= Math.floor(cmd.createdAt / 1000)) continue;
      cmd.prHeadSha = pr.headSha;
      approval.atHeadSha = pr.headSha;
    } catch (error) {
      console.warn(`queue-bot: could not verify branch activity for #${pr.number}: ${String(error)}`);
    }
  }
}

/** Keep the original approved SHA while the same maintainer comment is visible. */
export async function carryWorkflowApproval(
  compare: CompareWorkflows,
  pr: PrState,
  policy: QueuePolicy,
  prior: WorkflowApprovalAnchor | undefined,
): Promise<WorkflowApprovalAnchor | undefined> {
  const approval = pr.workflowApproval;
  if (!approval || approval.commentId == null || approval.grokRun !== null ||
      !policy.maintainers.some((login) => login.toLowerCase() === approval.by.toLowerCase())) return undefined;
  if (approval.atHeadSha === pr.headSha) {
    return { commentId: approval.commentId, atHeadSha: pr.headSha };
  }
  if (prior?.commentId !== approval.commentId) return undefined;
  if (!approvalMatters(pr, policy)) return prior;

  if (prior.atHeadSha === pr.headSha) {
    pr.workflowApproval = { ...approval, atHeadSha: prior.atHeadSha };
    return prior;
  }
  const unchanged = prior.comparison?.headSha === pr.headSha
    ? prior.comparison.unchanged
    : await compare(prior.atHeadSha, pr.headSha);
  if (unchanged === undefined) return prior;
  if (unchanged) {
    pr.workflowApproval = { ...approval, atHeadSha: prior.atHeadSha, verifiedHeadSha: pr.headSha };
  }
  return { ...prior, comparison: { headSha: pr.headSha, unchanged } };
}

function isWorkflowPath(path: string): boolean {
  return matchesAny(path, WORKFLOW_PATHS);
}

interface ComparedFile {
  filename?: unknown;
  previous_filename?: unknown;
  status?: unknown;
}

async function workflowsUnchanged(client: GitHubClient, api: string, approved: string, head: string): Promise<boolean> {
  try {
    // GitHub compares against the merge base. Only a descendant gives an
    // approved-to-current diff. At the 300-file cap the list may be incomplete.
    const { data } = await client.get<{ merge_base_commit?: { sha?: string }; files?: ComparedFile[] }>(
      `${api}/compare/${approved}...${head}`, { retry: false },
    );
    return data.merge_base_commit?.sha === approved && Array.isArray(data.files) && data.files.length < 300 &&
      data.files.every((file) =>
        typeof file.status === 'string' && typeof file.filename === 'string' && file.filename.length > 0 && !isWorkflowPath(file.filename) &&
        (file.previous_filename === undefined ? file.status !== 'renamed' :
          typeof file.previous_filename === 'string' && file.previous_filename.length > 0 && !isWorkflowPath(file.previous_filename)),
      );
  } catch (error) {
    console.warn(`queue-bot: could not compare workflow approval at ${approved} to ${head}: ${String(error)}`);
    return false;
  }
}
