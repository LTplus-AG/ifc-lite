/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Builds one tick's `World` from GitHub (build plan D-2): main ref + policy, paginated GraphQL PRs/contexts/control,
 * REST refs/runs/switches (fail-safe), and rare extras (permissions, fork approvals, REST files/label events).
 */

import { stagingPrefix } from '../core/plan.js';
import { readInPart } from '../core/plan-context.js';
import { parsePolicy } from '../core/policy.js';
import type { DoMemory, Millis, PrState, QueuePolicy, World } from '../core/world.js';
import type { GitHubClient } from './client.js';
import type { RepoRef } from './commit-message.js';
import { BudgetExceededError, GitHubApiError, RateLimitError } from './errors.js';
import {
  CONTEXTS_PAGE_QUERY,
  buildContextsBatchQuery,
  buildWorldQuery,
  toPrState,
  type RawContexts,
  type RawContextsBatchPage,
  type RawContextsPage,
  type RawPr,
  type RawWorldPage,
} from './read-world-query.js';
import { LabelProvenance } from './label-provenance.js';
import { addPrNode } from './null-nodes.js';
import { boundFloors, collectCommands, commentFloor, READ_SKEW_MS, readComments, writeAccess, type CommandCursor, type CommentWindow, type ExpiredCommand, type PendingCommand } from './comment-read.js';
import { PrCopyTracker, type HoldLabelInfo } from './hold-continuity.js';
import { completeReviewThreads } from './review-threads.js';
import { readRuns } from './read-runs.js';
import { bindFirstWorkflowApprovals, carryWorkflowApproval, resolveApprovalBarriers, resolveWorkflowApproval, workflowComparisonBudget } from './workflow-approval.js';

export const POLICY_PATH = '.github/queue-bot.yml';

export type { CommandCursor } from './comment-read.js';

export interface PrMeta {
  title: string;
  body: string | null;
  author: string | null;
}

export interface ReadWorldOptions {
  client: GitHubClient;
  repo: RepoRef;
  memory: DoMemory;
  now: Millis;
  cursor: CommandCursor;
  /** Configured queue-bot App login (with or without `[bot]`), required to confirm bot-originated hold events (#13786). */
  botLogin?: string;
  /** Told the policy as soon as it is read, so a read that fails later still names the control issue (#13724 review). */
  onPolicy?: (policy: QueuePolicy) => void;
  pageSize?: number;
  maxPages?: number;
}

export interface ReadWorldResult {
  world: World;
  /** Title, body and author per PR, for squash messages. */
  meta: Map<number, PrMeta>;
  /** Commits carrying a `Grok-Bot-Run:` trailer, for telemetry and the loop guard. */
  grokCommits: Array<{ pr: number; sha: string; run: string }>;
  /** Requests this read sent (304s included). */
  requests: number;
  /** `CommandCursor.heads` for the next read (test doubles may omit it). */
  heads?: CommandCursor['heads'];
  /** `CommandCursor.since` anchored to GitHub's HTTP Date on first boot (test doubles may omit it). */
  since?: Millis;
  /** `CommandCursor.readAt` once this read's commands are handed over (test doubles may omit it). */
  readAt?: Millis;
  /** `CommandCursor.floors` for the next read. */
  floors?: Record<string, Millis>;
  /** Pending commands whose comment or author permission could not be read: not applied, kept pending (#13768, #13786). */
  held?: PendingCommand[];
  /** Held commands older than `READ_HORIZON_MS` (or unproven-hold refusals): marked seen and answered once (#13786). */
  expired?: ExpiredCommand[];
  /** Stored pending command ids confirmed deleted or edited to a non-command: retired in `seen` so re-edits cannot replay (#13786). */
  retired?: number[];
  /** PR numbers whose `labels` connection read without null or truncation (falls back to `!pr.readIncomplete` when omitted). */
  labelsComplete?: ReadonlySet<number>;
  /** Hold-label continuity snapshot per PR from GraphQL label history (#13786). */
  holdInfo?: ReadonlyMap<number, HoldLabelInfo>;
}

