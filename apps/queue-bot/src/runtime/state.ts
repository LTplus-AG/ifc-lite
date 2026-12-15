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

import { commandText, grokRunOf } from '../core/commands.js';
import { emptyMemory, type Command, type DoMemory, type Millis, type World } from '../core/world.js';
import type { OutcomeStatus, PreparedAction } from '../github/apply-types.js';
import type { CommandCursor } from '../github/read-world.js';
import type { DoStorage } from './cf.js';

export type ItemState = 'pending' | 'started' | OutcomeStatus;

export interface JournalItem {
  prepared: PreparedAction;
  state: ItemState;
  detail?: string;
}

export interface Journal {
  tickId: string;
  startedAt: Millis;
  /** The policy's control issue at plan time (alerts go there; 0: none). */
  controlIssue: number;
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

export const LEDGER_TTL_MS = 7 * 24 * 3600 * 1000;
export const LEDGER_MAX = 400;
export const CURSOR_MAX = 500;
export const PENDING_MAX = 50;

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
    // First boot: comments written before now are history, not commands.
    cursor: cursor ?? { since: now, seen: [] },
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

/**
 * Marks the read commands as handed over, except the deferred ones, which are kept with only their command line, so
 * they apply later without a re-read that newer comments could push out of the window (#13724). Keeps the newest ids.
 */
export function advanceCursor(cursor: CommandCursor, commands: readonly Command[], deferred: readonly number[]): CommandCursor {
  const handed = commands.filter((c) => !deferred.includes(c.commentId)).map((c) => c.commentId);
  const seen = [...cursor.seen, ...handed.filter((id) => !cursor.seen.includes(id))].slice(-CURSOR_MAX);
  const pending = commands
    .filter((c) => deferred.includes(c.commentId))
    .slice(-PENDING_MAX)
    .map((c) => ({ ...c, grokRun: grokRunOf(c), body: commandText(c.body).find((l) => /^\s*\/queue(\s|$)/i.test(l))?.slice(0, 500) ?? '' }));
  return { since: cursor.since, seen, ...(pending.length > 0 ? { pending } : {}) };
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

/**
 * Work that warrants the 5 s cadence: batches in flight, admitted PRs, or a
 * decision whose deadline will fire. A safety pause idles at 60 s: nothing
 * moves until a human lifts it, and that pokes the object. A manual pause
 * keeps the fast cadence only while batches are still finishing.
 */
export function hasPendingWork(memory: DoMemory): boolean {
  if (memory.pause.safety) return false;
  // Manually paused: running batches still finish and merge, nothing new starts.
  if (memory.pause.manual) return memory.batches.length > 0;
  if (memory.batches.length > 0) return true;
  if (Object.values(memory.entries).some((e) => e.admitted)) return true;
  return memory.decisions.some((d) => d.answer === null && d.deadline !== null);
}
