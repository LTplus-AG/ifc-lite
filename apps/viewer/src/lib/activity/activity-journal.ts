/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The session's ephemeral job journal (U02, #6925): model loads, checks,
 * exports, assistant requests and Flow runs that the user started.
 *
 * These jobs live in memory and cannot resume after a reload, so the
 * journal records each start and finish in `sessionStorage` (per tab,
 * survives reload, never shared with another tab that may still be running
 * its own jobs). On boot, a job recorded as running is restored as
 * `interrupted`: it did not finish, and is never shown as completed.
 *
 * Durable work (the BCF publication outbox) is not journaled here; it has its
 * own IndexedDB record and its own reload recovery, and the tray reads it
 * directly. A record holds identifiers, a catalogued title, a native phase
 * string and times; no model content.
 */

import { create } from 'zustand';
import type { TranslationKey } from '@/i18n';
import { isAnalysisPanel, isWorkspacePanelId, type AnalysisPanelId } from '@/lib/panels/registry';
import { isAbortError } from '@/lib/runs/abort';
import { refusalFrom, type RefusalMessage } from '@/lib/refusal';

export type ActivityKind = 'load' | 'check' | 'export' | 'ai' | 'flow';
export type ActivityOutcome = 'running' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted';

export interface ActivityJob {
  id: string;
  kind: ActivityKind;
  title: TranslationKey;
  /** What the job ran on: a file, an export, a model route. Native text, shown as is. */
  subject?: string;
  /** The panel that owns the job's artifact; the tray opens it. */
  panel?: AnalysisPanelId;
  /** The job's own phase wording, or counted progress. */
  phase?: string;
  /** `phase` in the chosen language (#14777). This session only, like `detailMessage`. */
  phaseMessage?: RefusalMessage;
  progress?: { done: number; total: number };
  startedAt: number;
  finishedAt?: number;
  outcome: ActivityOutcome;
  /** A failure message or outcome qualifier, as the native source reported it. */
  detail?: string;
  detailKey?: TranslationKey;
  /** `detail` in the chosen language (#14911). This session only: a reload keeps the English `detail`. */
  detailMessage?: RefusalMessage;
}

export const ACTIVITY_STORAGE_KEY = 'ifc-lite:activity-journal:v1';
export const ACTIVITY_LIMIT = 30;

interface JournalState {
  jobs: ActivityJob[];
}

export const useActivityJournal = create<JournalState>(() => ({ jobs: [] }));

/** Cancel handles for running jobs. Functions are not persisted; a restored job has none. */
const cancellers = new Map<string, () => void>();
let sequence = 0;

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch (error) {
    console.warn('[activity] Session storage is unavailable; jobs will not survive a reload', error);
    return null;
  }
}

function persist(jobs: readonly ActivityJob[]): void {
  const target = storage();
  if (!target) return;
  try {
    target.setItem(ACTIVITY_STORAGE_KEY, JSON.stringify(jobs.map(({ detailMessage: _detail, phaseMessage: _phase, ...job }) => job)));
  } catch (error) {
    console.warn('[activity] Could not record the job journal', error);
  }
}

/**
 * Keep at most `ACTIVITY_LIMIT` jobs, oldest out first. Finished jobs go
 * before any running one, so a long load is not pushed out by a burst of short
 * jobs; a running job is evicted only when nothing finished is left. An
 * evicted job's cancel handle goes with it.
 */
function bound(jobs: ActivityJob[]): ActivityJob[] {
  let excess = jobs.length - ACTIVITY_LIMIT;
  if (excess <= 0) return jobs;
  const evicted = new Set<string>();
  for (const finishedFirst of [true, false]) {
    for (const job of jobs) {
      if (excess === 0) break;
      if (evicted.has(job.id) || (finishedFirst && job.outcome === 'running')) continue;
      evicted.add(job.id);
      excess--;
    }
  }
  for (const id of evicted) cancellers.delete(id);
  return jobs.filter((job) => !evicted.has(job.id));
}

