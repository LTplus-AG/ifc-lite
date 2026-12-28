/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Actions runs and jobs for each batch tip under test (`readWorld`, request plan step 3). */

import { DEPENDENCY_GATE } from '../core/classify.js';
import { rerunsInFlight } from '../core/memory.js';
import { jobNameMatches } from '../core/glob.js';
import { latestJobs } from '../core/plan-batches.js';
import type { DoMemory, JobState, RunState, RunStatus } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { GitHubApiError, GitHubTransportError } from './errors.js';
import { readJobLog, type JobLogResult } from './job-logs.js';
import { QUEUE_ACTION_REQUEST_RESERVE } from './workflow-approval.js';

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
/**
 * Whether a listing or job page (every resend, plus the MAX_EXCERPTS log reads held back) fits above
 * the action reserve. Below it, runs go unread and count as pending, so the tick still plans (#13654).
 */
const canReadPage = (client: GitHubClient): boolean =>
  client.remainingBudget >= QUEUE_ACTION_REQUEST_RESERVE + client.maxSendsPerGet + MAX_EXCERPTS;

const FAILED = new Set(['failure', 'timed_out']);

/**
 * Rethrows unless GitHub is unavailable: a 5xx or no answer from the GET after its retries, or from the
 * unretried token mint. That read degrades instead of aborting the tick (#13701); any 4xx still aborts.
 */
function degradeOrThrow(error: unknown, what: string): void {
  if (!(error instanceof GitHubTransportError || (error instanceof GitHubApiError && error.status >= 500))) throw error;
  console.warn(`queue-bot: ${what} unreadable this tick: ${error.message}`);
}

// #15101: Actions reports a job limit as cancellation, even when an
// always() upload then fails. A step timeout or generic cancellation is
// insufficient. Only the job-level Checks annotation establishes the limit.
interface Annotation {
  path: string;
  annotation_level: string;
  message: string;
}

async function readCancellation(client: GitHubClient, api: string, raw: RawJob, job: JobState): Promise<void> {
  const cancelled = raw.steps?.findIndex((s) => s.conclusion === 'cancelled') ?? -1;
  const failed = raw.steps?.findIndex((s) => s.conclusion === 'failure') ?? -1;
  if (cancelled >= 0 && failed >= 0) {
    if (failed < cancelled) {
      job.failedBeforeCancellation = true;
      return;
    }
    delete job.failedStep; // Only cleanup after a known cancellation.
  }
  if (raw.id === undefined || !canReadPage(client)) return;
  try {
    // No resends. Leave all three log reads and the mutation reserve intact.
    const pagesLeft = client.remainingBudget - QUEUE_ACTION_REQUEST_RESERVE - MAX_EXCERPTS;
    const { pages } = await client.paginateChecked<Annotation[]>(
      `${api}/check-runs/${raw.id}/annotations`, { retry: false }, Math.min(3, pagesLeft),
    );
    if (pages.flat().some((a) => a?.path === '.github' && a.annotation_level === 'failure' &&
        /^The job has exceeded the maximum execution time of (?:\d+h)?(?:\d+m)?\d+s\.?$/.test(a.message))) {
      job.conclusion = 'timed_out';
    }
  } catch (error) {
    // Rate and budget errors stop the tick, as for job logs.
    if (!(error instanceof GitHubApiError || error instanceof GitHubTransportError)) throw error;
    console.warn(`queue-bot: cannot read cancellation annotations for job ${raw.id}: ${error.message}`);
  }
}

/**
 * Runs and jobs for each batch tip under test, with a log excerpt for the
 * first few failed jobs. Bottom-batch failed required jobs get excerpts first,
 * followed by the bottom batch's unchecked failed fail-fast jobs (`failFast`,
 * policy `queue_ref.fail_fast_jobs`), then upper stacked batches' failed
 * required and fail-fast jobs, other failed jobs, and finally already-checked
 * non-ejecting fail-fast jobs. `classify()` decides the failure policy from
 * them, and any other job's log is only context.
 */
