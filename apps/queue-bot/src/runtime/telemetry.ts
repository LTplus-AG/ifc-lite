/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Writes one tick's report to D1 (build plan D-8; schema in
 * `migrations/0001_telemetry.sql`), in a single batch. Telemetry never fails
 * a tick: the caller swallows errors, and a missing binding is a no-op.
 *
 * TODO(D-8 export): nightly export of the decision log to a `queue-log`
 * branch is not built. Needed: a cron trigger in wrangler.toml, a query for
 * the previous UTC day's `decisions`/`ejections`/`merges` rows, a JSONL file
 * committed through the Git Data API to `queue-log` (queue-bot owned and
 * ruleset-protected like `queue/**`), and `scripts/queue/metrics.mjs`
 * reading it to reproduce the plan §0 table. Track it as its own issue when
 * D-8 is picked up again.
 */

import type { D1Like, D1Statement } from './cf.js';
import type { JobState } from '../core/world.js';
import type { TelemetrySink, TickReport } from './tick.js';

const MAX_TEXT = 2000;

function clip(s: string | null | undefined): string | null {
  if (s === null || s === undefined) return null;
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s;
}

export class D1Telemetry implements TelemetrySink {
  constructor(private readonly db: D1Like) {}

  async write(r: TickReport): Promise<void> {
    await this.db.batch(statements(this.db, r));
  }
}

/** The statements for one report. Exported for tests. */
export function statements(db: D1Like, r: TickReport): D1Statement[] {
  const at = r.startedAt;
  const out: D1Statement[] = [];
  out.push(
    db
      .prepare(
        `INSERT OR REPLACE INTO ticks (tick_id, started_at, duration_ms, requests, ok, error, recovered, queue_enabled, grok_kill, base_sha, actions, shadowed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        r.tickId,
        at,
        r.durationMs,
        r.requests,
        r.ok ? 1 : 0,
        clip(r.error),
        r.recovered ? 1 : 0,
        r.queueEnabled === null ? null : r.queueEnabled ? 1 : 0,
        r.grokKill,
        r.baseSha,
        r.actions.length,
        r.actions.filter((a) => a.kind === 'shadow').length,
      ),
  );

  for (const run of r.runs) {
    // An unreadable run (or an unlisted tip's placeholder, run 0) says nothing: it must not overwrite a run's audited jobs (#13708).
    if (run.unreadable) continue;
    const jobs = jobsJson(run.jobs);
    out.push(
      db
        .prepare(
          `INSERT INTO ci_runs (run_id, attempt, head_sha, ref, status, jobs_json, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (run_id, attempt) DO UPDATE SET status = excluded.status, jobs_json = excluded.jobs_json, last_seen = excluded.last_seen`,
        )
        .bind(run.runId, run.attempt, run.headSha, run.ref, run.status, jobs, at, at),
    );
  }

  for (const a of r.actions) {
    out.push(
      db
        .prepare(`INSERT INTO decisions (tick_id, at, kind, action_key, status, detail, pr, batch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(r.tickId, at, a.kind, a.key, a.status, clip(a.detail) ?? '', a.pr, a.batchId),
    );
  }

  for (const f of r.facts) {
    switch (f.kind) {
      case 'ejection':
        out.push(
          db
            .prepare(`INSERT INTO ejections (tick_id, at, pr, head_sha, batch_id, reason, evidence) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .bind(r.tickId, at, f.pr, f.headSha, f.batchId, f.reason, clip(f.evidence) ?? ''),
        );
        break;
      case 'merge':
        out.push(
          db
            .prepare(`INSERT INTO merges (tick_id, at, pr, head_sha, batch_id, merge_sha, outcome, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(r.tickId, at, f.pr, f.headSha, f.batchId, f.mergeSha, f.outcome, clip(f.detail) ?? ''),
        );
        break;
      case 'decision':
        out.push(
          db
            .prepare(
              `INSERT INTO decisions (tick_id, at, kind, status, detail, pr, hook, decision_id, deadline, default_verdict) VALUES (?, ?, 'decision', 'requested', '', ?, ?, ?, ?, ?)`,
            )
            .bind(r.tickId, at, typeof f.subject === 'number' ? f.subject : null, f.hook, f.decisionId, f.deadline, f.default),
        );
        break;
      case 'grok':
        out.push(
          db
            .prepare(`INSERT INTO grok_events (tick_id, at, source, kind, pr, head_sha, detail, relayed) VALUES (?, ?, 'relay', ?, ?, ?, ?, 0)`)
            .bind(r.tickId, at, f.event.kind, f.event.pr ?? null, f.event.headSha ?? null, clip(f.event.reason ?? f.event.detail ?? null)),
        );
        break;
    }
  }

  for (const c of r.commands) {
    if (c.grokRun === null) continue;
    out.push(
      db
        .prepare(`INSERT INTO grok_events (tick_id, at, source, kind, pr, run_id, detail) VALUES (?, ?, 'command', 'queue.command', ?, ?, ?)`)
        .bind(r.tickId, c.createdAt, typeof c.target === 'number' ? c.target : null, c.grokRun, clip(firstLine(c.body))),
    );
  }

  for (const g of r.grokCommits) {
    out.push(
      db
        .prepare(`INSERT OR IGNORE INTO grok_events (tick_id, at, source, kind, pr, head_sha, run_id) VALUES (?, ?, 'commit', 'grok.commit', ?, ?, ?)`)
        .bind(r.tickId, at, g.pr, g.sha, g.run),
    );
  }
  return out;
}

/** Longest `jobs_json`; past it the per-job log fields are dropped so the JSON stays whole. */
const MAX_JOBS_JSON = 8000;

/**
 * `ci_runs.jobs_json`: one entry per job. A failed job also carries its log's
 * first marker line (`logMarker`) or why no excerpt was read (`logError`:
 * stage and HTTP status), so a classification can be audited after the fact.
 */
export function jobsJson(jobs: readonly JobState[]): string {
  const base = (j: JobState) => ({ name: j.name, status: j.status, conclusion: j.conclusion, failedStep: j.failedStep ?? null });
  const full = JSON.stringify(
    jobs.map((j) => ({
      ...base(j),
      ...(j.logMarker !== undefined ? { logMarker: j.logMarker.slice(0, 300) } : {}),
      ...(j.logError ? { logError: { stage: j.logError.stage, status: j.logError.status, detail: (j.logError.detail ?? '').slice(0, 120) } } : {}),
    })),
  );
  if (full.length <= MAX_JOBS_JSON) return full;
  return JSON.stringify(jobs.map((j) => ({ ...base(j), ...(j.logError ? { logError: { stage: j.logError.stage, status: j.logError.status } } : {}) })));
}

function firstLine(body: string): string {
  return (body.split('\n').find((l) => l.trim().startsWith('/queue')) ?? '').trim();
}

/**
 * One row per `/control` call: verb, token name (never the token), the HTTP
 * status returned and what it changed. Written inside the Durable Object's
 * lock before the response, so a pause and a resume land as two rows in the
 * order they were applied (the row id is the order).
 */
export async function auditControl(db: D1Like, at: number, verb: string, by: string, status: number, effect = ''): Promise<void> {
  await db
    .prepare(`INSERT INTO decisions (tick_id, at, kind, status, detail) VALUES ('control', ?, ?, ?, ?)`)
    .bind(at, `control:${verb}`, String(status), clip(`by ${by}${effect ? `: ${effect}` : ''}`) ?? '')
    .run();
}
