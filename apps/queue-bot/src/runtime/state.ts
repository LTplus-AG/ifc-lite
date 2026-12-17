/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the Durable Object keeps in storage, and the journal that makes a tick
 * survive a restart.
 *
 * Keys:
 * - `memory`   the core's `DoMemory` as of the last finished tick.
 * - `journal`  the tick in progress: the stepped memory and every prepared
 *              action with its state. Written before the first side effect
 *              and after each one, so a restart resumes instead of re-planning.
 * - `ledger`   idempotency keys `(batchId, pr, headSha, kind)` of mutating
 *              actions and how they ended, kept 7 days (at most 400). A key
 *              that is done or failed is never executed again.
 * - `cursor`   which `/queue` comments were already handed to a tick.
 * - `status`   the snapshot `/status` serves.
 * - `overrides` maintainer switches set through `/control`.
 *
 * Every write that must agree with another goes in one multi-key `put`,
 * which Cloudflare applies atomically.
 */

import { commandLines, commandVerb, grokRunOf, orderCommands } from '../core/commands.js';
import { emptyMemory, type Command, type DoMemory, type Millis, type PrState, type World } from '../core/world.js';
import type { OutcomeStatus, PreparedAction } from '../github/apply-types.js';
import { appliedRelativeTo, conflictGroup, EVICTED_RANGES_MAX, hasIdInRanges, hasNewSafeguard, isPromotedHoldContinuous, mergeIdRanges, removeIdFromRanges, snapshotSafeguards } from '../github/comment-cursor.js';
import { FLOORS_MAX, type CommandCursor, type PendingCommand } from '../github/comment-read.js';
import { applyHoldAddToHeldAt, applyHoldRemoveToHeldAt, clearAwaitingHoldOnHeldAt, invalidateAwaitingHoldOnHeldAt, type HoldLabelInfo } from '../github/hold-continuity.js';
import type { DoStorage } from './cf.js';

export type ItemState = 'pending' | 'started' | OutcomeStatus;

export interface JournalItem {
  prepared: PreparedAction;
  state: ItemState;
  detail?: string;
  /** `appliedOrder` entry recorded once a journaled label mutation succeeds or ends ambiguously (#13786). */
  order?: { key: string; at: Millis; id: number };
  recoveryResumeUrl?: string;
  recoveryMatchedIds?: number[];
  outcomeUnknown?: true;
}

export interface Journal {
  tickId: string;
  startedAt: Millis;
  /** The policy's control issue at plan time (alerts go there; 0: none). */
  controlIssue: number;
  /** The policy's hold label at plan time, so confirmed label writes can promote `awaitingHoldAdd` (#13786). */
  holdLabel?: string;
  memory: DoMemory;
  items: JournalItem[];
}

export interface LedgerEntry {
  status: 'started' | OutcomeStatus;
  at: Millis;
  detail?: string;
}

export interface StatusSnapshot {
  at: Millis;
  ok: boolean;
  error: string | null;
  requests: number;
  switches: World['switches'] | null;
  baseSha: string | null;
  pause: DoMemory['pause'];
  batches: Array<{ id: string; ref: string; status: string; prs: number[]; testingSince: Millis | null }>;
  checks: Record<string, { status: string; title: string }>;
  actions: number;
  shadowed: number;
  holdLabel: string | null;
  /** The policy's control issue at the last read (stop pages go there; 0 or missing: none). */
  controlIssue?: number;
  /** When the current stretch of failing ticks began (null or missing: the last tick was ok), and whether it paged. */
  failingSince?: Millis | null;
  stopPaged?: boolean;
}

export interface Overrides {
  /** Set by `/control grok-halt`; cleared only by `grok-enable` from a maintainer token. */
  grokHalted: boolean;
}

export interface RuntimeState {
  memory: DoMemory;
  journal: Journal | null;
  ledger: Record<string, LedgerEntry>;
  cursor: CommandCursor;
  status: StatusSnapshot | null;
  overrides: Overrides;
}

export const LEDGER_TTL_MS = 7 * 24 * 3600 * 1000, LEDGER_MAX = 400, CURSOR_MAX = 500, PENDING_MAX = 50;