export async function readRuns(
  client: GitHubClient,
  api: string,
  memory: DoMemory,
  required: readonly string[],
  failFast: readonly string[] = [],
): Promise<RunState[]> {
  const out: Array<{ run: RunState; raws: readonly RawJob[]; bottom: boolean }> = [];
  let budgetLow = false;
  for (let bi = 0; bi < memory.batches.length; bi++) {
    const b = memory.batches[bi];
    if (b.status !== 'testing' || b.refSha === null) continue;
    // A tip whose runs are not listed reads as unreadable. Batches can share a SHA (an upper batch whose
    // merges were all no-ops), so another tip's listing must not stand in for its runs (#13708 review).
    const unlisted = { run: { runId: 0, headSha: b.refSha, ref: b.ref, attempt: 1, status: 'in_progress' as const, jobs: [], unreadable: true as const }, raws: [], bottom: bi === 0 };
    if (!budgetLow && !canReadPage(client)) {
      console.warn(`queue-bot: request budget low (${client.remainingBudget} left); runs from ${b.ref} on are not read this tick`);
      budgetLow = true;
    }
    if (budgetLow) {
      out.push(unlisted);
      continue;
    }
    let runs: RawRun[];
    try {
      runs = (await client.get<{ workflow_runs: RawRun[] }>(`${api}/actions/runs`, { query: { head_sha: b.refSha, per_page: 50 } })).data.workflow_runs;
    } catch (error) {
      degradeOrThrow(error, `runs of ${b.ref}`);
      out.push(unlisted);
      continue;
    }
    for (const run of runs) {
      if (run.head_branch !== null && run.head_branch !== b.ref) continue;
      const attempt = run.run_attempt ?? 1;
      const raws = await readJobs(client, api, run.id, attempt);
      out.push({
        run: {
          runId: run.id,
          headSha: run.head_sha,
          ref: run.head_branch ?? b.ref,
          attempt,
          // A run whose job list could not be read in full is not evaluated: still running, no jobs.
          status: raws === null ? 'in_progress' : runStatus(run.status),
          jobs: (raws ?? []).map(toJob),
          ...(raws === null ? { unreadable: true as const } : {}),
        },
        raws: raws ?? [],
        bottom: bi === 0,
      });
    }
  }
  const checked = new Map<string, Set<string>>();
  const inFlight = new Set(memory.batches.flatMap((b) => [...rerunsInFlight(b)]));
  for (const b of memory.batches) {
    for (const [rk, names] of Object.entries(b.earlyChecked ?? {})) {
      let set = checked.get(rk);
      if (!set) {
        set = new Set<string>();
        checked.set(rk, set);
      }
      for (const n of names) set.add(n);
    }
  }
  const runsBySha = new Map<string, RunState[]>();
  for (const o of out) {
    let list = runsBySha.get(o.run.headSha);
    if (!list) {
      list = [];
      runsBySha.set(o.run.headSha, list);
    }
    list.push(o.run);
  }
  const latestBySha = new Map<string, Map<string, { runId: number; attempt: number }>>();
  for (const [sha, runsForSha] of runsBySha) {
    const latest = new Map<string, { runId: number; attempt: number }>();
    for (const [name, hit] of latestJobs(sha, runsForSha)) {
      latest.set(name, { runId: hit.run.runId, attempt: hit.run.attempt });
    }
    latestBySha.set(sha, latest);
  }
  // Bottom-batch latest required (0) and active latest unchecked fail-fast (1) outrank upper
  // stacked batches (2/3), completed or superseded/other failures (4), and active non-ejecting
  // fail-fast jobs already checked in an earlier tick (5).
  const rank = (run: RunState, bottom: boolean, name: string): number => {
    const latest = latestBySha.get(run.headSha)?.get(name);
    const isLatest = latest?.runId === run.runId && latest?.attempt === run.attempt;
    if (!isLatest) return 4;
    if (required.includes(name)) return bottom ? 0 : 2;
    if (jobNameMatches(name, failFast)) {
      if (run.status === 'completed') return 4;
      if (checked.get(`${run.runId}#${run.attempt}`)?.has(name)) return 5;
      return bottom ? 1 : 3;
    }
    return 4;
  };
  // A gated dependency belongs to the gate's workflow, even when another
  // workflow has a newer job with the same name. Skip attempts already rerun.
  for (const { run, raws } of out) {
    if (inFlight.has(`${run.runId}#${run.attempt}`)) continue;
    const latest = latestBySha.get(run.headSha);
    const owns = (name: string) => {
      const hit = latest?.get(name);
      return hit?.runId === run.runId && hit.attempt === run.attempt;
    };
    for (const [i, job] of run.jobs.entries()) {
      if (job.conclusion !== 'cancelled') continue;
      const direct = required.includes(job.name) && owns(job.name);
      const gated = jobNameMatches(job.name, failFast) && (owns(DEPENDENCY_GATE) || (run.status !== 'completed' && owns(job.name)));
      if (direct || gated) await readCancellation(client, api, raws[i], job);
    }
  }
  // No budget check: every page read held back MAX_EXCERPTS requests, and a log read costs one (#13701).
  await addExcerpts(out, rank, (id) => readJobLog(client, api, id));
  return out.map((o) => o.run);
}

/**
 * Jobs per page. GitHub answered 502 on every try for an 88-job attempt at `per_page=100`,
 * while 30 per page read it; 30 is also GitHub's own default.
 */
const JOB_PAGE_SIZE = 30;
/**
 * Job pages read per run: 510 jobs at most (509 when GitHub leaves out `total_count`, since a
 * full last page then needs an empty page after it). Each run on a batch tip pays its own
 * pages; queue refs start one run today (Test, about 90 jobs: 3 pages), so at `parallel: 4`
 * the job reads cost 12 requests a tick, and at most 68 (twice that when every list moves
 * mid-read and `readJobs` reads it again).
 */
