/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Builds one tick's `World` from GitHub (build plan D-2).
 *
 * Request plan for a quiet repo (about 9 requests, most of them conditional
 * GETs that answer 304 between ticks):
 *   1. `main` ref, then its commit (tree), then `.github/queue-bot.yml` at
 *      that exact sha. The policy names the queue labels the query needs.
 *   2. One GraphQL query per page of labelled open PRs: head, fork flag,
 *      draft, labels, mergeability, check contexts, review threads, files,
 *      recent commits (for `Grok-Bot-Run:` trailers) and recent comments.
 *      Page one also fetches batch PRs by number and the control issue.
 *   3. REST: queue refs, Actions runs and jobs for each batch under test.
 *   4. Switches: `QUEUE_ENABLED`, `GROK_BOT_KILL_SWITCH` and any open
 *      `grok-bot:halt` item.
 * Rare extras: write-permission checks for new `/queue` authors, run
 * approval for fork PRs, the REST file list when GraphQL truncated it.
 *
 * Switches fail safe: an unreadable `QUEUE_ENABLED` is report-only, an
 * unreadable kill switch or halt listing is `unknown` (the core treats that
 * as on). A missing or invalid policy throws: no tick runs without policy.
 */

import { stagingPrefix } from '../core/plan.js';
import { parsePolicy } from '../core/policy.js';
import type { Command, DoMemory, JobState, Millis, PrState, QueuePolicy, RunState, RunStatus, World } from '../core/world.js';
import type { GitHubClient } from './client.js';
import type { RepoRef } from './commit-message.js';
import { GitHubApiError } from './errors.js';
import { readJobExcerpt } from './job-logs.js';
import {
  CONTEXTS_PAGE_QUERY,
  buildWorldQuery,
  grokMarker,
  headAtComment,
  isBotComment,
  isQueueCommand,
  toPrState,
  type RawComment,
  type RawContextsPage,
  type RawPr,
  type RawWorldPage,
} from './read-world-query.js';

export const POLICY_PATH = '.github/queue-bot.yml';

/** Which `/queue` comments were already handed to a tick. */
export interface CommandCursor {
  /** Comments older than this are never commands (set at first boot: no replay of history). */
  since: Millis;
  /** Comment ids already processed at or after `since`. Bounded by the runtime. */
  seen: number[];
  /**
   * When the reader first saw each read PR at its current head. An approval
   * comment binds to a head only when written after this (`headAtComment`).
   * Rebuilt each read from the PRs read; optional for older stored cursors.
   */
  heads?: Record<string, { sha: string; at: Millis }>;
}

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
  heads?: Record<string, { sha: string; at: Millis }>;
}

export class PolicyUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyUnavailableError';
  }
}

const RAW_ACCEPT = 'application/vnd.github.raw+json';
const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

export async function readWorld(opts: ReadWorldOptions): Promise<ReadWorldResult> {
  const { client, repo, memory, now } = opts;
  const api = `/repos/${repo.owner}/${repo.repo}`;
  const before = client.stats.sent;

  const base = await readBase(client, api);
  const policy = await readPolicy(client, api, base.sha);

  const batchPrs = new Set<number>();
  for (const b of memory.batches) for (const e of b.entries) if (!e.merged) batchPrs.add(e.pr);

  const raws = await queryPrs(client, repo, policy, [...batchPrs], opts);
  const heads: ReadWorldResult['heads'] = {};
  for (const raw of raws.prs) {
    const prior = opts.cursor.heads?.[String(raw.number)];
    heads[String(raw.number)] = prior?.sha === raw.headRefOid ? prior : { sha: raw.headRefOid, at: now };
  }
  const seenAt = (pr: RawPr): Millis => heads[String(pr.number)]?.at ?? Number.POSITIVE_INFINITY;
  const meta = new Map<number, PrMeta>();
  const prs: PrState[] = [];
  const commits: ReadWorldResult['grokCommits'] = [];
  for (const raw of raws.prs) {
    await completeContexts(client, repo, raw);
    const state = toPrState(raw, seenAt(raw));
    if (raw.files.pageInfo.hasNextPage) state.changesFiles = await listFiles(client, api, raw.number);
    if (state.headRepoIsFork) state.forkWorkflowsApproved = await forkRunsApproved(client, api, state.headSha);
    prs.push(state);
    meta.set(raw.number, { title: raw.title, body: raw.body, author: raw.author?.login ?? null });
    for (const c of state.grokCommits ?? []) commits.push({ pr: raw.number, sha: c.sha, run: c.grokRun });
  }

  const commands = await collectCommands(client, api, raws, opts.cursor, seenAt);
  const staging = stagingPrefix(policy.queueRef.prefix);
  const queueRefs = [
    ...(await listQueueRefs(client, api, policy.queueRef.prefix)),
    ...(staging ? await listQueueRefs(client, api, staging) : []),
  ];
  const runs = await readRuns(client, api, memory, policy.queueRef.requiredChecks);
  const switches = await readSwitches(client, api, policy);

  const world: World = { now, base: { ref: 'main', ...base }, policy, switches, prs, queueRefs, runs, commands, memory };
  return { world, meta, grokCommits: commits, requests: client.stats.sent - before, heads };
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
  /** Every comment on the queried PRs, with its target (and the PR, for the head it was made on). */
  comments: Array<{ target: number | 'control'; comment: RawComment; pr: RawPr | null }>;
}

