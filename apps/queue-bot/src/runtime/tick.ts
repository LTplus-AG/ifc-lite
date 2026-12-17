/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One queue tick: finish any interrupted journal, read the `World`, `step`, journal the prepared actions, apply them, persist.
 * Crash safety (D-5): the journal is persisted before the first side effect and after each action with the ledger. A restart
 * resumes it (`pending` runs, `started` recovers via `recoverAction`, finished items stay untouched; pending hold removals fail closed).
 */

import { step } from '../core/plan.js';
import { safeReply, tagReply } from '../core/plan-commands.js';
import { activePause, type Action, type ActionKind, type Millis, type RunState, type World } from '../core/world.js';
import { executeAction, prepareActions, type ExecuteContext } from '../github/apply.js';
import { recoverAction } from '../github/apply-recover.js';
import { applyEffect, type ApplyOutcome, type OutcomeFact, type PreparedAction } from '../github/apply-types.js';
import type { GitHubClient } from '../github/client.js';
import { addPendingReplies, appliedCommandIds, hasPendingReply, pendingReplyText, takePendingReplies, type PendingReplyKind } from '../github/comment-cursor.js';
import type { RepoRef } from '../github/commit-message.js';
import { BudgetExceededError, GitHubApiError, isTokenAcquisitionError, RateLimitError } from '../github/errors.js';
import { readWorld as defaultReadWorld, type ReadWorldResult } from '../github/read-world.js';
import type { DoStorage } from './cf.js';
import { trackStop } from './stop-alert.js';
import {
  advanceCursor, clearAwaitingHoldAdds, dropPendingReply, hasPendingWork, invalidateAwaitingHoldBaseline, loadState,
  promoteConfirmedHoldAdd, pruneLedger, recordAppliedOrder, recordConfirmedHoldRemove, snapshot,
  type Journal, type RuntimeState,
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
  /** Configured queue-bot App login (with or without `[bot]`), required to confirm bot-originated hold events (#13786). */
  botLogin?: string;
  telemetry?: TelemetrySink;
  readWorld?: typeof defaultReadWorld;
  newId?: () => string;
  /** True once a `/control` pause has been accepted; checked before every action so no pause-forbidden action starts. */
  pauseRequested?: () => boolean;
}

/** Actions a pause forbids from starting (running batches still finish and merge under manual pause). */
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
      await finishJournal(state, state.journal, deps, report, true);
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
  return { report, pendingWork: report.ok && (hasPendingWork(state.memory) || (state.cursor.pendingReplies?.length ?? 0) > 0) };
}

