/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one GraphQL query `read-world.ts` pages through, and the pure mapping
 * from its nodes to `PrState`. Kept apart from the I/O so every folding rule
 * (mergeability, duplicate check contexts, truncated connections) is
 * unit-tested on plain objects.
 *
 * Folding rules, all fail-closed (the check-context rules, from check runs
 * and commit statuses, are in check-run-fold.ts):
 * - More than 100 check contexts: the reader pages the rest (heads carry 120
 *   to 180, over 500 after many restarts), several heads per follow-up query. If paging stops
 *   early the head is treated as having unread checks and every required
 *   check that was not seen stays missing.
 * - An incomplete review connection blocks admission until the reader
 *   verifies the remaining pages at the same head. A truncated file list is completed by REST in the reader.
 */

import { commandLines, commandVerb } from '../core/commands.js';
import { RELEASE_FRESHNESS } from '../core/readiness.js';
import type { CheckState, GrokCommit, Mergeable, Millis, PrState, WorkflowApproval } from '../core/world.js';
import { BOT_COMMENT_MARKER } from './apply-types.js';
import { foldContexts, freshnessBase, type RawContext } from './check-run-fold.js';
import { approvalUnread, labelNames, latestApproval, readIncomplete } from './null-nodes.js';

export { checkRunState, combineSources, foldContexts, provablyNewer, statusContextState, supersededCancel } from './check-run-fold.js'; // re-exported for existing callers
export type { RawContext } from './check-run-fold.js';

/** The `Review posted` check: the reviewer's verdict reached the current head. */
export const REVIEW_POSTED_CHECK = 'Review posted';

/** `<!-- grok-bot-run: <id> -->` in a comment body (case-insensitive, matching `commands.ts`). */
const GROK_MARKER = /<!--\s*grok-bot-run:\s*([A-Za-z0-9._:-]{1,128})\s*-->/i;
/** `Grok-Bot-Run: <id>` trailer line in a commit message. */
const GROK_TRAILER = /^Grok-Bot-Run:\s*([A-Za-z0-9._:-]{1,128})\s*$/im;
/** Optional `Grok-Bot-Finding: <what it fixes>` trailer. */
const GROK_FINDING = /^Grok-Bot-Finding:\s*(\S.{0,199})$/im;
/** A comment that runs as `/queue approve-workflows`: its first `/queue` line, unedited (#13768, #13786). */
const isApproval = (c: RawComment): boolean => !isBotComment(c) && !isEditedComment(c) && commandVerb(c.body) === 'approve-workflows';

export const PR_COMMENT_WINDOW = 30, CONTROL_COMMENT_WINDOW = 50; // comment-read.ts reads past them by REST (#13724)
const PR_FIELDS = `
fragment QueuePr on PullRequest {
  number
  state
  title
  body
  isDraft
  isCrossRepository
  baseRefName
  headRefName
  headRefOid
  mergeable
  mergeStateStatus
  reviewDecision stack { id }
  author { login }
  labels(first: 50) { nodes { name } }
  timelineItems(last: 100, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) {
    filteredCount
    pageInfo { hasPreviousPage hasNextPage }
    nodes {
      __typename
      ... on LabeledEvent { id createdAt label { name } actor { login __typename } }
      ... on UnlabeledEvent { label { name } }
    }
  }
  files(first: 100) { pageInfo { hasNextPage } nodes { path } }
  reviewThreads(first: 100) { totalCount pageInfo { hasNextPage endCursor } nodes { id isResolved } }
  commits(last: 50) { totalCount nodes { commit { oid message committedDate author { user { login } } signature { isValid wasSignedByGitHub } } } }
  head: commits(last: 1) {
    nodes { commit { oid checkSuites(first: 10) { nodes { createdAt } } statusCheckRollup { contexts(first: 100) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes {
        __typename
        ... on CheckRun { databaseId name status conclusion startedAt completedAt }
        ... on StatusContext { context state description creator { __typename login ... on Bot { databaseId } } }
      }
    } } } }
  }
  comments(last: ${PR_COMMENT_WINDOW}) { nodes { ...QueueComment } }
}
fragment QueueComment on IssueComment {
  databaseId
  body
  createdAt
  updatedAt
  lastEditedAt
  author { login __typename }
}`;