export class PolicyUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyUnavailableError';
  }
}

const RAW_ACCEPT = 'application/vnd.github.raw+json';

export async function readWorld(opts: ReadWorldOptions): Promise<ReadWorldResult> {
  const { client, repo, memory, now } = opts;
  const api = `/repos/${repo.owner}/${repo.repo}`;
  const before = client.stats.sent;

  const base = await readBase(client, api);
  const policy = await readPolicy(client, api, base.sha);
  opts.onPolicy?.(policy);

  const batchPrs = new Set<number>();
  for (const b of memory.batches) for (const e of b.entries) if (!e.merged) batchPrs.add(e.pr);

  const raws = await queryPrs(client, repo, policy, [...batchPrs], opts);
  // Earliest GraphQL Date bounds the comment cut fail-closed; on first boot anchor `since` to serverNow so same-second comments read next tick (#13786).
  const commentNow = raws.serverNow ?? now;
  const effectiveSince = opts.cursor.boot && raws.serverNow !== null ? raws.serverNow : opts.cursor.since;
  const cursor: CommandCursor = effectiveSince === opts.cursor.since ? opts.cursor : { ...opts.cursor, since: effectiveSince };
  const floorOf = (t: number | 'control') => commentFloor(cursor, commentNow, t);
  const ask = writeAccess(client, api);
  const barrierMaintainers = await resolveApprovalBarriers(raws.windows, new Set(policy.maintainers.map((m) => m.toLowerCase())), ask);
  const read = await readComments(client, api, raws.windows, floorOf, policy.controlIssue, commentNow, barrierMaintainers);
  const keepAnchor = new Set<number>();
  // A PR read as null keeps its record, but not its head time: its head may have moved and come back unseen (#13700).
  const heads: ReadWorldResult['heads'] = raws.incomplete ? Object.fromEntries(Object.entries(opts.cursor.heads ?? {}).map(([k, v]) => [k, { ...v, sha: '' }])) : {};
  for (const raw of raws.prs) {
    const prior = opts.cursor.heads?.[String(raw.number)];
    if (raws.headConflict.has(raw.number)) {
      heads[String(raw.number)] = { sha: '', at: now };
    } else {
      heads[String(raw.number)] = { sha: raw.headRefOid, at: prior?.sha === raw.headRefOid ? prior.at : (raws.observedAt.get(raw.number) ?? now) };
    }
  }
  const seenAt = (pr: RawPr): Millis => (raws.headConflict.has(pr.number) ? Number.POSITIVE_INFINITY : (heads[String(pr.number)]?.at ?? Number.POSITIVE_INFINITY));
  const meta = new Map<number, PrMeta>();
  const prs: PrState[] = [];
  const commits: ReadWorldResult['grokCommits'] = [];
  // Readiness returns on non-base, draft and hold before it reads checks. Batch members stay included: an active batch still needs the head's checks.
  const eligiblePrs = raws.prs.filter((raw) => batchPrs.has(raw.number) ||
    ((raw.baseRefName === undefined || raw.baseRefName === policy.base) && !raw.isDraft && !raw.labels.nodes.some((l) => l?.name === policy.labels.hold)));
  await completeAllContexts(client, repo, eligiblePrs);
  const provenance = new LabelProvenance({ client, api, policy, memory, prior: opts.cursor.heads, heads, eligible: eligiblePrs });
  for (const raw of raws.prs) {
    raw.comments = { nodes: [...read.fill(raw.number, raw.comments.nodes)] }; // a null the REST read accounts for blocks no approval (#13768 review)
    const state = toPrState(raw, seenAt(raw));
    if (read.capped.has(raw.number) || raws.headConflict.has(raw.number) || raws.holdLabelConflict.has(raw.number)) state.readIncomplete = true;
    provenance.admit(raw, state); // GraphQL or cached verdict; a truncated history waits for `resolve` below
    // REST adds to the GraphQL paths and never replaces them: a truncated REST list must not drop a workflow path GraphQL read (#13704 review).
    if (raw.files.pageInfo.hasNextPage) state.changesFiles = [...new Set([...state.changesFiles, ...(await listFiles(client, api, raw.number))])];
    if (state.headRepoIsFork) state.forkWorkflowsApproved = await forkRunsApproved(client, api, state.headSha);
    prs.push(state);
    meta.set(raw.number, { title: raw.title, body: raw.body, author: raw.author?.login ?? null });
    for (const c of state.grokCommits ?? []) commits.push({ pr: raw.number, sha: c.sha, run: c.grokRun });
  }
  const waits = (n: number) => readInPart(prs.find((x) => x.number === n), n, { prsIncomplete: raws.incomplete, closedPrs: raws.closed });
  const held: PendingCommand[] = [];
  const expired: ExpiredCommand[] = [];
  const retired: number[] = [];
  const unverifiedAuthors = new Map<number, Set<string>>();
  // HTTP Date truncates sub-seconds down (true GitHub time <= serverNow + 1s), so lower-bounding skew keeps safeguard checks fail-closed (#13786).
  const skewMs = raws.serverNow !== null ? now - (raws.serverNow + 1_000) : 0;
  const commands = await collectCommands(
    client, api, read, cursor, new Map(raws.prs.map((pr) => [pr.number, pr])), seenAt, waits, held, ask, commentNow, expired,
    memory, new Map(prs.map((p) => [p.number, p])), policy.labels.hold, skewMs, policy.controlIssue, retired, unverifiedAuthors, raws.holdInfo,
  );
  // Resolve workflow approvals after `collectCommands` so expiring/unverified/conflicted approvals cannot authorize (#13786).
  const expiredThisTick = new Set(expired.map((c) => c.commentId));
  const unverified = new Set([...unverifiedAuthors.keys(), ...read.conflictedIds]);
  const identityAuthors = new Map<number, ReadonlySet<string>>(read.approvalConflictAuthors);
  for (const [id, authors] of unverifiedAuthors) identityAuthors.set(id, new Set([...(identityAuthors.get(id) ?? []), ...authors]));
  const identityUnverified = new Set(identityAuthors.keys());
  for (let i = 0; i < raws.prs.length; i++) {
    const raw = raws.prs[i];
    if (raws.headConflict.has(raw.number)) {
      prs[i].workflowApproval = null; prs[i].approvalUnread = true; keepAnchor.add(raw.number); continue;
    }
    if (await resolveWorkflowApproval(raw, prs[i], policy, seenAt(raw), ask, {
      ranges: opts.cursor.evictedIds, floor: opts.cursor.discardedFloor, thisTick: expiredThisTick, unverified, identityUnverified, identityAuthors, approvalUnverified: read.approvalConflictedIds,
    })) keepAnchor.add(raw.number);
  }
  const staging = stagingPrefix(policy.queueRef.prefix);
  const queueRefs = [...(await listQueueRefs(client, api, policy.queueRef.prefix)), ...(staging ? await listQueueRefs(client, api, staging) : [])];
  const switches = await readSwitches(client, api, policy); // before the runs, whose reads stop at a floor that leaves the action reserve
  const runs = await readRuns(client, api, memory, policy.queueRef.requiredChecks, policy.queueRef.failFastJobs);
  await provenance.resolve(); // optional REST label events, after the essential reads and above the action reserve

  await bindFirstWorkflowApprovals(client, api, policy, raws.prs, prs, commands, opts.cursor.heads);
  const compare = workflowComparisonBudget(client, api);
  for (const pr of prs) {
    const key = String(pr.number);
    const prior = opts.cursor.heads?.[key]?.workflowApproval;
    // A null comment may hide the approval: keep its anchor for the next read, approve nothing now (#13724 review).
    const approval = pr.approvalUnread || keepAnchor.has(pr.number) ? prior : await carryWorkflowApproval(compare, pr, policy, prior);
    if (approval) heads[key].workflowApproval = approval;
  }
  await completeReviewThreads(client, repo, eligiblePrs, prs, policy, { baseSha: base.sha, prior: opts.cursor.heads, heads, now });
  const world: World = { now, base: { ref: 'main', ...base }, policy, switches, prs, ...(raws.incomplete ? { prsIncomplete: true, closedPrs: raws.closed } : {}), queueRefs, runs, commands, memory };
  const unreadTarget = raws.incomplete || (policy.controlIssue > 0 && !raws.windows.some((w) => w.target === 'control'));
  const floors = boundFloors(cursor.floors, read, floorOf, raws.incomplete, commentNow);
  const labelsComplete = new Set(raws.prs.filter((p) => !raws.labelsIncomplete.has(p.number)).map((p) => p.number));
  return { world, meta, grokCommits: commits, requests: client.stats.sent - before, heads, held, expired, retired, floors, labelsComplete, holdInfo: raws.holdInfo, since: effectiveSince, readAt: unreadTarget ? cursor.readAt : Math.max(cursor.readAt ?? cursor.since, commentNow - READ_SKEW_MS) };
}