function commit(update: (jobs: ActivityJob[]) => ActivityJob[], write = true): void {
  const jobs = bound(update(useActivityJournal.getState().jobs));
  useActivityJournal.setState({ jobs });
  if (write) persist(jobs);
}

export interface BeginActivity {
  kind: ActivityKind;
  title: TranslationKey;
  subject?: string;
  panel?: ActivityJob['panel'];
  phase?: string;
  phaseMessage?: RefusalMessage;
  /** Present when the job can be cancelled from the tray. */
  cancel?: () => void;
  /** Stable id from the source (a request id); generated otherwise. */
  id?: string;
}

/**
 * The id this run's job is recorded under. A source id names the row, but a
 * job still running under it belongs to an earlier run: replacing it would
 * let that run's late finish, update or Cancel act on this one (J1). Such a
 * begin gets its own id instead, and the earlier run keeps its row.
 */
function ownId(id: string): string {
  const jobs = useActivityJournal.getState().jobs;
  if (!jobs.some((job) => job.id === id && job.outcome === 'running')) return id;
  let run = 2;
  while (jobs.some((job) => job.id === `${id}#${run}`)) run++;
  return `${id}#${run}`;
}

/**
 * Start a job and return the handle every later update, finish and cancel
 * for it must use: the returned id, not the source id passed in, which may
 * have been taken by a run still in flight.
 */
export function beginActivity(input: BeginActivity, now = Date.now()): string {
  const id = input.id === undefined ? `${input.kind}-${now}-${++sequence}` : ownId(input.id);
  if (input.cancel) cancellers.set(id, input.cancel);
  const job: ActivityJob = {
    id, kind: input.kind, title: input.title, startedAt: now, outcome: 'running',
    ...(input.subject ? { subject: input.subject } : {}),
    ...(input.panel ? { panel: input.panel } : {}),
    ...(input.phase ? { phase: input.phase, ...(input.phaseMessage && { phaseMessage: input.phaseMessage }) } : {}),
  };
  commit((jobs) => [...jobs.filter((existing) => existing.id !== id), job]);
  return id;
}

/**
 * Live updates of a running job. Recorders call this on every store change,
 * so an unchanged patch is a no-op, not a re-render. Phase and progress are
 * not persisted (a reload restores the job as interrupted regardless); a
 * subject that becomes known late (the file name) is, so the interrupted
 * row still says what it was.
 */
export function updateActivity(id: string, patch: Pick<ActivityJob, 'phase' | 'phaseMessage' | 'progress' | 'subject'> & { cancel?: (() => void) | null }): void {
  const job = useActivityJournal.getState().jobs.find((candidate) => candidate.id === id);
  if (!job || job.outcome !== 'running') return;
  const hadCancel = cancellers.has(id);
  const { cancel, ...values } = patch;
  if (cancel) cancellers.set(id, cancel);
  else if (cancel === null) cancellers.delete(id);
  const subject = patch.subject ?? job.subject;
  const phaseMessage = 'phase' in values ? values.phaseMessage : job.phaseMessage;
  if (hadCancel === cancellers.has(id) && job.phase === patch.phase && job.phaseMessage?.labelKey === phaseMessage?.labelKey && job.subject === subject
    && job.progress?.done === patch.progress?.done && job.progress?.total === patch.progress?.total) return;
  commit((jobs) => jobs.map((candidate) => candidate === job ? { ...job, ...values, phaseMessage, subject } : candidate), subject !== job.subject);
}

export function finishActivity(
  id: string,
  outcome: Exclude<ActivityOutcome, 'running' | 'interrupted'>,
  extra: Pick<ActivityJob, 'detail' | 'detailKey' | 'detailMessage'> = {},
  now = Date.now(),
): void {
  cancellers.delete(id);
  commit((jobs) => jobs.map((job) => job.id === id && job.outcome === 'running'
    // A finished job shows its outcome, not its last live phase or progress.
    ? { ...job, ...extra, outcome, finishedAt: now, phase: undefined, phaseMessage: undefined, progress: undefined }
    : job));
}

