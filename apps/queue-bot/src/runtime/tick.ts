/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One queue tick: finish any interrupted journal, read the `World`, `step`,
 * journal the prepared actions, apply them one by one, persist. Runtime-
 * neutral: the Durable Object supplies storage, a GitHub client and a clock,
 * tests supply doubles.
 *
 * Crash safety (D-5): the journal is written before the first side effect
 * and after every action, together with the ledger. A restart finds the
 * journal and resumes it: `pending` actions run, a `started` action goes
 * through `recoverAction`, finished ones are not touched. Only then is a new
 * `World` read. The ledger stops a later tick from repeating a mutating
 * action whose key already finished.
 */

import { step } from '../core/plan.js';
import { safeReply } from '../core/plan-commands.js';
import { activePause, type Action, type ActionKind, type Millis, type RunState, type World } from '../core/world.js';
import { executeAction, prepareActions, type ExecuteContext } from '../github/apply.js';
import { recoverAction } from '../github/apply-recover.js';
import { applyEffect, type ApplyOutcome, type OutcomeFact, type PreparedAction } from '../github/apply-types.js';
import type { GitHubClient } from '../github/client.js';
import type { RepoRef } from '../github/commit-message.js';
import { readWorld as defaultReadWorld, type ReadWorldResult } from '../github/read-world.js';
import type { DoStorage } from './cf.js';
import { trackStop } from './stop-alert.js';
import {
  advanceCursor,
  hasPendingWork,
  loadState,
  pruneLedger,
  snapshot,
  type Journal,
  type RuntimeState,
} from './state.js';

export interface TickReport {
  tickId: string;
  startedAt: Millis;
  durationMs: number;
  requests: number;
  ok: boolean;
  error: string | null;
  /** An interrupted journal was finished at the start of this tick. */
  recovered: boolean;
  queueEnabled: boolean | null;
  grokKill: World['switches']['grokKill'] | null;
  baseSha: string | null;
  /** The policy's hold label, kept in the status snapshot for `/control hold`. */
  holdLabel: string | null;
  /** The policy's control issue, kept in the status snapshot for stop pages. */
  controlIssue?: number;
  actions: Array<{ key: string | null; kind: Action['kind']; status: string; detail: string; pr: number | null; batchId: string | null }>;
  facts: OutcomeFact[];
  runs: RunState[];
  commands: World['commands'];
  grokCommits: ReadWorldResult['grokCommits'];
}

export interface TelemetrySink {
  write(report: TickReport): Promise<void>;
}

export interface TickDeps {
  storage: DoStorage;
  client: GitHubClient;
  repo: RepoRef;
  now: () => Millis;
  /** Worker-level Grok flag (`GROK_MANAGER_ENABLED` and no `/control` halt). False forces the kill switch on. */
  grokManagerEnabled: boolean;
  /** Requests one tick may send. */
  budget: number;
  telemetry?: TelemetrySink;
  readWorld?: typeof defaultReadWorld;
  newId?: () => string;
  /**
   * True once a `/control` pause has been accepted (it waits for this tick to
   * end before it is written). Checked before every action: from then on no
   * action a pause forbids is started.
   */
  pauseRequested?: () => boolean;
}

/**
 * Actions a pause forbids from starting. A manual pause stops new batches and
 * trains; running batches still finish and merge. A safety pause also stops
 * merges, which `haltMerges` and the planner already cover.
 */
export const STARTS_NEW_WORK: ReadonlySet<ActionKind> = new Set<ActionKind>(['buildBatch', 'startTrain']);

export interface TickResult {
  report: TickReport;
  pendingWork: boolean;
}