export async function loadState(storage: DoStorage, now: Millis): Promise<RuntimeState> {
  const [memory, journal, ledger, cursor, status, overrides] = await Promise.all([
    storage.get<DoMemory>('memory'),
    storage.get<Journal | null>('journal'),
    storage.get<Record<string, LedgerEntry>>('ledger'),
    storage.get<CommandCursor>('cursor'),
    storage.get<StatusSnapshot | null>('status'),
    storage.get<Overrides>('overrides'),
  ]);
  return {
    memory: memory ?? emptyMemory(),
    journal: journal ?? null,
    ledger: ledger ?? {},
    // First boot: comments written before now are history, not commands (`boot` anchors `since` to GitHub's HTTP Date).
    cursor: cursor ?? { since: now, seen: [], boot: true },
    status: status ?? null,
    overrides: overrides ?? { grokHalted: false },
  };
}

export function pruneLedger(ledger: Record<string, LedgerEntry>, now: Millis): Record<string, LedgerEntry> {
  const live = Object.entries(ledger)
    .filter(([, e]) => now - e.at < LEDGER_TTL_MS)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, LEDGER_MAX);
  return Object.fromEntries(live);
}

export interface CursorAdvance {
  cursor: CommandCursor;
  /** Commands evicted by `PENDING_MAX`: marked seen so they are never re-read, and answered once with a retry reply (#13786). */
  evicted: Command[];
}

/** Marks read commands handed over; evicts oldest waiting before held past `PENDING_MAX` (#13724, #13786). */
export interface AdvanceSafeguardContext {
  preMemory: DoMemory;
  postMemory: DoMemory;
  prs: readonly PrState[];
  holdLabel: string;
  labelsComplete?: ReadonlySet<number>;
  addedHoldIdxByCmd?: ReadonlyMap<number, number>;
  controlIssue?: number;
  retiredIds?: readonly number[];
  pendingLabelIds?: readonly number[];
  holdInfo?: ReadonlyMap<number, HoldLabelInfo>;
}

