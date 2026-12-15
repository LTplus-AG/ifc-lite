/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs the D1 migration and every telemetry statement against a real SQLite
 * database (`node:sqlite`, the engine D1 is built on), so a typo in a column
 * or a constraint fails here rather than in production.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { D1Telemetry, auditControl, jobsJson } from '../../src/runtime/telemetry.js';
import type { TickReport } from '../../src/runtime/tick.js';
import { RecordingD1 } from './doubles.js';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(join(here, '..', '..', 'migrations', '0001_telemetry.sql'), 'utf8');

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATION);
  const d1 = new RecordingD1((sql, values) => {
    db.prepare(sql).run(...(values as Array<string | number | null>));
  });
  return { db, d1 };
}

function report(over: Partial<TickReport> = {}): TickReport {
  return {
    tickId: 't-1',
    startedAt: 1_000,
    durationMs: 12,
    requests: 9,
    ok: true,
    error: null,
    recovered: false,
    queueEnabled: true,
    grokKill: 'off',
    baseSha: 'a'.repeat(40),
    holdLabel: 'queue:hold',
    actions: [
      { key: 'b-0001|42|h|mergeEntry', kind: 'mergeEntry', status: 'done', detail: 'merged', pr: 42, batchId: 'b-0001' },
      { key: null, kind: 'shadow', status: 'skipped', detail: 'shadow: would build', pr: null, batchId: null },
    ],
    facts: [
      { kind: 'merge', pr: 42, headSha: 'h', batchId: 'b-0001', mergeSha: 'm', outcome: 'merged', detail: '' },
      { kind: 'ejection', pr: 43, headSha: 'h2', batchId: 'b-0002', reason: 'ci-failure', evidence: 'Node tests' },
      { kind: 'decision', decisionId: 'd-0001', hook: 'admit', subject: 44, deadline: 2_000, default: 'admit' },
      { kind: 'grok', event: { kind: 'pr.ready', pr: 44, headSha: 'h3' }, source: 'relay' },
    ],
    runs: [{ runId: 7, headSha: 'tip', ref: 'queue/main/b-0001', attempt: 1, status: 'completed', jobs: [{ name: 'Build', status: 'completed', conclusion: 'success' }] }],
    commands: [
      { commentId: 1, target: 44, author: 'louistrue', authorCanWrite: true, body: '/queue priority high\n<!-- grok-bot-run: r-1 -->', grokRun: 'r-1', createdAt: 900 },
      { commentId: 2, target: 44, author: 'louistrue', authorCanWrite: true, body: '/queue hold', grokRun: null, createdAt: 950 },
    ],
    grokCommits: [{ pr: 44, sha: 'c'.repeat(40), run: 'r-1' }],
    ...over,
  };
}