async function readBase(client: GitHubClient, api: string): Promise<{ sha: string; tree: string }> {
  const ref = await client.get<{ object: { sha: string } }>(`${api}/git/ref/heads/main`);
  const commit = await client.get<{ tree: { sha: string } }>(`${api}/git/commits/${ref.data.object.sha}`);
  return { sha: ref.data.object.sha, tree: commit.data.tree.sha };
}

async function readPolicy(client: GitHubClient, api: string, sha: string): Promise<QueuePolicy> {
  let text: string;
  try {
    const res = await client.get<unknown>(`${api}/contents/${POLICY_PATH}`, { query: { ref: sha }, accept: RAW_ACCEPT });
    text = typeof res.data === 'string' ? res.data : '';
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) {
      throw new PolicyUnavailableError(`${POLICY_PATH} does not exist at ${sha.slice(0, 7)}`);
    }
    throw error;
  }
  try {
    return parsePolicy(text);
  } catch (error) {
    throw new PolicyUnavailableError(`${POLICY_PATH} at ${sha.slice(0, 7)} is invalid: ${(error as Error).message}`);
  }
}

interface QueriedPrs {
  prs: RawPr[];
  incomplete: boolean; // a PR node came back null
  closed: number[]; // batch PRs whose alias read as closed or merged
  windows: CommentWindow[]; // the comment windows read, a PR's once per copy
  serverNow: Millis | null; // earliest GitHub HTTP Date across GraphQL pages
  observedAt: Map<number, Millis>; // conservative head-observation time per PR (page Date + 1s)
  labelsIncomplete: Set<number>; // PRs whose labels connection had a null or hit the 50-label page cap
  holdInfo: Map<number, HoldLabelInfo>; // merged hold-label continuity across every PR copy
  headConflict: Set<number>; // PRs whose duplicate copies disagreed on headRefOid
  holdLabelConflict: Set<number>; // PRs whose duplicate copies disagreed on hold-label presence
}