export function advanceCursor(
  cursor: CommandCursor,
  commands: readonly PendingCommand[],
  deferred: readonly number[],
  heldIds: readonly number[] = [],
  expiredIds: readonly number[] = [],
  appliedIds: readonly number[] = [],
  safeguards?: AdvanceSafeguardContext,
): CursorAdvance {
  const seen = [...cursor.seen];
  const seenSet = new Set(seen);
  const deferredSet = new Set(deferred);
  const heldSet = new Set(heldIds);
  const appliedSet = new Set(appliedIds);
  const plannedAppliedSet = new Set([...appliedIds, ...(safeguards?.pendingLabelIds ?? [])]);
  const appliedByTarget = new Map<number | 'control', Command[]>();
  for (const c of orderCommands(commands.filter((x) => !deferredSet.has(x.commentId) && plannedAppliedSet.has(x.commentId)))) {
    const list = appliedByTarget.get(c.target);
    if (list) list.push(c);
    else appliedByTarget.set(c.target, [c]);
  }
  const appliedOrder: Record<string, { at: Millis; id: number }> = { ...cursor.appliedOrder };
  const waiting: PendingCommand[] = [];
  const held: PendingCommand[] = [];
  const queued = new Set<number>();
  for (const c of commands) {
    if (deferredSet.has(c.commentId)) {
      if (queued.has(c.commentId)) continue;
      queued.add(c.commentId);
      const compact: PendingCommand = { ...c, grokRun: grokRunOf(c), body: commandLines(c.body).join('\n').slice(0, 500) };
      const isHeld = heldSet.has(c.commentId);
      let heldAt = c.heldAt;
      if (safeguards) {
        const snap = snapshotSafeguards(safeguards.preMemory, c.target, safeguards.prs, safeguards.holdLabel, safeguards.labelsComplete, safeguards.controlIssue, safeguards.holdInfo);
        const targetApplied = appliedByTarget.get(c.target);
        if (typeof c.target === 'number') {
          let addIdx: number | undefined;
          let hasOlderHold = false;
          for (const a of targetApplied ?? []) {
            if (a.createdAt > c.createdAt || (a.createdAt === c.createdAt && a.commentId >= c.commentId)) continue;
            if (commandVerb(a.body) !== 'hold') continue;
            hasOlderHold = true;
            const idx = safeguards.addedHoldIdxByCmd?.get(a.commentId);
            if (idx !== undefined) addIdx = idx;
          }
          if (hasOlderHold && (safeguards.addedHoldIdxByCmd === undefined || addIdx !== undefined)) {
            snap.awaitingHoldAdd = true;
            if (addIdx !== undefined) snap.awaitingHoldAddIdx = addIdx;
            const info = safeguards.holdInfo?.get(c.target);
            if (snap.holdLabel !== undefined && info?.applyCount !== undefined) { snap.holdCountBeforeAdd = info.applyCount; snap.holdUnlabeledBeforeAdd = info.unlabeledCount ?? 0; }
            if (snap.holdLabel !== undefined && info?.filteredCount !== undefined) snap.holdFilteredBeforeAdd = info.filteredCount;
          }
        }
        const newManual = c.target === 'control' && safeguards.postMemory.pause.manual !== null && safeguards.postMemory.pause.manual.since !== safeguards.preMemory.pause.manual?.since ? safeguards.postMemory.pause.manual.since : undefined;
        if (newManual !== undefined) {
          const rel = appliedRelativeTo(targetApplied, 'pause-manual', c.createdAt, c.commentId);
          if (rel.lastBeforeVerb === 'pause' && !rel.hasAfter) { snap.manual = newManual; snap.manualFromOlderCmd = true; }
        }
        const unknownPrLabels = typeof c.target === 'number' && safeguards.labelsComplete !== undefined && !safeguards.labelsComplete.has(c.target);
        if (heldAt !== undefined) {
          if (heldAt.holdLabel !== false && snap.holdLabel === false) {
            const { holdToken: _t, promotedHoldAdd: _p, holdFromOlderCmd: _o, holdCountBeforeAdd: _c, holdUnlabeledBeforeAdd: _u, holdFilteredBeforeAdd: _f, awaitingRestHold: _a, ...rest } = heldAt;
            heldAt = { ...rest, holdLabel: false };
          } else if (heldAt.promotedHoldAdd && snap.holdLabel === true && snap.holdToken !== undefined && typeof c.target === 'number' && isPromotedHoldContinuous(heldAt, safeguards.holdInfo?.get(c.target))) {
            const { promotedHoldAdd: _p, holdCountBeforeAdd: _c, holdUnlabeledBeforeAdd: _u, holdFilteredBeforeAdd: _f, ...rest } = heldAt;
            heldAt = { ...rest, holdToken: snap.holdToken, holdFromOlderCmd: true };
          }
          if (snap.awaitingHoldAdd) {
            heldAt = { ...heldAt, awaitingHoldAdd: true, ...(snap.awaitingHoldAddIdx !== undefined ? { awaitingHoldAddIdx: snap.awaitingHoldAddIdx } : {}), ...(snap.holdCountBeforeAdd !== undefined ? { holdCountBeforeAdd: snap.holdCountBeforeAdd, holdUnlabeledBeforeAdd: snap.holdUnlabeledBeforeAdd } : {}), ...(snap.holdFilteredBeforeAdd !== undefined ? { holdFilteredBeforeAdd: snap.holdFilteredBeforeAdd } : {}) };
          }
          if (snap.manualFromOlderCmd && snap.manual !== undefined) heldAt = { ...heldAt, manual: snap.manual, manualFromOlderCmd: true };
        } else if (isHeld || unknownPrLabels || Object.keys(snap).length > 0 || hasNewSafeguard(safeguards.preMemory, safeguards.postMemory, c.target)) {
          heldAt = snap;
        }
      }
      if (isHeld) {
        held.push({ ...compact, held: true, ...(heldAt !== undefined ? { heldAt } : {}) });
      } else {
        delete compact.held;
        if (heldAt !== undefined) compact.heldAt = heldAt;
        else delete compact.heldAt;
        waiting.push(compact);
      }
    } else {
      if (appliedSet.has(c.commentId)) {
        const group = conflictGroup(c.body);
        if (group) {
          const key = `${c.target}:${group}`;
          const prev = appliedOrder[key];
          if (!prev || c.createdAt > prev.at || (c.createdAt === prev.at && c.commentId > prev.id)) {
            appliedOrder[key] = { at: c.createdAt, id: c.commentId };
          }
        }
      }
      if (!seenSet.has(c.commentId)) {
        seenSet.add(c.commentId);
        seen.push(c.commentId);
      }
    }
  }
  for (const id of safeguards?.retiredIds ?? []) {
    if (!seenSet.has(id)) {
      seenSet.add(id);
      seen.push(id);
    }
  }
  const orderedWaiting = orderCommands(waiting) as PendingCommand[];
  const orderedHeld = orderCommands(held) as PendingCommand[];
  const evicted: Command[] = [];
  let drop = Math.max(0, orderedWaiting.length + orderedHeld.length - PENDING_MAX);
  if (drop > 0) {
    const dropWaiting = Math.min(orderedWaiting.length, drop);
    evicted.push(...orderedWaiting.splice(0, dropWaiting));
    drop -= dropWaiting;
    if (drop > 0) evicted.push(...orderedHeld.splice(0, drop));
    for (const c of evicted) {
      if (!seenSet.has(c.commentId)) {
        seenSet.add(c.commentId);
        seen.push(c.commentId);
      }
    }
  }
  const mergedEvicted = mergeIdRanges(cursor.evictedIds, [...expiredIds, ...evicted.map((c) => c.commentId)]);
  const evictedIds = mergedEvicted.length > EVICTED_RANGES_MAX ? mergedEvicted.slice(-EVICTED_RANGES_MAX) : mergedEvicted;
  let discardedFloor = cursor.discardedFloor;
  if (mergedEvicted.length > EVICTED_RANGES_MAX) {
    const droppedMax = mergedEvicted[mergedEvicted.length - EVICTED_RANGES_MAX - 1][1];
    discardedFloor = Math.max(discardedFloor ?? 0, droppedMax);
  }
  const heldTargets = new Set(orderedHeld.map((c) => String(c.target)));
  const appliedEntries = Object.entries(appliedOrder)
    .filter(([k]) => heldTargets.has(k.slice(0, k.indexOf(':'))))
    .sort(([, a], [, b]) => b.at - a.at || b.id - a.id)
    .slice(0, FLOORS_MAX);
  // Evicted/expired ids are already persisted in `evictedIds`/`discardedFloor`, so drop them from `seen` first on
  // rollover; any applied ids that still roll off `seen` are preserved in `seenRanges`/`seenFloor` so they never replay (#13786).
  let trimmedSeen = seen;
  const rolledOff: number[] = [];
  if (trimmedSeen.length > CURSOR_MAX) {
    let dropSeen = trimmedSeen.length - CURSOR_MAX;
    trimmedSeen = trimmedSeen.filter((id) => {
      if (dropSeen > 0 && (hasIdInRanges(evictedIds, id) || (discardedFloor !== undefined && id <= discardedFloor))) {
        dropSeen--;
        return false;
      }
      return true;
    });
    if (trimmedSeen.length > CURSOR_MAX) {
      rolledOff.push(...trimmedSeen.slice(0, trimmedSeen.length - CURSOR_MAX));
      trimmedSeen = trimmedSeen.slice(-CURSOR_MAX);
    }
  }
  const mergedSeen = mergeIdRanges(cursor.seenRanges, rolledOff);
  const seenRanges = mergedSeen.length > EVICTED_RANGES_MAX ? mergedSeen.slice(-EVICTED_RANGES_MAX) : mergedSeen;
  let seenFloor = cursor.seenFloor;
  if (mergedSeen.length > EVICTED_RANGES_MAX) {
    seenFloor = Math.max(seenFloor ?? 0, mergedSeen[mergedSeen.length - EVICTED_RANGES_MAX - 1][1]);
  }
  const pending = orderCommands([...orderedWaiting, ...orderedHeld]) as PendingCommand[];
  return {
    cursor: {
      since: cursor.since,
      seen: trimmedSeen,
      ...(pending.length > 0 ? { pending } : {}),
      ...(seenRanges.length > 0 ? { seenRanges } : {}),
      ...(seenFloor !== undefined ? { seenFloor } : {}),
      ...(evictedIds.length > 0 ? { evictedIds } : {}),
      ...(discardedFloor !== undefined ? { discardedFloor } : {}),
      ...(appliedEntries.length > 0 ? { appliedOrder: Object.fromEntries(appliedEntries) } : {}),
    },
    evicted,
  };
}