async function queryPrs(client: GitHubClient, repo: RepoRef, policy: QueuePolicy, batchPrs: number[], opts: ReadWorldOptions): Promise<QueriedPrs> {
  const pageSize = opts.pageSize ?? 25;
  const maxPages = opts.maxPages ?? 8;
  const byNumber = new Map<number, RawPr>();
  const comments: QueriedPrs['comments'] = [];
  let after: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const query = buildWorldQuery({ labels: policy.labels.queue, extraPrs: page === 0 ? batchPrs : [], controlIssue: policy.controlIssue, firstPage: page === 0, pageSize });
    const data: RawWorldPage = await client.graphql<RawWorldPage>(query, { owner: repo.owner, name: repo.repo, after });
    const r = data.repository;
    if (!r) throw new Error(`repository ${repo.owner}/${repo.repo} not visible to the queue bot`);
    const found: RawPr[] = [...r.pullRequests.nodes];
    if (page === 0) {
      for (const n of batchPrs) {
        const extra = r[`pr${n}`];
        if (extra && extra.state === 'OPEN') found.push(extra);
      }
      for (const c of r.control?.comments.nodes ?? []) comments.push({ target: 'control', comment: c, pr: null });
    }
    for (const pr of found) {
      if (byNumber.has(pr.number)) continue;
      byNumber.set(pr.number, pr);
      for (const c of pr.comments.nodes) comments.push({ target: pr.number, comment: c, pr });
    }
    if (!r.pullRequests.pageInfo.hasNextPage) break;
    after = r.pullRequests.pageInfo.endCursor;
  }
  return { prs: [...byNumber.values()].sort((a, b) => a.number - b.number), comments };
}

/** Extra pages of check contexts read per PR head (100 each); ifc-lite heads carry 120-180. */
export const MAX_CONTEXT_PAGES = 4;

/**
 * Appends the check contexts beyond the first 100 to the head commit of `raw`,
 * so `Review posted`, `PR review signal` or a failing duplicate past the first
 * page is not missed. Stops after `MAX_CONTEXT_PAGES`; a check never read
 * stays missing, which readiness treats as not reported (fail closed).
 */
async function completeContexts(client: GitHubClient, repo: RepoRef, raw: RawPr): Promise<void> {
  const commit = raw.head.nodes[0]?.commit;
  const contexts = commit?.statusCheckRollup?.contexts;
  if (!commit || !contexts || commit.oid !== raw.headRefOid) return;
  let info = contexts.pageInfo;
  for (let page = 0; page < MAX_CONTEXT_PAGES && info?.hasNextPage && info.endCursor; page++) {
    const data: RawContextsPage = await client.graphql<RawContextsPage>(CONTEXTS_PAGE_QUERY, { owner: repo.owner, name: repo.repo, oid: commit.oid, after: info.endCursor });
    const more = data.repository?.object?.statusCheckRollup?.contexts;
    if (!more) break;
    contexts.nodes.push(...more.nodes);
    info = more.pageInfo;
  }
  contexts.pageInfo = info ?? { hasNextPage: false, endCursor: null };
}