async function planAndApply(state: RuntimeState, deps: TickDeps, report: TickReport, tickId: string): Promise<void> {
  const read = await (deps.readWorld ?? defaultReadWorld)({
    client: deps.client,
    repo: deps.repo,
    memory: state.memory,
    now: deps.now(),
    cursor: state.cursor,
    botLogin: deps.botLogin,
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

  const { actions, memory, deferred, refused } = step(world);
  report.commands = world.commands.filter((c) => !deferred.includes(c.commentId)); // a deferred command is reported once it applies
  const held = read.held ?? [];
  const expired = read.expired ?? [];
  const heldIds = held.map((c) => c.commentId);
  const expiredIds = expired.map((c) => c.commentId);
  const applied = appliedCommandIds(world, memory, actions, deferred, refused);
  const advanced = advanceCursor(state.cursor, [...world.commands, ...held, ...expired], [...deferred, ...heldIds], heldIds, expiredIds, applied.immediate, {
    preMemory: state.memory,
    postMemory: memory,
    prs: world.prs,
    holdLabel: world.policy.labels.hold,
    labelsComplete: read.labelsComplete,
    addedHoldIdxByCmd: applied.addedHoldIdxByCmd,
    controlIssue: world.policy.controlIssue,
    retiredIds: read.retired,
    pendingLabelIds: applied.pendingLabel,
    holdInfo: read.holdInfo,
  });
  const toReply = (c: { target: number | 'control'; commentId: number }, kind: PendingReplyKind) => {
    const target = c.target === 'control' ? world.policy.controlIssue : c.target;
    return target > 0 ? [{ target, inReplyTo: c.commentId, kind }] : [];
  };
  const priorReplies = world.policy.controlIssue <= 0 ? state.cursor.pendingReplies?.filter((g) => g.target !== 'control') : state.cursor.pendingReplies;
  const queuedReplies = addPendingReplies(priorReplies, [
    ...expired.flatMap((c) => toReply(c, c.replyKind ?? 'expired')),
    ...advanced.evicted.flatMap((c) => toReply(c, 'evicted')),
  ]);
  // Prepare at most this tick's request budget of oldest queued replies; the rest stay range-compressed in `pendingReplies` (#13786).
  const replies: Action[] = takePendingReplies(queuedReplies, Math.max(1, deps.budget)).map((r): Action => ({
    kind: 'comment',
    target: r.target,
    inReplyTo: r.inReplyTo,
    body: safeReply(pendingReplyText(r.kind, r.inReplyTo)),
  }));
  const prepared = prepareActions([...actions, ...replies], world, read.meta, memory);
  const journal: Journal = {
    tickId,
    startedAt: world.now,
    controlIssue: world.policy.controlIssue,
    holdLabel: world.policy.labels.hold,
    memory,
    items: prepared.map((p, idx) => {
      const prior = p.key ? state.ledger[p.key] : undefined;
      if (prior && prior.status !== 'started') return { prepared: p, state: 'skipped', detail: `duplicate of a finished action (${prior.status})` };
      const order = applied.labelOrders.get(idx);
      return { prepared: p, state: 'pending', ...(order ? { order } : {}) };
    }),
  };
  state.cursor = {
    ...advanced.cursor,
    since: read.since ?? advanced.cursor.since,
    heads: read.heads ?? state.cursor.heads,
    readAt: read.readAt ?? state.cursor.readAt,
    ...(read.floors && Object.keys(read.floors).length > 0 ? { floors: read.floors } : {}),
    ...(queuedReplies.length > 0 ? { pendingReplies: queuedReplies } : {}),
  };
  state.journal = journal;
  await deps.storage.put({ journal, cursor: state.cursor });
  await finishJournal(state, journal, deps, report, false);
}

/** Applies every unfinished journal item in order, persisting after each, then folds the journal into `memory`. */
async function finishJournal(state: RuntimeState, journal: Journal, deps: TickDeps, report: TickReport, recovering: boolean): Promise<void> {
  const ctx: ExecuteContext = { client: deps.client, repo: deps.repo, controlIssue: journal.controlIssue, journalStartedAt: journal.startedAt, botLogin: deps.botLogin, holdLabel: journal.holdLabel };
  const isHoldRemove = (a: Action): a is Extract<Action, { kind: 'label' }> =>
    a.kind === 'label' && (journal.holdLabel ? a.remove.includes(journal.holdLabel) : a.remove.length > 0);
  // Reconstruct failed/unverified hold removals from persisted items so dependent merges/builds stay blocked across restarts (#13786).
  const failedHoldPrs = new Set(journal.items.flatMap((it) => (it.state === 'failed' && isHoldRemove(it.prepared.action) ? [it.prepared.action.pr] : [])));
  const batchBlockedByHold = (batchId: string): boolean =>
    (journal.memory.batches.find((b) => b.id === batchId)?.entries.some((e) => !e.merged && failedHoldPrs.has(e.pr)) ?? false) ||
    journal.items.some((it) => it.prepared.action.kind === 'mergeEntry' && it.prepared.action.batchId === batchId && failedHoldPrs.has(it.prepared.action.pr));
  let haltMerges = false;
  for (let i = 0; i < journal.items.length; i++) {
    const item = journal.items[i];
    const p = item.prepared;
    if (item.state !== 'pending' && item.state !== 'started') {
      if ((item.state === 'done' || item.state === 'skipped') && p.action.kind === 'comment' && p.action.inReplyTo !== null && dropPendingReply(state, p.action.inReplyTo)) {
        await deps.storage.put({ cursor: state.cursor });
      }
      record(report, p, item.state, item.detail ?? '');
      continue;
    }
    const skipBlocked = (detail: string, abandonBatchId?: string): Promise<void> => {
      item.state = 'skipped';
      item.detail = detail;
      if (abandonBatchId) journal.memory = applyEffect(journal.memory, { kind: 'abandonBatch', batchId: abandonBatchId }, deps.now());
      record(report, p, item.state, item.detail);
      return deps.storage.put({ journal });
    };
    if (p.action.kind === 'mergeEntry' && (haltMerges || journal.memory.pause.safety !== null)) {
      await skipBlocked('merges halted earlier in this tick');
      continue;
    }
    if (item.state === 'pending' && p.action.kind === 'mergeEntry' && (failedHoldPrs.has(p.action.pr) || batchBlockedByHold(p.action.batchId))) {
      await skipBlocked(`hold removal on batch ${p.action.batchId} failed or unverified; merge skipped`);
      continue;
    }
    if (item.state === 'pending' && p.action.kind === 'buildBatch' && p.action.prs.some((pr) => failedHoldPrs.has(pr))) {
      await skipBlocked(`hold removal on batch ${p.action.batchId} PR failed or unverified; build skipped`, p.action.batchId);
      continue;
    }
    if (item.state === 'pending' && STARTS_NEW_WORK.has(p.action.kind) && (deps.pauseRequested?.() === true || activePause(journal.memory) !== null)) {
      await skipBlocked('queue paused after this tick was planned: not started', p.action.kind === 'buildBatch' ? p.action.batchId : undefined);
      continue;
    }
    if (recovering && item.state === 'pending' && p.action.kind === 'mergeEntry') {
      await skipBlocked(`merge of #${p.action.pr} was pending across a restart; deferred to fresh planning`);
      continue;
    }
    if (recovering && item.state === 'pending' && p.action.kind === 'label' && p.action.remove.length > 0) {
      if (isHoldRemove(p.action)) failedHoldPrs.add(p.action.pr);
      item.state = 'failed';
      item.detail = `label removal on #${p.action.pr} was pending across a restart; not executed without fresh verification`;
      record(report, p, item.state, item.detail);
      await deps.storage.put({ journal });
      continue;
    }

    const resuming = item.state === 'started';
    item.state = 'started';
    if (p.key) state.ledger[p.key] = { status: 'started', at: deps.now() };
    await deps.storage.put({ journal, ledger: state.ledger });

    let outcome: ApplyOutcome;
    let retryable = false, keepPendingReply = false, definitelyNotApplied = false, recoveryDefer = false, ordinaryUnsent = false;
    try {
      const run = reportFailures(p, journal.items);
      const beforeReplyPost = item.recoveryResumeUrl || item.recoveryMatchedIds ? async () => { delete item.recoveryResumeUrl; delete item.recoveryMatchedIds; await deps.storage.put({ journal }); } : undefined;
      const mergeAct = p.action.kind === 'mergeEntry' ? p.action : null;
      const siblingPrs = mergeAct
        ? journal.memory.batches.find((b) => b.id === mergeAct.batchId)?.entries.filter((e) => !e.merged && e.pr !== mergeAct.pr).map((e) => ({ pr: e.pr, headSha: e.headSha }))
        : undefined;
      const deferMultiPrMerge = (siblingPrs?.length ?? 0) > 0;
      const untaggedReply = resuming && run.action.kind === 'comment' && run.action.inReplyTo !== null && !run.action.body.includes(`<!-- queue-bot:reply-to=${run.action.inReplyTo} -->`) ? run.action : null;
      const priorSameReplyCount = untaggedReply
        ? journal.items.slice(0, i).filter((it) => { const d = it.state === 'done' && it.prepared.action.kind === 'comment' && it.prepared.action.target === untaggedReply.target ? reportFailures(it.prepared, journal.items).action : null; return d?.kind === 'comment' && d.body === untaggedReply.body; }).length : 0;
      outcome = resuming ? await recoverAction(run, { ...ctx, recoveryResumeUrl: item.recoveryResumeUrl, recoveryMatchedIds: item.recoveryMatchedIds, beforeReplyPost, deferMultiPrMerge, siblingPrs, priorSameReplyCount }) : await executeAction(run, siblingPrs?.length ? { ...ctx, siblingPrs } : ctx);
    } catch (error) {
      // Budget/rate-limit/429/token errors fail before the write is sent; 502/503 and transport drops on reply comments defer to journal recovery so `checkReplyPosted` verifies delivery (#13786).
      const definitelyUnsent = error instanceof BudgetExceededError || error instanceof RateLimitError || (error instanceof GitHubApiError && error.status === 429) || isTokenAcquisitionError(error);
      const replyTo = p.action.kind === 'comment' ? p.action.inReplyTo : null;
      const isReplyComment = replyTo !== null;
      const permanent4xx = !isTokenAcquisitionError(error) && error instanceof GitHubApiError && error.status >= 400 && error.status < 500 && error.status !== 429;
      if (isReplyComment && !permanent4xx && (resuming || !definitelyUnsent)) recoveryDefer = true;
      else if (!resuming && replyTo !== null && definitelyUnsent && !hasPendingReply(state.cursor.pendingReplies, replyTo)) ordinaryUnsent = true;
      retryable = !isReplyComment || definitelyUnsent;
      keepPendingReply = isReplyComment && definitelyUnsent;
      definitelyNotApplied = definitelyUnsent || (error instanceof GitHubApiError && error.status >= 400 && error.status < 500 && (p.action.kind !== 'label' || p.action.remove.length === 0 || error.status !== 404));
      outcome = { status: 'failed', ...(p.action.kind === 'label' && !definitelyNotApplied ? { outcomeUnknown: true as const } : {}), detail: `${p.action.kind} failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    if ((ordinaryUnsent || recoveryDefer || (resuming && outcome.retryable === true)) && p.action.kind === 'comment' && p.action.inReplyTo !== null) {
      if (ordinaryUnsent) { item.state = 'pending'; if (p.key) delete state.ledger[p.key]; }
      if (!recoveryDefer && !ordinaryUnsent && outcome.recoveryResumeUrl) item.recoveryResumeUrl = outcome.recoveryResumeUrl; else delete item.recoveryResumeUrl;
      if (!recoveryDefer && !ordinaryUnsent && outcome.recoveryMatchedIds) item.recoveryMatchedIds = outcome.recoveryMatchedIds; else delete item.recoveryMatchedIds;
      await deps.storage.put({ journal, ledger: state.ledger });
      record(report, p, 'failed', outcome.detail);
      throw new Error(outcome.detail);
    }
    delete item.recoveryResumeUrl;
    delete item.recoveryMatchedIds;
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
    if (outcome.outcomeUnknown) item.outcomeUnknown = true;
    if (p.key) {
      if (retryable) delete state.ledger[p.key];
      else state.ledger[p.key] = { status: outcome.status, at: deps.now(), detail: outcome.detail.slice(0, 200) };
    }
    let cursorDirty = false;
    if (p.action.kind === 'label') {
      if (outcome.status === 'failed' && isHoldRemove(p.action)) failedHoldPrs.add(p.action.pr);
      if (journal.holdLabel && outcome.status === 'done') {
        if (p.action.add.includes(journal.holdLabel)) cursorDirty = promoteConfirmedHoldAdd(state, p.action.pr, i) || cursorDirty;
        if (p.action.remove.includes(journal.holdLabel)) {
          cursorDirty = recordConfirmedHoldRemove(state, p.action.pr, !outcome.absentRemovals?.includes(journal.holdLabel)) || cursorDirty;
        }
      } else if (journal.holdLabel && outcome.status === 'failed' && outcome.outcomeUnknown && (p.action.add.includes(journal.holdLabel) || p.action.remove.includes(journal.holdLabel))) {
        cursorDirty = invalidateAwaitingHoldBaseline(state, p.action.pr) || cursorDirty;
      }
      if (item.order && (outcome.status === 'done' || (outcome.status === 'failed' && !definitelyNotApplied))) {
        cursorDirty = recordAppliedOrder(state, item.order) || cursorDirty;
      }
    }
    if (p.action.kind === 'comment' && p.action.inReplyTo !== null && !keepPendingReply && !retryable) {
      cursorDirty = dropPendingReply(state, p.action.inReplyTo) || cursorDirty;
    }
    record(report, p, item.state, outcome.detail);
    report.facts.push(...(outcome.facts ?? []));
    await deps.storage.put({ journal, ledger: state.ledger, ...(cursorDirty ? { cursor: state.cursor } : {}) });
  }

  const clearedHoldAdds = clearAwaitingHoldAdds(state);
  state.memory = journal.memory;
  state.journal = null;
  state.ledger = pruneLedger(state.ledger, deps.now());
  await deps.storage.put({ memory: state.memory, journal: null, ledger: state.ledger, ...(clearedHoldAdds ? { cursor: state.cursor } : {}) });
}

/** Rewrites a command reply when any action in its `confirms` range failed or was skipped (except report-only `shadow`, #13224). */
function reportFailures(p: PreparedAction, items: Journal['items']): PreparedAction {
  const a = p.action;
  if (a.kind !== 'comment' || !a.confirms) return p;
  const confirmed = items.slice(a.confirms.from, a.confirms.to);
  const failed = confirmed.filter((it) => it.state === 'failed' || (it.state === 'skipped' && it.prepared.action.kind !== 'shadow'));
  if (failed.length === 0) return p;
  const errors = failed.map((it) => it.detail ?? it.state).join('; ');
  const text = failed.some((it) => it.outcomeUnknown)
    ? `\`${a.confirms.command}\` outcome could not be verified: ${errors}\n\nCheck the PR labels and comment again if needed.`
    : `\`${a.confirms.command}\` did not take effect: ${errors}\n\nComment again to retry.`;
  const hasTag = a.inReplyTo !== null && a.body.includes(`<!-- queue-bot:reply-to=${a.inReplyTo} -->`);
  return { ...p, action: { ...a, body: hasTag ? tagReply(safeReply(text), a.inReplyTo!) : safeReply(text) } };
}

function followUp(action: Extract<Action, { kind: 'alert' }>): Journal['items'][number] {
  return { prepared: { key: null, action }, state: 'pending' };
}

function record(report: TickReport, p: PreparedAction, status: string, detail: string): void {
  const a = p.action;
  const pr = 'pr' in a && typeof a.pr === 'number' ? a.pr : a.kind === 'buildBatch' ? (a.prs[0] ?? null) : null;
  const batchId = 'batchId' in a && typeof a.batchId === 'string' ? a.batchId : null;
  report.actions.push({ key: p.key, kind: a.kind, status, detail, pr, batchId });
}