export const MAX_JOB_PAGES = 17;

/**
 * Every job of the run attempt the listing reported, or null when the list could not be read
 * in full: a required job (or its red duplicate) past the pages read would
 * otherwise be missing or hidden behind a green one. `total_count`, when GitHub sends it,
 * decides completeness and must match the jobs read exactly; only without it does a short
 * page end the list.
 */
async function readJobs(client: GitHubClient, api: string, runId: number, attempt: number): Promise<RawJob[] | null> {
  // A list that moved mid-read (a running attempt still creating jobs) is read once more before giving up.
  try {
    for (let pass = 0; pass < 2; pass++) {
      const jobs = await readJobPages(client, api, runId, attempt);
      if (jobs !== 'moved') return jobs;
    }
  } catch (error) {
    degradeOrThrow(error, `run ${runId} jobs`);
  }
  return null;
}

/** One pass over the attempt's job pages: `readJobs`'s result, or `moved` when the list changed between page reads. */
async function readJobPages(client: GitHubClient, api: string, runId: number, attempt: number): Promise<RawJob[] | null | 'moved'> {
  const jobs: RawJob[] = [];
  const ids = new Set<number>();
  let firstTotal: number | undefined;
  for (let page = 1; page <= MAX_JOB_PAGES; page++) {
    if (!canReadPage(client)) {
      console.warn(`queue-bot: request budget low (${client.remainingBudget} left); run ${runId} jobs not read in full this tick`);
      return null;
    }
    // The attempt's own endpoint, not `filter: latest`: a rerun starting between two
    // page reads would otherwise mix two attempts' jobs in one list.
    const res = await client.get<{ total_count?: number; jobs: RawJob[] }>(`${api}/actions/runs/${runId}/attempts/${attempt}/jobs`, {
      query: { per_page: JOB_PAGE_SIZE, page },
    });
    for (const job of res.data.jobs) {
      // A job seen on an earlier page: the list reordered between page reads, and the job it displaced is missing.
      if (job.id !== undefined) {
        if (ids.has(job.id)) return 'moved';
        ids.add(job.id);
      }
      jobs.push(job);
    }
    const total = res.data.total_count;
    // A job added or dropped between page reads shifts every later page: the pages no longer line up.
    if (page === 1) firstTotal = total;
    else if (total !== firstTotal) return 'moved';
    const short = res.data.jobs.length < JOB_PAGE_SIZE;
    if (total === undefined) {
      if (short) return jobs;
    } else if (jobs.length >= total) {
      // Only an exact match is complete. More jobs than the total means the count lags a list
      // that is still growing; a total that is not a count (null, say) never matches either.
      return jobs.length === total ? jobs : 'moved';
    }
    // A short page while jobs remain, or more jobs than the pages can hold: reading on cannot complete it.
    if (short || (total !== undefined && total > JOB_PAGE_SIZE * MAX_JOB_PAGES)) return null;
  }
  return null;
}

/**
 * Spends the tick's `MAX_EXCERPTS` log reads on failed jobs across every run read, lowest
 * `rank` first, then in run and job order. Ranking bottom-batch required and unchecked
 * fail-fast jobs ahead of upper stacked batches and advisory failures keeps an upper
 * batch or earlier advisory failure from starving the bottom batch (the only batch that
 * can fail fast). A failed job without an excerpt records why (`logError`), so the
 * classifier and the audit trail can tell "no log" from "log said nothing".
 */
async function addExcerpts(
  runs: ReadonlyArray<{ run: RunState; raws: readonly RawJob[]; bottom: boolean }>,
  rank: (run: RunState, bottom: boolean, name: string) => number,
  read: (jobId: number) => Promise<JobLogResult>,
): Promise<void> {
  const failed = runs.flatMap(({ run, raws, bottom }, r) =>
    raws
      .map((raw, i) => ({ raw, run, bottom, job: run.jobs[i], order: r * 1_000_000 + i }))
      .filter(({ raw }) => raw.id !== undefined && raw.conclusion !== null && FAILED.has(raw.conclusion)),
  );
  failed.sort((a, b) => rank(a.run, a.bottom, a.raw.name) - rank(b.run, b.bottom, b.raw.name) || a.order - b.order);
  let excerpts = 0;
  for (const { raw, job } of failed) {
    if (excerpts >= MAX_EXCERPTS || raw.id === undefined) {
      job.logError = { stage: 'not-read', status: null };
      continue;
    }
    excerpts++;
    const log = await read(raw.id);
    if (log.ok) {
      job.logExcerpt = log.excerpt;
      if (log.marker !== null) job.logMarker = log.marker;
    } else {
      job.logError = { stage: log.stage, status: log.status, detail: log.detail };
    }
  }
}