async function listFiles(client: GitHubClient, api: string, pr: number): Promise<string[]> {
  const files = await client.paginate<{ filename: string }>(`${api}/pulls/${pr}/files`, {}, 30);
  return files.map((f) => f.filename);
}

/** Fork PRs: approved when Actions ran at the head and no run awaits approval. Unreadable is not approved. */
async function forkRunsApproved(client: GitHubClient, api: string, headSha: string): Promise<boolean> {
  try {
    const res = await client.get<{ workflow_runs: Array<{ conclusion: string | null }> }>(`${api}/actions/runs`, {
      query: { head_sha: headSha, event: 'pull_request', per_page: 30 },
    });
    const runs = res.data.workflow_runs;
    return runs.length > 0 && runs.every((r) => r.conclusion !== 'action_required');
  } catch {
    return false;
  }
}

async function collectCommands(client: GitHubClient, api: string, raws: QueriedPrs, cursor: CommandCursor, seenAt: (pr: RawPr) => Millis): Promise<Command[]> {
  const seen = new Set(cursor.seen);
  const permission = new Map<string, boolean>();
  const out: Command[] = [];
  for (const { target, comment, pr } of raws.comments) {
    if (comment.databaseId === null || seen.has(comment.databaseId) || isBotComment(comment)) continue;
    const createdAt = Date.parse(comment.createdAt);
    if (!Number.isFinite(createdAt) || createdAt < cursor.since || !isQueueCommand(comment.body)) continue;
    seen.add(comment.databaseId);
    const author = comment.author?.login ?? '';
    if (author && !permission.has(author)) permission.set(author, await canWrite(client, api, author));
    out.push({
      commentId: comment.databaseId,
      target,
      author,
      authorCanWrite: permission.get(author) ?? false,
      body: comment.body,
      grokRun: grokMarker(comment.body),
      createdAt,
      prHeadSha: pr ? headAtComment(pr, createdAt, seenAt(pr)) : null,
    });
  }
  return out.sort((a, b) => a.createdAt - b.createdAt || a.commentId - b.commentId);
}

async function canWrite(client: GitHubClient, api: string, login: string): Promise<boolean> {
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return false; // bots (`name[bot]`) never hold repo write through a comment
  try {
    const res = await client.get<{ permission: string }>(`${api}/collaborators/${login}/permission`);
    return WRITE_PERMISSIONS.has(res.data.permission);
  } catch {
    return false;
  }
}