export function dropPendingReply(state: RuntimeState, inReplyTo: number): boolean {
  const list = state.cursor.pendingReplies;
  if (!list?.some((g) => hasIdInRanges(g.ids, inReplyTo))) return false;
  const next = list.map((g) => ({ ...g, ids: removeIdFromRanges(g.ids, inReplyTo) })).filter((g) => g.ids.length > 0);
  state.cursor = next.length > 0 ? { ...state.cursor, pendingReplies: next } : (({ pendingReplies: _p, ...rest }) => rest)(state.cursor);
  return true;
}

export function recordConfirmedHoldRemove(state: RuntimeState, pr: number, confirmedRemoved = true): boolean {
  const pending = state.cursor.pending;
  if (!pending?.some((c) => c.target === pr && c.heldAt !== undefined && (c.heldAt.holdLabel !== false || c.heldAt.awaitingHoldAdd))) return false;
  state.cursor = {
    ...state.cursor,
    pending: pending.map((c) =>
      c.target !== pr || c.heldAt === undefined || (c.heldAt.holdLabel === false && !c.heldAt.awaitingHoldAdd)
        ? c
        : { ...c, heldAt: applyHoldRemoveToHeldAt(c.heldAt, confirmedRemoved) },
    ),
  };
  return true;
}

export function promoteConfirmedHoldAdd(state: RuntimeState, pr: number, itemIdx?: number): boolean {
  const pending = state.cursor.pending;
  if (!pending?.some((c) => c.target === pr && c.heldAt?.awaitingHoldAdd)) return false;
  state.cursor = {
    ...state.cursor,
    pending: pending.map((c) => (c.target !== pr || !c.heldAt?.awaitingHoldAdd ? c : { ...c, heldAt: applyHoldAddToHeldAt(c.heldAt, itemIdx) })),
  };
  return true;
}