async function queryPrs(client: GitHubClient, repo: RepoRef, policy: QueuePolicy, batchPrs: number[], opts: ReadWorldOptions): Promise<QueriedPrs> {
  const pageSize = opts.pageSize ?? 5;
  const maxPages = opts.maxPages ?? Math.ceil(200 / pageSize);
  const byNumber = new Map<number, RawPr>();
  const tracker = new PrCopyTracker();
  const windows: CommentWindow[] = [];
  let after: string | null = null;
  let incomplete = false;
  let serverNow: Millis | null = null;
  const closed: number[] = [];
  for (let page = 0; page < maxPages; page++) {
    const query = buildWorldQuery({ labels: policy.labels.queue, extraPrs: page === 0 ? batchPrs : [], controlIssue: policy.controlIssue, firstPage: page === 0, pageSize });
    const pageRes: { data: RawWorldPage; date: number | null } = await client.graphqlWithDate<RawWorldPage>(query, { owner: repo.owner, name: repo.repo, after });
    if (pageRes.date !== null) serverNow = serverNow === null ? pageRes.date : Math.min(serverNow, pageRes.date);
    const r = pageRes.data.repository;
    if (!r) throw new Error(`repository ${repo.owner}/${repo.repo} not visible to the queue bot`);
    const found = r.pullRequests.nodes.filter((pr): pr is RawPr => pr !== null);
    if (found.length < r.pullRequests.nodes.length) incomplete = true;
    if (page === 0) {
      for (const n of batchPrs) {
        const extra = r[`pr${n}`];
        if (extra?.state === 'OPEN') found.push(extra); else if (extra) closed.push(n); else if (extra === null) incomplete = true;
      }
      if (r.control) windows.push({ target: 'control', nodes: r.control.comments.nodes });
    }
    for (const pr of found) {
      addPrNode(byNumber, pr);
      tracker.record(pr, policy.labels.hold, opts.botLogin, pageRes.date);
      windows.push({ target: pr.number, nodes: pr.comments.nodes });
    }
    if (!r.pullRequests.pageInfo.hasNextPage) break;
    after = r.pullRequests.pageInfo.endCursor;
  }
  const { observedAt, labelsIncomplete, holdInfo, headConflict, holdLabelConflict } = tracker;
  return { prs: [...byNumber.values()].sort((a, b) => a.number - b.number), incomplete, closed, windows, serverNow, observedAt, labelsIncomplete, holdInfo, headConflict, holdLabelConflict };
}

