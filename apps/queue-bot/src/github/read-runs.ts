/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Actions runs and jobs for each batch tip under test (`readWorld`, request plan step 3). */

import { jobNameMatches } from '../core/glob.js';
import type { DoMemory, JobState, RunState, RunStatus } from '../core/world.js';
import type { GitHubClient } from './client.js';
import { readJobLog, type JobLogResult } from './job-logs.js';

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
 * first few failed jobs. Failed jobs the queue requires get excerpts first,
 * then those a required aggregate gates (`failFast`, policy
 * `queue_ref.fail_fast_jobs`): `classify()` decides the failure policy
 * (rerun, breaker, eject) from them, and any other job's log is only context.
 */
export async function readRuns(
  client: GitHubClient,
  api: string,
  memory: DoMemory,
  required: readonly string[],
  failFast: readonly string[] = [],
): Promise<RunState[]> {
  const rank = (name: string): number => (required.includes(name) ? 0 : jobNameMatches(name, failFast) ? 1 : 2);
  const out: RunState[] = [];
  let excerpts = 0;
  for (const b of memory.batches) {
    if (b.status !== 'testing' || b.refSha === null) continue;
    const res = await client.get<{ workflow_runs: RawRun[] }>(`${api}/actions/runs`, { query: { head_sha: b.refSha, per_page: 50 } });
    for (const run of res.data.workflow_runs) {
      if (run.head_branch !== null && run.head_branch !== b.ref) continue;
      const attempt = run.run_attempt ?? 1;
      const jobs = await readJobs(client, api, run.id, attempt);
      out.push({
        runId: run.id,
        headSha: run.head_sha,
        ref: run.head_branch ?? b.ref,
        attempt,
        // A run whose job list could not be read in full is not evaluated: still running, no jobs.
        status: jobs === null ? 'in_progress' : runStatus(run.status),
        jobs: await withExcerpts(jobs ?? [], rank, () => excerpts < MAX_EXCERPTS, async (id) => {
          excerpts++;
          return readJobLog(client, api, id);
        }),
      });
    }
  }
  return out;
}

/** Job pages read per run (100 jobs each); ifc-lite's largest workflow has about 60 jobs. */
export const MAX_JOB_PAGES = 5;

/**
 * Every job of the run attempt the listing reported, or null when the list could not be read
 * in full: a required job (or its red duplicate) past the pages read would
 * otherwise be missing or hidden behind a green one.
 */
async function readJobs(client: GitHubClient, api: string, runId: number, attempt: number): Promise<RawJob[] | null> {
  const jobs: RawJob[] = [];
  for (let page = 1; page <= MAX_JOB_PAGES; page++) {
    // The attempt's own endpoint, not `filter: latest`: a rerun starting between two
    // page reads would otherwise mix two attempts' jobs in one list.
    const res = await client.get<{ total_count?: number; jobs: RawJob[] }>(`${api}/actions/runs/${runId}/attempts/${attempt}/jobs`, {
      query: { per_page: 100, page },
    });
    jobs.push(...res.data.jobs);
    const total = res.data.total_count;
    if (res.data.jobs.length < 100 || (total !== undefined && jobs.length >= total)) return jobs;
  }
  return null;
}

/**
 * Maps raw jobs in order; failed jobs get an excerpt while `canRead()` allows,
 * lowest `rank` first. A failed job without one records why (`logError`), so
 * the classifier and the audit trail can tell "no log" from "log said nothing".
 */
async function withExcerpts(
  raws: readonly RawJob[],
  rank: (name: string) => number,
  canRead: () => boolean,
  read: (jobId: number) => Promise<JobLogResult>,
): Promise<JobState[]> {
  const jobs = raws.map(toJob);
  const failed = raws
    .map((raw, i) => ({ raw, i }))
    .filter(({ raw }) => raw.id !== undefined && raw.conclusion !== null && FAILED.has(raw.conclusion));
  failed.sort((a, b) => rank(a.raw.name) - rank(b.raw.name) || a.i - b.i);
  for (const { raw, i } of failed) {
    if (!canRead() || raw.id === undefined) {
      jobs[i].logError = { stage: 'not-read', status: null };
      continue;
    }
    const log = await read(raw.id);
    if (log.ok) {
      jobs[i].logExcerpt = log.excerpt;
      if (log.marker !== null) jobs[i].logMarker = log.marker;
    } else {
      jobs[i].logError = { stage: log.stage, status: log.status, detail: log.detail };
    }
  }
  return jobs;
}