describe('D1Telemetry', () => {
  it('writes ticks, CI runs, decisions, ejections, merges and Grok events', async () => {
    const { db, d1 } = database();
    await new D1Telemetry(d1).write(report());
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count('ticks')).toBe(1);
    expect(count('ci_runs')).toBe(1);
    expect(count('decisions')).toBe(3); // two actions plus one decision request
    expect(count('ejections')).toBe(1);
    expect(count('merges')).toBe(1);
    // relay event + marker-carrying command + Grok commit; the unmarked command is not Grok traffic.
    expect(db.prepare(`SELECT source FROM grok_events ORDER BY id`).all().map((r) => (r as { source: string }).source)).toEqual(['relay', 'command', 'commit']);
    expect(db.prepare(`SELECT shadowed, actions FROM ticks`).get()).toEqual({ shadowed: 1, actions: 2 });
  });

  it('updates a CI run in place and records a Grok commit once across ticks', async () => {
    const { db, d1 } = database();
    const t = new D1Telemetry(d1);
    await t.write(report());
    await t.write(report({ tickId: 't-2', startedAt: 2_000, runs: [{ runId: 7, headSha: 'tip', ref: 'queue/main/b-0001', attempt: 1, status: 'in_progress', jobs: [] }] }));
    expect(db.prepare(`SELECT status, first_seen, last_seen FROM ci_runs`).get()).toEqual({ status: 'in_progress', first_seen: 1_000, last_seen: 2_000 });
    expect((db.prepare(`SELECT COUNT(*) AS n FROM grok_events WHERE source = 'commit'`).get() as { n: number }).n).toBe(1);
  });

  it('records no unreadable run: an unlisted tip\'s placeholder or a read that degraded leaves the stored run as it was (#13708)', async () => {
    const { db, d1 } = database();
    const t = new D1Telemetry(d1);
    await t.write(report());
    const before = db.prepare(`SELECT * FROM ci_runs`).all();
    const unreadable = { headSha: 'tip', ref: 'queue/main/b-0001', attempt: 1, status: 'in_progress' as const, jobs: [], unreadable: true as const };
    await t.write(report({ tickId: 't-2', startedAt: 2_000, runs: [{ ...unreadable, runId: 7 }, { ...unreadable, runId: 0 }] }));
    expect(db.prepare(`SELECT * FROM ci_runs`).all()).toEqual(before);
  });

  it('keeps each failed job\'s first log marker or the stage and status its excerpt download failed at', async () => {
    const { db, d1 } = database();
    const jobs: TickReport['runs'][number]['jobs'] = [
      { name: 'Build', status: 'completed', conclusion: 'failure', failedStep: 'Run', logExcerpt: '…', logMarker: '##[error]Process completed with exit code 137.' },
      { name: 'Viewer', status: 'completed', conclusion: 'failure', failedStep: 'Run', logError: { stage: 'blob-fetch', status: 403, detail: 'AuthenticationFailed' } },
    ];
    await new D1Telemetry(d1).write(report({ runs: [{ runId: 7, headSha: 'tip', ref: 'queue/main/b-0001', attempt: 1, status: 'completed', jobs }] }));
    const row = db.prepare(`SELECT jobs_json FROM ci_runs`).get() as { jobs_json: string };
    expect(JSON.parse(row.jobs_json)).toEqual([
      { name: 'Build', status: 'completed', conclusion: 'failure', failedStep: 'Run', logMarker: '##[error]Process completed with exit code 137.' },
      { name: 'Viewer', status: 'completed', conclusion: 'failure', failedStep: 'Run', logError: { stage: 'blob-fetch', status: 403, detail: 'AuthenticationFailed' } },
    ]);
  });

  it('keeps jobs_json valid JSON for a run with many jobs', async () => {
    const jobs = Array.from({ length: 60 }, (_, i) => ({ name: `Job ${i}`, status: 'completed' as const, conclusion: 'failure' as const, logMarker: 'x'.repeat(300) }));
    expect(() => JSON.parse(jobsJson(jobs))).not.toThrow();
    expect(JSON.parse(jobsJson(jobs))[0].logMarker).toBeUndefined();
  });

  it('audits control calls by token name only', async () => {
    const { db, d1 } = database();
    await auditControl(d1, 5_000, 'pause', 'louis', 200);
    expect(db.prepare(`SELECT kind, status, detail FROM decisions`).get()).toEqual({ kind: 'control:pause', status: '200', detail: 'by louis' });
  });

  it('stores a long CI job list as valid JSON, whole', async () => {
    const { db, d1 } = database();
    const jobs = Array.from({ length: 60 }, (_, i) => ({ name: `Viewer tests (shard ${i} of 60)`, status: 'completed' as const, conclusion: 'success' as const }));
    await new D1Telemetry(d1).write(report({ runs: [{ runId: 7, headSha: 'tip', ref: 'queue/main/b-0001', attempt: 1, status: 'completed', jobs }] }));
    const stored = (db.prepare(`SELECT jobs_json FROM ci_runs`).get() as { jobs_json: string }).jobs_json;
    expect(stored.length).toBeGreaterThan(2000);
    expect(JSON.parse(stored)).toHaveLength(60);
  });

  it('clips long text', async () => {
    const { db, d1 } = database();
    await new D1Telemetry(d1).write(report({ error: 'x'.repeat(5000), ok: false }));
    expect((db.prepare(`SELECT length(error) AS n FROM ticks`).get() as { n: number }).n).toBe(2000);
  });
});