/** Extra pages of check contexts read per PR head (100 each); ifc-lite heads carry 120-180. */
export const MAX_CONTEXT_PAGES = 4;

/** Matches `CONTEXTS_BATCH_SIZE` in read-world-query.ts. One head still uses `QueueContexts`. */
const CONTEXTS_BATCH_SIZE = 10;

interface PendingContexts {
  oid: string;
  after: string;
  contexts: RawContexts;
}

/** Appends check contexts past 100 in batched GraphQL calls (up to `MAX_CONTEXT_PAGES`; missing pages fail closed). */
async function completeAllContexts(client: GitHubClient, repo: RepoRef, prs: readonly RawPr[]): Promise<void> {
  let active = pendingContexts(prs);
  for (let page = 0; page < MAX_CONTEXT_PAGES && active.length > 0; page++) {
    const nextActive: PendingContexts[] = [];
    for (let start = 0; start < active.length; start += CONTEXTS_BATCH_SIZE) {
      const chunk = active.slice(start, start + CONTEXTS_BATCH_SIZE);
      if (chunk.length === 1) {
        const item = chunk[0];
        const data = await client.graphql<RawContextsPage>(CONTEXTS_PAGE_QUERY, { owner: repo.owner, name: repo.repo, oid: item.oid, after: item.after });
        absorbContexts(item, data.repository?.object?.statusCheckRollup?.contexts, nextActive);
      } else {
        const variables: Record<string, unknown> = { owner: repo.owner, name: repo.repo };
        chunk.forEach((item, i) => {
          variables[`oid${i}`] = item.oid;
          variables[`after${i}`] = item.after;
        });
        const data = await client.graphql<RawContextsBatchPage>(buildContextsBatchQuery(chunk.length), variables);
        chunk.forEach((item, i) => absorbContexts(item, data.repository?.[`c${i}`]?.statusCheckRollup?.contexts, nextActive));
      }
    }
    active = nextActive;
  }
}

function pendingContexts(prs: readonly RawPr[]): PendingContexts[] {
  const out: PendingContexts[] = [];
  for (const raw of prs) {
    const commit = raw.head.nodes[0]?.commit;
    const contexts = commit?.statusCheckRollup?.contexts;
    const after = contexts?.pageInfo?.endCursor;
    if (!commit || !contexts || commit.oid !== raw.headRefOid || !contexts.pageInfo?.hasNextPage || !after) continue;
    out.push({ oid: commit.oid, after, contexts });
  }
  return out;
}