export function invalidateAwaitingHoldBaseline(state: RuntimeState, pr: number): boolean {
  const pending = state.cursor.pending;
  if (!pending?.some((c) => c.target === pr && c.heldAt?.awaitingHoldAdd)) return false;
  state.cursor = {
    ...state.cursor,
    pending: pending.map((c) => (c.target !== pr || !c.heldAt?.awaitingHoldAdd ? c : { ...c, heldAt: invalidateAwaitingHoldOnHeldAt(c.heldAt) })),
  };
  return true;
}

export function recordAppliedOrder(state: RuntimeState, order: { key: string; at: Millis; id: number }): boolean {
  const target = order.key.slice(0, order.key.indexOf(':'));
  if (!state.cursor.pending?.some((c) => String(c.target) === target)) return false;
  const prev = state.cursor.appliedOrder?.[order.key];
  if (prev && (order.at < prev.at || (order.at === prev.at && order.id <= prev.id))) return false;
  state.cursor = { ...state.cursor, appliedOrder: { ...state.cursor.appliedOrder, [order.key]: { at: order.at, id: order.id } } };
  return true;
}

export function clearAwaitingHoldAdds(state: RuntimeState): boolean {
  const pending = state.cursor.pending;
  if (!pending?.some((c) => c.heldAt?.awaitingHoldAdd)) return false;
  state.cursor = {
    ...state.cursor,
    pending: pending.map((c) => (!c.heldAt?.awaitingHoldAdd ? c : { ...c, heldAt: clearAwaitingHoldOnHeldAt(c.heldAt) })),
  };
  return true;
}

export function snapshot(memory: DoMemory, at: Millis, extra: Pick<StatusSnapshot, 'ok' | 'error' | 'requests' | 'switches' | 'actions' | 'shadowed' | 'holdLabel' | 'controlIssue' | 'failingSince' | 'stopPaged'>): StatusSnapshot {
  const checks: StatusSnapshot['checks'] = {};
  for (const [pr, c] of Object.entries(memory.lastCheck)) checks[pr] = { status: c.status, title: c.title };
  return {
    at,
    ...extra,
    baseSha: memory.baseSha,
    pause: memory.pause,
    batches: memory.batches.map((b) => ({ id: b.id, ref: b.ref, status: b.status, prs: b.entries.map((e) => e.pr), testingSince: b.testingSince })),
    checks,
  };
}

/** Work that warrants the 5 s cadence: active batches, admitted PRs, or open decisions with deadlines. */
export function hasPendingWork(memory: DoMemory): boolean {
  if (memory.pause.safety) return false;
  if (memory.pause.manual) return memory.batches.length > 0;
  return memory.batches.length > 0 || Object.values(memory.entries).some((e) => e.admitted) || memory.decisions.some((d) => d.answer === null && d.deadline !== null);
}