async function listQueueRefs(client: GitHubClient, api: string, prefix: string): Promise<World['queueRefs']> {
  const refs = await client.paginate<{ ref: string; object: { sha: string } }>(`${api}/git/matching-refs/heads/${prefix}`, {}, 5);
  return refs.map((r) => ({ name: r.ref.replace(/^refs\/heads\//, ''), sha: r.object.sha }));
}

interface RawRun {
  id: number;
  head_sha: string;
  head_branch: string | null;
  run_attempt?: number;
  status: string | null;
}

interface RawJob {
  id?: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url?: string | null;
  steps?: Array<{ name: string; conclusion: string | null }>;
}

function runStatus(s: string | null): RunStatus {
  return s === 'completed' || s === 'in_progress' ? s : 'queued';
}

const CONCLUSIONS = new Set(['success', 'failure', 'cancelled', 'timed_out', 'skipped', 'neutral']);

function toJob(j: RawJob): JobState {
  const failedStep = j.steps?.find((s) => s.conclusion === 'failure')?.name;
  const job: JobState = {
    name: j.name,
    status: runStatus(j.status),
    conclusion: j.conclusion !== null && CONCLUSIONS.has(j.conclusion) ? (j.conclusion as JobState['conclusion']) : j.conclusion === null ? null : 'failure',
  };
  if (failedStep) job.failedStep = failedStep;
  if (j.html_url) job.url = j.html_url;
  return job;
}

/** Log excerpts fetched per tick at most: one batch fails at a time, and a log can be large. */
const MAX_EXCERPTS = 3;
const FAILED = new Set(['failure', 'timed_out']);

/**
 * Runs and jobs for each batch tip under test, with a log excerpt for the
 * first few failed jobs. Failed jobs the queue requires get excerpts first:
 * `classify()` decides the failure policy (rerun, breaker, eject) from them,
 * and a non-required job's log is only context.
 */
async function readRuns(client: GitHubClient, api: string, memory: DoMemory, required: readonly string[]): Promise<RunState[]> {
  const out: RunState[] = [];
  let excerpts = 0;
  for (const b of memory.batches) {
    if (b.status !== 'testing' || b.refSha === null) continue;
    const res = await client.get<{ workflow_runs: RawRun[] }>(`${api}/actions/runs`, { query: { head_sha: b.refSha, per_page: 50 } });
    for (const run of res.data.workflow_runs) {
      if (run.head_branch !== null && run.head_branch !== b.ref) continue;
      const jobs = await readJobs(client, api, run.id);
      out.push({
        runId: run.id,
        headSha: run.head_sha,
        ref: run.head_branch ?? b.ref,
        attempt: run.run_attempt ?? 1,
        // A run whose job list could not be read in full is not evaluated: still running, no jobs.
        status: jobs === null ? 'in_progress' : runStatus(run.status),
        jobs: await withExcerpts(jobs ?? [], required, () => excerpts < MAX_EXCERPTS, async (id) => {
          excerpts++;
          return readJobExcerpt(client, api, id);
        }),
      });
    }
  }
  return out;
}

/** Job pages read per run (100 jobs each); ifc-lite's largest workflow has about 60 jobs. */
export const MAX_JOB_PAGES = 5;

/**
 * Every job of a run's latest attempt, or null when the list could not be read
 * in full: a required job (or its red duplicate) past the pages read would
 * otherwise be missing or hidden behind a green one.
 */
async function readJobs(client: GitHubClient, api: string, runId: number): Promise<RawJob[] | null> {
  const jobs: RawJob[] = [];
  for (let page = 1; page <= MAX_JOB_PAGES; page++) {
    const res = await client.get<{ total_count?: number; jobs: RawJob[] }>(`${api}/actions/runs/${runId}/jobs`, {
      query: { filter: 'latest', per_page: 100, page },
    });
    jobs.push(...res.data.jobs);
    const total = res.data.total_count;
    if (res.data.jobs.length < 100 || (total !== undefined && jobs.length >= total)) return jobs;
  }
  return null;
}

/** Maps raw jobs in order; failed jobs get an excerpt while `canRead()` allows, required ones first. */
async function withExcerpts(
  raws: readonly RawJob[],
  required: readonly string[],
  canRead: () => boolean,
  read: (jobId: number) => Promise<string | undefined>,
): Promise<JobState[]> {
  const jobs = raws.map(toJob);
  const failed = raws
    .map((raw, i) => ({ raw, i }))
    .filter(({ raw }) => raw.id !== undefined && raw.conclusion !== null && FAILED.has(raw.conclusion));
  failed.sort((a, b) => Number(!required.includes(a.raw.name)) - Number(!required.includes(b.raw.name)) || a.i - b.i);
  for (const { raw, i } of failed) {
    if (!canRead() || raw.id === undefined) break;
    const excerpt = await read(raw.id);
    if (excerpt !== undefined) jobs[i].logExcerpt = excerpt;
  }
  return jobs;
}

async function readVariable(client: GitHubClient, api: string, name: string): Promise<string | null> {
  try {
    const res = await client.get<{ value: string }>(`${api}/actions/variables/${name}`);
    return typeof res.data.value === 'string' ? res.data.value.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

async function readSwitches(client: GitHubClient, api: string, policy: QueuePolicy): Promise<World['switches']> {
  const queue = await readVariable(client, api, 'QUEUE_ENABLED');
  const kill = await readVariable(client, api, 'GROK_BOT_KILL_SWITCH');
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