/** Merges one follow-up page. A missing page leaves `pageInfo` unchanged so the head stays fail-closed and drops out of the next round. */
function absorbContexts(item: PendingContexts, more: RawContexts | undefined, next: PendingContexts[]): void {
  if (!more) return;
  item.contexts.nodes.push(...more.nodes);
  item.contexts.pageInfo = more.pageInfo ?? { hasNextPage: false, endCursor: null };
  if (item.contexts.pageInfo.hasNextPage && item.contexts.pageInfo.endCursor) {
    item.after = item.contexts.pageInfo.endCursor;
    next.push(item);
  }
}

async function listFiles(client: GitHubClient, api: string, pr: number): Promise<string[]> {
  const files = await client.paginate<{ filename: string }>(`${api}/pulls/${pr}/files`, {}, 30);
  return files.map((f) => f.filename);
}

/** Label toggles and edits add runs at one head. A head with more runs than this holds: an unread run may await approval. */
const FORK_RUN_PAGES = 3;

/**
 * Fork PRs: approved when Actions ran at the head and each workflow has a run past approval. Per workflow, because
 * a queue label spawns `labeled` runs that await approval again on an already approved head (#12995). Unreadable is not approved.
 */
async function forkRunsApproved(client: GitHubClient, api: string, headSha: string): Promise<boolean> {
  try {
    const pages = await client.paginatePages<{ total_count?: number; workflow_runs: Array<{ workflow_id: number; conclusion: string | null }> }>(
      `${api}/actions/runs`,
      { query: { head_sha: headSha, event: 'pull_request', exclude_pull_requests: true } },
      FORK_RUN_PAGES,
    );
    const runs = pages.flatMap((p) => p.workflow_runs);
    if (runs.length < (pages[0]?.total_count ?? 0)) return false;
    const approved = new Set(runs.filter((r) => r.conclusion !== 'action_required').map((r) => r.workflow_id));
    return runs.length > 0 && runs.every((r) => approved.has(r.workflow_id));
  } catch (error) {
    if (error instanceof RateLimitError || error instanceof BudgetExceededError) throw error;
    /* swallow-ok: an unreadable run list holds the fork PR, which is the safe answer */
    return false;
  }
}

async function listQueueRefs(client: GitHubClient, api: string, prefix: string): Promise<World['queueRefs']> {
  const refs = await client.paginate<{ ref: string; object: { sha: string } }>(`${api}/git/matching-refs/heads/${prefix}`, {}, 5);
  return refs.map((r) => ({ name: r.ref.replace(/^refs\/heads\//, ''), sha: r.object.sha }));
}

async function readVariable(client: GitHubClient, api: string, name: string): Promise<string | null> {
  try {
    const res = await client.get<{ value: string }>(`${api}/actions/variables/${name}`);
    return typeof res.data.value === 'string' ? res.data.value.trim().toLowerCase() : null;
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) return null;
    throw error;
  }
}

async function readSwitches(client: GitHubClient, api: string, policy: QueuePolicy): Promise<World['switches']> {
  const queue = await readVariable(client, api, 'QUEUE_ENABLED');
  let kill: string | null = null;
  try {
    kill = await readVariable(client, api, 'GROK_BOT_KILL_SWITCH');
  } catch {
    // Fail closed for Grok: an unreadable kill switch stays unknown (treated as on).
    kill = null;
  }
  let grokKill: World['switches']['grokKill'] = kill === 'off' ? 'off' : kill === 'on' ? 'on' : 'unknown';
  if (grokKill === 'off') {
    try {
      const halted = await client.get<unknown[]>(`${api}/issues`, { query: { labels: policy.labels.halt, state: 'open', per_page: 1 } });
      if (!Array.isArray(halted.data)) grokKill = 'unknown';
      else if (halted.data.length > 0) grokKill = 'on';
    } catch {
      grokKill = 'unknown';
    }
  }
  return { queueEnabled: queue === 'true', grokKill };
}
