/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one GraphQL query `read-world.ts` pages through, and the pure mapping
 * from its nodes to `PrState`. Kept apart from the I/O so every folding rule
 * (mergeability, duplicate check contexts, truncated connections) is
 * unit-tested on plain objects.
 *
 * Folding rules, all fail-closed:
 * - A required name can report through two sources: check runs and commit
 *   statuses (`StatusContext`, which the rollup holds once per context, the
 *   latest). ifc-lite's `CLA` is a commit status set by `cla.yml`; the same
 *   job's check runs named `CLA` are often only `skipped` (issue_comment
 *   events), and on 102 of 276 heads Mergify merged in 2026-11-24..12-01 the
 *   status was the only green `CLA`. Each source is folded on its own, then
 *   the two are combined (`combineSources`): a failure in either is red, then
 *   pending in either waits, then a success in either is green. Red wins over
 *   a green from the other source on purpose: GitHub branch protection would
 *   accept either green, but a red `CLA` status is the signature check
 *   saying no, and the queue never merges on a contradiction.
 * - A check run that has a conclusion is finished, whatever its `status`
 *   says. GitHub can leave `status: IN_PROGRESS` next to `conclusion:
 *   SUCCESS` and a `completed_at` (ifc-lite #12410, `CLA` at 0c0bcd2, read
 *   2026-12-04 by both GraphQL and REST); GitHub's ruleset and Mergify took
 *   that run as green, and reading it as pending held the PR for good.
 * - A CANCELLED check run is dropped only when a non-cancelled run with the
 *   same name is provably newer (`supersededCancel`): a workflow's
 *   `concurrency` cancelled it for the
 *   newer run, which is the one GitHub's required-check rule and Mergify's
 *   `check-success` read (#12441: `PR review signal` cancelled at 23:33:59,
 *   re-run green at 23:42:45). A cancelled run with nothing newer still fails,
 *   and two cancelled runs never cancel each other out.
 * - Other duplicate check runs with one name (reruns, two workflows) fold to the
 *   worst state: failure > pending > success > skipped. A skipped duplicate
 *   never hides a success (`CLA`: one skipped and one successful run on most
 *   heads, which GitHub's required-check rule passes). Only skipped alone
 *   stays `skipped`, which readiness does not count as green, and neither
 *   does a name with no check run and no status (`missing`).
 * - More than 100 check contexts: the reader pages the rest (heads carry 120
 *   to 180 check runs); if paging stops early the head is treated as having
 *   unread checks and every required check that was not seen stays missing.
 * - More than 100 review threads with none unresolved in the first page
 *   counts as one unresolved thread: the queue never admits a PR it could not
 *   read fully. A truncated file list is completed by REST in the reader.
 */

import type { CheckState, GrokCommit, Mergeable, Millis, PrState, WorkflowApproval } from '../core/world.js';
import { BOT_COMMENT_MARKER } from './apply-types.js';

/** The `Review posted` check: the reviewer's verdict reached the current head. */
export const REVIEW_POSTED_CHECK = 'Review posted';

/** `<!-- grok-bot-run: <id> -->` in a comment body. */
const GROK_MARKER = /<!--\s*grok-bot-run:\s*([A-Za-z0-9._:-]{1,128})\s*-->/;
/** `Grok-Bot-Run: <id>` trailer line in a commit message. */
const GROK_TRAILER = /^Grok-Bot-Run:\s*([A-Za-z0-9._:-]{1,128})\s*$/im;
/** Optional `Grok-Bot-Finding: <what it fixes>` trailer. */
const GROK_FINDING = /^Grok-Bot-Finding:\s*(\S.{0,199})$/im;
/** `/queue approve-workflows` on a line of its own. */
const APPROVE_WORKFLOWS = /^\s*\/queue\s+approve-workflows\s*$/im;
/** A `/queue` command on a line of its own. */
const QUEUE_COMMAND = /^\s*\/queue\b/m;

const PR_FIELDS = `
fragment QueuePr on PullRequest {
  number
  state
  title
  body
  isDraft
  isCrossRepository
  headRefName
  headRefOid
  mergeable
  mergeStateStatus
  author { login }
  labels(first: 50) { nodes { name } }
  files(first: 100) { pageInfo { hasNextPage } nodes { path } }
  reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } }
  commits(last: 50) { nodes { commit { oid message committedDate } } }
  head: commits(last: 1) {
    nodes { commit { oid checkSuites(first: 10) { nodes { createdAt } } statusCheckRollup { contexts(first: 100) {
      pageInfo { hasNextPage endCursor }
      nodes {
        __typename
        ... on CheckRun { databaseId name status conclusion startedAt completedAt }
        ... on StatusContext { context state }
      }
    } } } }
  }
  comments(last: 30) { nodes { ...QueueComment } }
}
fragment QueueComment on IssueComment {
  databaseId
  body
  createdAt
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
      parts.push(`    control: issue(number: ${Math.trunc(opts.controlIssue)}) { comments(last: 50) { nodes { ...QueueComment } } }`);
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
  author: { login: string; __typename?: string } | null;
}

export interface RawContexts {
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
  nodes: Array<RawContext | Record<string, never>>;
}

export type RawContext =
  | { __typename: 'CheckRun'; name: string; status: string; conclusion: string | null; databaseId?: number | null; startedAt?: string | null; completedAt?: string | null }
  | { __typename: 'StatusContext'; context: string; state: string };

export interface RawPr {
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  title: string;
  body: string | null;
  isDraft: boolean;
  isCrossRepository: boolean;
  headRefName: string;
  headRefOid: string;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  mergeStateStatus: string;
  author: { login: string } | null;
  labels: { nodes: Array<{ name: string }> };
  files: { pageInfo: { hasNextPage: boolean }; nodes: Array<{ path: string }> };
  reviewThreads: { pageInfo: { hasNextPage: boolean }; nodes: Array<{ isResolved: boolean }> };
  commits: { nodes: Array<{ commit: { oid: string; message: string; committedDate?: string } }> };
  head: {
    nodes: Array<{ commit: { oid: string; checkSuites?: { nodes: Array<{ createdAt: string }> }; statusCheckRollup: { contexts: RawContexts } | null } }>;
  };
  comments: { nodes: RawComment[] };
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
          ... on StatusContext { context state }
        }
      } } }
    }
  }
}`;

export interface RawContextsPage {
  repository: { object: { statusCheckRollup?: { contexts: RawContexts } | null } | null } | null;
}

export interface RawWorldPage {
  rateLimit?: { cost: number; remaining: number } | null;
  repository: {
    pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawPr[] };
    control?: { comments: { nodes: RawComment[] } } | null;
    [alias: `pr${number}`]: RawPr | null | undefined;
  } | null;
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

const RANK: Record<CheckState, number> = { skipped: 0, success: 1, missing: 2, pending: 3, failure: 4 };

function worst(a: CheckState | undefined, b: CheckState): CheckState {
  return a === undefined || RANK[b] > RANK[a] ? b : a;
}

export function checkRunState(status: string, conclusion: string | null): CheckState {
  // A conclusion is final even when GitHub left the status behind (see the header).
  if (status !== 'COMPLETED' && conclusion === null) return 'pending';
  switch (conclusion) {
    case 'SUCCESS':
    case 'NEUTRAL':
      return 'success';
    case 'SKIPPED':
      return 'skipped';
    case null:
      return 'pending';
    default:
      // FAILURE, TIMED_OUT, CANCELLED, ACTION_REQUIRED, STARTUP_FAILURE, STALE
      return 'failure';
  }
}

export function statusContextState(state: string): CheckState {
  if (state === 'SUCCESS') return 'success';
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending';
  return 'failure';
}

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

/**
 * One required name's state from its check runs and its commit status, each
 * already folded within its source. Fail-closed: failure in either source is
 * red, then pending in either waits, then a success in either is green, then
 * skipped, then missing (neither source reported).
 */
export function combineSources(runs: CheckState | undefined, status: CheckState | undefined): CheckState {
  const both = [runs, status];
  for (const s of ['failure', 'pending', 'success', 'skipped'] as const) if (both.includes(s)) return s;
  return 'missing';
}

export function foldChecks(pr: RawPr): Record<string, CheckState> {
  const runs: Record<string, CheckState> = {};
  const statuses: Record<string, CheckState> = {};
  const commit = pr.head.nodes[0]?.commit;
  if (!commit || commit.oid !== pr.headRefOid) return {};
  const nodes = (commit.statusCheckRollup?.contexts.nodes ?? []).filter((n): n is RawContext => '__typename' in n);
  const checkRuns = nodes.filter((n): n is Extract<RawContext, { __typename: 'CheckRun' }> => n.__typename === 'CheckRun');
  for (const node of nodes) {
    if (node.__typename === 'CheckRun') {
      if (supersededCancel(node, checkRuns)) continue;
      runs[node.name] = worst(runs[node.name], checkRunState(node.status, node.conclusion));
    } else statuses[node.context] = worst(statuses[node.context], statusContextState(node.state));
  }
  const out: Record<string, CheckState> = {};
  for (const name of new Set([...Object.keys(runs), ...Object.keys(statuses)])) out[name] = combineSources(runs[name], statuses[name]);
  return out;
}

type RawCheckRun = Extract<RawContext, { __typename: 'CheckRun' }>;

/**
 * Whether check run `a` is provably newer than `b`. GitHub numbers check runs
 * in creation order, so `databaseId` decides when both carry one (it also
 * orders a run that was queued or cancelled before it ever started). Without
 * it, the first time both runs report (`startedAt`, else `completedAt`) must
 * be strictly later. A missing time never beats a real one, and a tie is not
 * newer: unprovable means not newer.
 */
export function provablyNewer(a: RawCheckRun, b: RawCheckRun): boolean {
  if (typeof a.databaseId === 'number' && typeof b.databaseId === 'number') return a.databaseId > b.databaseId;
  const time = (r: RawCheckRun): number | null => {
    const t = r.startedAt ?? r.completedAt ?? null;
    return t === null ? null : Date.parse(t);
  };
  const ta = time(a);
  const tb = time(b);
  return ta !== null && tb !== null && ta > tb;
}

/**
 * A CANCELLED run that a provably newer, non-cancelled run of the same name
 * replaced. Two cancelled runs never drop each other, a tie keeps the cancel,
 * and the outcome never depends on node order.
 */
export function supersededCancel(run: RawCheckRun, all: readonly RawCheckRun[]): boolean {
  if (run.conclusion !== 'CANCELLED') return false;
  return all.some((o) => o !== run && o.name === run.name && o.conclusion !== 'CANCELLED' && provablyNewer(o, run));
}

export function unresolvedThreads(pr: RawPr): number {
  const n = pr.reviewThreads.nodes.filter((t) => !t.isResolved).length;
  return n === 0 && pr.reviewThreads.pageInfo.hasNextPage ? 1 : n;
}

/**
 * Maps one PR node. `forkWorkflowsApproved` and a truncated file list are
 * filled in by the reader. `headSeenAt` is when the reader first saw the
 * current head (see `headAtComment`); the default binds no approval.
 */
export function toPrState(pr: RawPr, headSeenAt: Millis = Number.POSITIVE_INFINITY): PrState {
  const checks = foldChecks(pr);
  const commit = pr.head.nodes[0]?.commit;
  return {
    number: pr.number,
    headSha: pr.headRefOid,
    headRef: pr.headRefName,
    headRepoIsFork: pr.isCrossRepository,
    forkWorkflowsApproved: false,
    draft: pr.isDraft,
    labels: pr.labels.nodes.map((l) => l.name),
    mergeable: foldMergeable(pr.mergeable, pr.mergeStateStatus),
    checks,
    checksIncomplete: commit?.statusCheckRollup?.contexts.pageInfo?.hasNextPage === true,
    unresolvedThreads: unresolvedThreads(pr),
    reviewPostedAtHead: checks[REVIEW_POSTED_CHECK] === 'success',
    changesFiles: pr.files.nodes.map((f) => f.path),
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
  return QUEUE_COMMAND.test(body);
}

/** Commits among the PR's last 50 that carry a `Grok-Bot-Run:` trailer, with the optional finding. */
export function grokCommits(pr: RawPr): GrokCommit[] {
  const out: GrokCommit[] = [];
  for (const { commit } of pr.commits.nodes) {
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

/**
 * When the current head reached GitHub: the earliest check suite on it.
 * Check suites are created by GitHub on push, so unlike commit dates this
 * cannot be set by the author. Null when no suite exists yet.
 */
export function headPushedAt(pr: RawPr): Millis | null {
  const commit = pr.head.nodes[0]?.commit;
  if (!commit || commit.oid !== pr.headRefOid) return null;
  const times = (commit.checkSuites?.nodes ?? []).map((s) => Date.parse(s.createdAt)).filter(Number.isFinite);
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * The head a comment was made on: the current head if the comment is newer
 * than both its earliest check suite and `headSeenAt`, otherwise null (an
 * older head, or unknown). Fail-closed: a maintainer approval only binds to
 * a head that existed when they wrote it.
 *
 * Suite creation alone is not enough: it dates the commit, not the moment it
 * became this PR's head. A commit pushed elsewhere earlier (or a force-push
 * back to an older head) carries old suites, and an approval of the head in
 * between would bind to it. `headSeenAt` is when the reader first saw the PR
 * at this head (persisted across ticks); the head became the PR's head no
 * later than that, so a comment after it was made on this head.
 */
export function headAtComment(pr: RawPr, createdAt: Millis, headSeenAt: Millis): string | null {
  const pushed = headPushedAt(pr);
  return pushed !== null && createdAt >= pushed && createdAt >= headSeenAt ? pr.headRefOid : null;
}

/** The latest `/queue approve-workflows` comment among the recent ones, bound to the head it was made on. */
export function workflowApproval(pr: RawPr, headSeenAt: Millis): WorkflowApproval | null {
  let latest: { c: RawComment; at: Millis } | null = null;
  for (const c of pr.comments.nodes) {
    if (isBotComment(c) || !APPROVE_WORKFLOWS.test(c.body)) continue;
    const at = Date.parse(c.createdAt);
    if (Number.isFinite(at) && (latest === null || at >= latest.at)) latest = { c, at };
  }
  if (!latest) return null;
  return { by: latest.c.author?.login ?? '', atHeadSha: headAtComment(pr, latest.at, headSeenAt) ?? '', grokRun: grokMarker(latest.c.body) };
}