export async function runTick(deps: TickDeps): Promise<TickResult> {
  const startedAt = deps.now();
  const tickId = deps.newId?.() ?? crypto.randomUUID();
  const report: TickReport = {
    tickId,
    startedAt,
    durationMs: 0,
    requests: 0,
    ok: true,
    error: null,
    recovered: false,
    queueEnabled: null,
    grokKill: null,
    baseSha: null,
    holdLabel: null,
    actions: [],
    facts: [],
    runs: [],
    commands: [],
    grokCommits: [],
  };
  deps.client.beginTick(deps.budget);
  const sentBefore = deps.client.stats.sent;
  const state = await loadState(deps.storage, startedAt);

  try {
    if (state.journal) {
      report.recovered = true;
      await finishJournal(state, state.journal, deps, report);
    }
    await planAndApply(state, deps, report, tickId);
  } catch (error) {
    report.ok = false;
    report.error = error instanceof Error ? error.message : String(error);
  }

  const controlIssue = report.controlIssue ?? state.status?.controlIssue ?? 0;
  const stop = await trackStop({ client: deps.client, repo: deps.repo, controlIssue }, state.status, { ok: report.ok, error: report.error, at: startedAt }, state.memory);
  report.requests = deps.client.stats.sent - sentBefore;
  report.durationMs = deps.now() - startedAt;
  const shadowed = report.actions.filter((a) => a.kind === 'shadow').length;
  const status = snapshot(state.memory, startedAt, {
    ok: report.ok,
    error: report.error,
    requests: report.requests,
    switches: report.queueEnabled === null ? null : { queueEnabled: report.queueEnabled, grokKill: report.grokKill ?? 'unknown' },
    actions: report.actions.length,
    shadowed,
    holdLabel: report.holdLabel ?? state.status?.holdLabel ?? null,
    controlIssue,
    ...stop,
  });
  await deps.storage.put({ status });
  if (deps.telemetry) {
    await deps.telemetry.write(report).catch((error: unknown) => {
      // Telemetry never fails a tick; the status snapshot above is already written.
      console.warn(`queue-bot: tick ${report.tickId} telemetry not written: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  return { report, pendingWork: report.ok && hasPendingWork(state.memory) };
}

async function planAndApply(state: RuntimeState, deps: TickDeps, report: TickReport, tickId: string): Promise<void> {
  const read = await (deps.readWorld ?? defaultReadWorld)({
    client: deps.client,
    repo: deps.repo,
    memory: state.memory,
    now: deps.now(),
    cursor: state.cursor,
    onPolicy: (policy) => void (report.controlIssue = policy.controlIssue),
  });
  const world = read.world;
  if (!deps.grokManagerEnabled) world.switches = { ...world.switches, grokKill: 'on' };
  report.queueEnabled = world.switches.queueEnabled;
  report.grokKill = world.switches.grokKill;
  report.baseSha = world.base.sha;
  report.holdLabel = world.policy.labels.hold;
  report.controlIssue = world.policy.controlIssue;
  report.runs = world.runs;
  report.grokCommits = read.grokCommits;

  const { actions, memory, deferred } = step(world);
  report.commands = world.commands.filter((c) => !deferred.includes(c.commentId)); // a deferred command is reported once it applies
  const prepared = prepareActions(actions, world, read.meta, memory);
  const journal: Journal = {
    tickId,
    startedAt: world.now,
    controlIssue: world.policy.controlIssue,
    memory,
    items: prepared.map((p) => {
      const prior = p.key ? state.ledger[p.key] : undefined;
      if (prior && prior.status !== 'started') return { prepared: p, state: 'skipped', detail: `duplicate of a finished action (${prior.status})` };
      return { prepared: p, state: 'pending' };
    }),
  };
  state.cursor = { ...advanceCursor(state.cursor, [...world.commands, ...(read.held ?? [])], [...deferred, ...(read.held ?? []).map((c) => c.commentId)]), heads: read.heads ?? state.cursor.heads, readAt: read.readAt ?? state.cursor.readAt, ...(read.floors && Object.keys(read.floors).length > 0 ? { floors: read.floors } : {}) };
  state.journal = journal;
  await deps.storage.put({ journal, cursor: state.cursor });
  await finishJournal(state, journal, deps, report);
}

/** Applies every unfinished journal item in order, persisting after each, then folds the journal into `memory`. */
async function finishJournal(state: RuntimeState, journal: Journal, deps: TickDeps, report: TickReport): Promise<void> {
  const ctx: ExecuteContext = { client: deps.client, repo: deps.repo, controlIssue: journal.controlIssue };
  let haltMerges = false;
  for (let i = 0; i < journal.items.length; i++) {
    const item = journal.items[i];
    const p = item.prepared;
    if (item.state !== 'pending' && item.state !== 'started') {
      record(report, p, item.state, item.detail ?? '');
      continue;
    }
    // `haltMerges` covers this invocation; the safety pause a halting outcome
    // wrote into the journal covers a restart between it and the next merge.
    if (p.action.kind === 'mergeEntry' && (haltMerges || journal.memory.pause.safety !== null)) {
      item.state = 'skipped';
      item.detail = 'merges halted earlier in this tick';
      record(report, p, item.state, item.detail);
      await deps.storage.put({ journal });
      continue;
    }
    // The planner never plans a build under a pause, so a pause seen here was
    // accepted after planning (a `/control` pause waiting on this tick, one
    // written into an interrupted journal, or a safety pause from an earlier
    // action): do not start the build. The batch is forgotten and rebuilt
    // once the queue is resumed; its PRs keep their place.
    if (item.state === 'pending' && STARTS_NEW_WORK.has(p.action.kind) && (deps.pauseRequested?.() === true || activePause(journal.memory) !== null)) {
      item.state = 'skipped';
      item.detail = 'queue paused after this tick was planned: not started';
      if (p.action.kind === 'buildBatch') journal.memory = applyEffect(journal.memory, { kind: 'abandonBatch', batchId: p.action.batchId }, deps.now());
      record(report, p, item.state, item.detail);
      await deps.storage.put({ journal });
      continue;
    }

    const resuming = item.state === 'started';
    item.state = 'started';
    if (p.key) state.ledger[p.key] = { status: 'started', at: deps.now() };
    await deps.storage.put({ journal, ledger: state.ledger });

    let outcome: ApplyOutcome;
    let retryable = false;
    try {
      const run = reportFailures(p, journal.items);
      outcome = resuming ? await recoverAction(run, ctx) : await executeAction(run, ctx);
    } catch (error) {
      // Thrown before or instead of a decisive answer; nothing here resent a write.
      retryable = true;
      outcome = { status: 'failed', detail: `${p.action.kind} failed: ${error instanceof Error ? error.message : String(error)}` };
    }

    for (const effect of outcome.effects ?? []) {
      journal.memory = applyEffect(journal.memory, effect, deps.now());
      if (effect.kind === 'pause') {
        journal.items.push(followUp({ kind: 'alert', severity: 'page', text: `${effect.reason}. Queue paused; nothing merges until a maintainer resumes.` }));
      }
    }
    const merge = outcome.facts?.find((f) => f.kind === 'merge');
    // A retryable refusal (rate limit) is asked again next tick: no alert each time.
    if (merge && merge.kind === 'merge' && merge.outcome === 'rejected' && outcome.retryable !== true) {
      journal.items.push(followUp({ kind: 'alert', severity: 'info', text: `GitHub refused to merge #${merge.pr}: ${merge.detail}` }));
    }
    haltMerges ||= outcome.haltMerges === true;
    retryable ||= outcome.retryable === true;
    item.state = outcome.status;
    item.detail = outcome.detail;
    if (p.key) {
      if (retryable) delete state.ledger[p.key];
      else state.ledger[p.key] = { status: outcome.status, at: deps.now(), detail: outcome.detail.slice(0, 200) };
    }
    record(report, p, item.state, outcome.detail);
    report.facts.push(...(outcome.facts ?? []));
    await deps.storage.put({ journal, ledger: state.ledger });
  }

  state.memory = journal.memory;
  state.journal = null;
  state.ledger = pruneLedger(state.ledger, deps.now());
  await deps.storage.put({ memory: state.memory, journal: null, ledger: state.ledger });
}

/**
 * A command reply's `confirms` is the range `[from, to)` of the tick's action
 * list holding the actions its body reports; the journal keeps that list in
 * order, one item per action. If one of them failed or was skipped (a pause
 * kept it from starting), the reply reports that instead: a `/queue release`
 * whose label removal failed must not say the PR is released (#13224). A
 * report-only `shadow` is skipped by design and the reply already says so.
 * Items run in order, so the confirmed ones have finished by now.
 */
function reportFailures(p: PreparedAction, items: Journal['items']): PreparedAction {
  const a = p.action;
  if (a.kind !== 'comment' || !a.confirms) return p;
  const notApplied = (it: Journal['items'][number]): boolean =>
    it.state === 'failed' || (it.state === 'skipped' && it.prepared.action.kind !== 'shadow');
  const errors = items.slice(a.confirms.from, a.confirms.to).filter(notApplied).map((it) => it.detail ?? it.state);
  if (errors.length === 0) return p;
  return { ...p, action: { ...a, body: safeReply(`\`${a.confirms.command}\` did not take effect: ${errors.join('; ')}\n\nComment again to retry.`) } };
}

function followUp(action: Extract<Action, { kind: 'alert' }>): Journal['items'][number] {
  const prepared: PreparedAction = { key: null, action };
  return { prepared, state: 'pending' };
}

function record(report: TickReport, p: PreparedAction, status: string, detail: string): void {
  const a = p.action;
  const pr = 'pr' in a && typeof a.pr === 'number' ? a.pr : a.kind === 'buildBatch' ? (a.prs[0] ?? null) : null;
  const batchId = 'batchId' in a && typeof a.batchId === 'string' ? a.batchId : null;
  report.actions.push({ key: p.key, kind: a.kind, status, detail, pr, batchId });
}