const SAFE_LABEL = /^[^"\\\n]{1,100}$/;

/**
 * Builds the page query. Page one also carries the control issue's comments
 * and every batch PR that may have lost its queue label (by number,
 * so a closed or unlabelled batch PR is still seen and the batch is dropped).
 */
export function buildWorldQuery(opts: { labels: readonly string[]; extraPrs: readonly number[]; controlIssue: number; firstPage: boolean; pageSize: number }): string {
  for (const l of opts.labels) if (!SAFE_LABEL.test(l)) throw new Error(`label "${l}" cannot be queried`);
  const labels = opts.labels.map((l) => JSON.stringify(l)).join(', ');
  const parts: string[] = [
    `query QueueWorld($owner: String!, $name: String!, $after: String) {`,
    `  rateLimit { cost remaining }`,
    `  repository(owner: $owner, name: $name) {`,
    `    pullRequests(states: OPEN, labels: [${labels}], first: ${opts.pageSize}, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) {`,
    `      pageInfo { hasNextPage endCursor }`,
    `      nodes { ...QueuePr }`,
    `    }`,
  ];
  if (opts.firstPage) {
    for (const n of opts.extraPrs) {
      if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid PR number ${n}`);
      parts.push(`    pr${n}: pullRequest(number: ${n}) { ...QueuePr }`);
    }
    if (opts.controlIssue > 0) {
      parts.push(`    control: issue(number: ${Math.trunc(opts.controlIssue)}) { comments(last: ${CONTROL_COMMENT_WINDOW}) { nodes { ...QueueComment } } }`);
    }
  }
  parts.push(`  }`, `}`, PR_FIELDS);
  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Raw shapes (only the fields the query asks for)
// ---------------------------------------------------------------------------

export interface RawComment {
  databaseId: number | null;
  body: string;
  createdAt: string;
  updatedAt?: string;
  lastEditedAt?: string | null;
  /** True for REST-only comment rows that lack GraphQL `lastEditedAt` verification (#13786). */
  restOnly?: true;
  author: { login: string; __typename?: string } | null;
}

export interface RawContexts {
  totalCount?: number; // asked for on the first page only
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
  nodes: Array<RawContext | Record<string, never> | null>;
}

export interface RawLabelEvent {
  __typename: 'LabeledEvent' | 'UnlabeledEvent';
  id?: string; createdAt?: string;
  label: { name: string } | null;
  actor?: { login: string; __typename?: string } | null;
}

export interface RawPr {
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  title: string;
  body: string | null;
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName?: string;
  headRefName: string;
  headRefOid: string;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  mergeStateStatus: string;
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  stack?: { id: string } | null;
  author: { login: string } | null;
  labels: { nodes: Array<{ name: string } | null> }; // GitHub can null a node in these connections without an error (#13700)
  /** GitHub can return fewer than `last: 100` nodes; `label-provenance.ts` checks `filteredCount` (label events only). */
  timelineItems?: {
    filteredCount?: number;
    pageInfo?: { hasPreviousPage: boolean; hasNextPage: boolean };
    nodes: Array<RawLabelEvent | null>;
  };
  files: { pageInfo: { hasNextPage: boolean }; nodes: Array<{ path: string } | null> };
  reviewThreads: { totalCount: number; pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<{ id: string; isResolved: boolean } | null> };
  commits: {
    /** Commits on the PR; more than `nodes` when it has over 50. */
    totalCount?: number;
    nodes: Array<{ commit: { oid: string; message: string; committedDate?: string; author?: { user: { login: string } | null } | null;
      signature?: { isValid: boolean; wasSignedByGitHub: boolean } | null } | null } | null>; // a node or its commit can be null (#13681)
  };
  head: {
    nodes: Array<{ commit: { oid: string; checkSuites?: { nodes: Array<{ createdAt: string } | null> }; statusCheckRollup: { contexts: RawContexts } | null } | null } | null>;
  };
  comments: { nodes: Array<RawComment | null> };
}

/** Follow-up page of a head's check contexts, for heads with more than 100. */
export const CONTEXTS_PAGE_QUERY = `query QueueContexts($owner: String!, $name: String!, $oid: GitObjectID!, $after: String) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) {
      ... on Commit { statusCheckRollup { contexts(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on CheckRun { databaseId name status conclusion startedAt completedAt }
          ... on StatusContext { context state description creator { __typename login ... on Bot { databaseId } } }
        }
      } } }
    }
  }
}`;

/** Heads whose next context page is fetched in one `QueueContextsBatch` round. A lone head stays on `QueueContexts`. */
export const CONTEXTS_BATCH_SIZE = 10;

const QUEUE_CONTEXT_PAGE = `fragment QueueContextPage on StatusCheckRollupContextConnection {
  pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on CheckRun { databaseId name status conclusion startedAt completedAt }
    ... on StatusContext { context state description creator { __typename login ... on Bot { databaseId } } }
  }
}`;

/**
 * One follow-up page of check contexts for `count` commit oids.
 * Variables are `$owner`, `$name`, then `$oid0` / `$after0` through `count - 1`.
 */
export function buildContextsBatchQuery(count: number): string {
  if (!Number.isInteger(count) || count < 1 || count > CONTEXTS_BATCH_SIZE) {
    throw new Error(`context batch covers 1..${CONTEXTS_BATCH_SIZE} commits, not ${count}`);
  }
  const vars = ['$owner: String!', '$name: String!'];
  const selections: string[] = [];
  for (let i = 0; i < count; i++) {
    vars.push(`$oid${i}: GitObjectID!`, `$after${i}: String`);
    selections.push(`    c${i}: object(oid: $oid${i}) { ... on Commit { statusCheckRollup { contexts(first: 100, after: $after${i}) { ...QueueContextPage } } } }`);
  }
  return [`query QueueContextsBatch(${vars.join(', ')}) {`, `  repository(owner: $owner, name: $name) {`, ...selections, `  }`, `}`, QUEUE_CONTEXT_PAGE].join('\n');
}

export interface RawContextsPage {
  repository: { object: { statusCheckRollup?: { contexts: RawContexts } | null } | null } | null;
}

/** `QueueContextsBatch`: alias `c0` .. `c{n-1}` is that head's next context page, or null when GitHub omitted it. */
export interface RawContextsBatchPage {
  repository: { [alias: `c${number}`]: { statusCheckRollup?: { contexts: RawContexts } | null } | null } | null;
}

export interface RawWorldPage {
  rateLimit?: { cost: number; remaining: number } | null;
  repository: {
    pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Array<RawPr | null> };
    control?: { comments: { nodes: Array<RawComment | null> } } | null;
    [alias: `pr${number}`]: RawPr | null | undefined;
  } | null;
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

export function foldMergeable(mergeable: RawPr['mergeable'], mergeStateStatus: string): Mergeable {
  if (mergeable === 'CONFLICTING' || mergeStateStatus === 'DIRTY') return 'dirty';
  switch (mergeStateStatus) {
    case 'BLOCKED':
      return 'blocked';
    case 'CLEAN':
    case 'HAS_HOOKS':
    case 'UNSTABLE':
    case 'BEHIND': // behind main is fine: the queue rebuilds every PR on the current main
      return 'clean';
    default:
      // UNKNOWN, DRAFT and anything new: trust `mergeable` only when GitHub has computed it.
      return mergeable === 'MERGEABLE' ? 'clean' : 'unknown';
  }
}

export function foldChecks(pr: RawPr): Record<string, CheckState> {
  const commit = pr.head.nodes[0]?.commit;
  if (!commit || commit.oid !== pr.headRefOid) return {};
  return foldContexts(commit.statusCheckRollup?.contexts.nodes ?? []);
}

export function reviewState({ nodes, pageInfo, totalCount }: RawPr['reviewThreads']) {
  const unresolvedThreads = nodes.filter((t) => t?.isResolved === false).length;
  const complete = pageInfo.hasNextPage === false && nodes.length === totalCount &&
    nodes.every((t) => t?.id && typeof t.isResolved === 'boolean') && new Set(nodes.map((t) => t?.id)).size === totalCount;
  return { unresolvedThreads, reviewThreadsIncomplete: !complete };
}

/** Only the latest event for a currently applied queue label can authorize it. */
export function admissionLabels(pr: RawPr, queueLabels: readonly string[], maintainers: readonly string[]): string[] {
  const latest = new Map<string, string | null>();
  for (const event of pr.timelineItems?.nodes ?? []) {
    const name = event?.label?.name;
    if (!name || !queueLabels.includes(name)) continue;
    latest.set(name, event?.__typename === 'LabeledEvent' ? event.actor?.login.toLowerCase() ?? null : null);
  }
  const authorized = new Set(maintainers.map((login) => login.toLowerCase()));
  return labelNames(pr).filter(
    (name) => !queueLabels.includes(name) || authorized.has(latest.get(name) ?? ''),
  );
}

/** Maps one PR node. `forkWorkflowsApproved` and a truncated file list are filled in by the reader; `headSeenAt` binds approval. */
export function toPrState(pr: RawPr, headSeenAt: Millis = Number.POSITIVE_INFINITY): PrState {
  const checks = foldChecks(pr);
  const commit = pr.head.nodes[0]?.commit;
  return {
    number: pr.number,
    headSha: pr.headRefOid,
    headRef: pr.headRefName,
    ...(pr.baseRefName !== undefined ? { baseRef: pr.baseRefName } : {}),
    headRepoIsFork: pr.isCrossRepository,
    forkWorkflowsApproved: false,
    draft: pr.isDraft,
    labels: labelNames(pr),
    mergeable: foldMergeable(pr.mergeable, pr.mergeStateStatus),
    checks,
    ...(checks[RELEASE_FRESHNESS] === 'success' ? {
      releaseFreshnessBase: freshnessBase(commit?.statusCheckRollup?.contexts.nodes ?? []),
    } : {}),
    // A null context may be a failing duplicate of a green check, so it counts as unread.
    checksIncomplete: commit?.statusCheckRollup?.contexts.pageInfo?.hasNextPage === true,
    checkEntries: commit?.statusCheckRollup?.contexts.totalCount,
    ...(readIncomplete(pr) ? { readIncomplete: true } : {}),
    ...(approvalUnread(pr.comments.nodes, isApproval) ? { approvalUnread: true } : {}),
    ...reviewState(pr.reviewThreads),
    ...(pr.reviewDecision === 'CHANGES_REQUESTED' ? { changesRequested: true } : {}),
    ...(pr.stack != null ? { inGitHubStack: true } : {}),
    reviewPostedAtHead: checks[REVIEW_POSTED_CHECK] === 'success',
    changesFiles: pr.files.nodes.flatMap((f) => (f ? [f.path] : [])),
    workflowApproval: workflowApproval(pr, headSeenAt),
    grokCommits: grokCommits(pr),
  };
}

export function grokMarker(body: string): string | null {
  return GROK_MARKER.exec(body)?.[1] ?? null;
}

export function grokTrailer(message: string): string | null {
  return GROK_TRAILER.exec(message)?.[1] ?? null;
}

export function isQueueCommand(body: string): boolean {
  return commandLines(body).length > 0;
}

/**
 * Commits among the PR's last 50 that carry a `Grok-Bot-Run:` trailer, with the optional finding.
 * A null node is skipped, so like a commit past the 50 it goes uncounted in Grok budgets.
 */
export function grokCommits(pr: RawPr): GrokCommit[] {
  const out: GrokCommit[] = [];
  for (const node of pr.commits.nodes) {
    const commit = node?.commit;
    if (!commit) continue;
    const run = grokTrailer(commit.message);
    if (!run) continue;
    const at = Date.parse(commit.committedDate ?? '');
    out.push({ sha: commit.oid, at: Number.isFinite(at) ? at : 0, grokRun: run, finding: GROK_FINDING.exec(commit.message)?.[1]?.trim() ?? null });
  }
  return out;
}

/** The queue bot's own comments and other apps' comments are never commands. */
export function isBotComment(c: RawComment): boolean {
  return c.author?.__typename === 'Bot' || c.body.includes(BOT_COMMENT_MARKER);
}

/** True when a comment was edited (including same-second via `lastEditedAt`) or has unparseable edit timestamps (#13786). */
export function isEditedComment(c: RawComment): boolean {
  if (c.lastEditedAt !== undefined && c.lastEditedAt !== null) return true;
  if (c.updatedAt === undefined) return false;
  const created = Date.parse(c.createdAt), updated = Date.parse(c.updatedAt);
  return !Number.isFinite(created) || !Number.isFinite(updated) || updated > created;
}

/** Earliest check suite on the current head (created by GitHub on push, so unbackdateable); null when none exists yet. */
export function headPushedAt(pr: RawPr): Millis | null {
  const commit = pr.head.nodes[0]?.commit;
  if (!commit || commit.oid !== pr.headRefOid) return null;
  // Skipping a null suite can only move the earliest push later, which binds fewer approvals.
  const times = (commit.checkSuites?.nodes ?? []).flatMap((s) => (s ? [Date.parse(s.createdAt)] : [])).filter(Number.isFinite);
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * The head a comment was made on: current head iff newer than both its earliest check suite and `headSeenAt` (fail-closed:
 * suite creation alone could belong to a prior push/force-push, while `headSeenAt` bounds when this PR reached the head).
 */
export function headAtComment(pr: RawPr, createdAt: Millis, headSeenAt: Millis): string | null {
  const pushed = headPushedAt(pr);
  return pushed !== null && createdAt >= pushed && createdAt >= headSeenAt ? pr.headRefOid : null;
}

/** The latest `/queue approve-workflows` comment among the recent ones, bound to the head it was made on. */
export function workflowApproval(pr: RawPr, headSeenAt: Millis): WorkflowApproval | null {
  const latest = pr.comments.nodes[latestApproval(pr.comments.nodes, isApproval)];
  if (!latest || approvalUnread(pr.comments.nodes, isApproval)) return null;
  return { by: latest.author?.login ?? '', atHeadSha: headAtComment(pr, Date.parse(latest.createdAt), headSeenAt) ?? '', grokRun: grokMarker(latest.body), commentId: latest.databaseId };
}