/**
 * Record a user-started job that runs outside the recorders and the shared
 * export shell (an export dialog with its own runner): running while `run`
 * runs, completed when it resolves, failed with its message when it throws,
 * cancelled when what it throws is an abort.
 * The error is rethrown, so the host still reports it its own way.
 */
export async function recordActivity<T>(input: BeginActivity, run: () => Promise<T>): Promise<T> {
  const id = beginActivity(input);
  try {
    const result = await run();
    finishActivity(id, 'completed');
    return result;
  } catch (error) {
    if (isAbortError(error)) finishActivity(id, 'cancelled');
    else {
      const { reason, message } = refusalFrom(error);
      finishActivity(id, 'failed', { detail: reason, ...(message && { detailMessage: message }) });
    }
    throw error;
  }
}

/** Drop a job whose outcome its host reports elsewhere. */
export function discardActivity(id: string): void {
  cancellers.delete(id);
  commit((jobs) => jobs.filter((job) => job.id !== id));
}

/** The source's cancel for a job that is running now; null for anything else (a restored job has none). */
export function activityCanceller(id: string): (() => void) | null {
  const running = useActivityJournal.getState().jobs.some((job) => job.id === id && job.outcome === 'running');
  return running ? cancellers.get(id) ?? null : null;
}

export function cancelActivity(id: string): void {
  activityCanceller(id)?.();
}

export function clearFinishedActivity(): void {
  commit((jobs) => jobs.filter((job) => job.outcome === 'running'));
}

const KINDS = new Set<ActivityKind>(['load', 'check', 'export', 'ai', 'flow']);
const OUTCOMES = new Set<ActivityOutcome>(['running', 'completed', 'partial', 'failed', 'cancelled', 'interrupted']);

function decodeJob(value: unknown, known: (key: string) => key is TranslationKey): ActivityJob | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const job = value as Record<string, unknown>;
  if (typeof job.id !== 'string' || !KINDS.has(job.kind as ActivityKind) || typeof job.title !== 'string' || !known(job.title)
    || typeof job.startedAt !== 'number' || !OUTCOMES.has(job.outcome as ActivityOutcome)) return null;
  const text = (field: unknown) => typeof field === 'string' ? field.slice(0, 500) : undefined;
  const detailKey = typeof job.detailKey === 'string' && known(job.detailKey) ? job.detailKey : undefined;
  return {
    id: job.id.slice(0, 200), kind: job.kind as ActivityKind, title: job.title, startedAt: job.startedAt,
    outcome: job.outcome as ActivityOutcome,
    ...(text(job.subject) ? { subject: text(job.subject) } : {}),
    ...(typeof job.panel === 'string' && isWorkspacePanelId(job.panel) && isAnalysisPanel(job.panel) ? { panel: job.panel } : {}),
    ...(text(job.phase) ? { phase: text(job.phase) } : {}),
    ...(typeof job.finishedAt === 'number' ? { finishedAt: job.finishedAt } : {}),
    ...(text(job.detail) ? { detail: text(job.detail) } : {}),
    ...(detailKey ? { detailKey } : {}),
  };
}

/**
 * Restore this tab's journal after a reload. Every job still recorded as
 * running was cut off by the reload and comes back `interrupted`.
 * Returns how many were interrupted.
 */
export function restoreActivityJournal(known: (key: string) => key is TranslationKey): number {
  const source = storage();
  if (!source) return 0;
  let parsed: unknown;
  try {
    const raw = source.getItem(ACTIVITY_STORAGE_KEY);
    if (!raw) return 0;
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn('[activity] The recorded job journal is unreadable; starting empty', error);
    return 0;
  }
  if (!Array.isArray(parsed)) return 0;
  let interrupted = 0;
  const restored = parsed.slice(-ACTIVITY_LIMIT).flatMap((value) => {
    const job = decodeJob(value, known);
    if (!job) return [];
    if (job.outcome !== 'running') return [job];
    interrupted++;
    return [{ ...job, outcome: 'interrupted' as const, phase: undefined, progress: undefined }];
  });
  const live = useActivityJournal.getState().jobs;
  commit(() => [...restored.filter((job) => !live.some((current) => current.id === job.id)), ...live]);
  return interrupted;
}
