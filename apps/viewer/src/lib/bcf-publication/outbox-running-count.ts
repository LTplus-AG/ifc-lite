/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light reactive counter of active BCF publications so `ActivityTrayButton`
 * does not pull `outbox-store`, `outbox-codec`, `draft-codec`, or `review/types`
 * into the initial startup bundle before any BCF publication work runs, while
 * still preserving cross-tab badge visibility and scoped orphaned panel-send
 * recovery on cold tabs via `content-boot.ts`.
 */

import { create } from 'zustand';
import { readContentRows, type ContentRow } from '../storage/content-database.js';
import { heldLocks } from '../storage/in-use-lock.js';

export interface BcfOutboxRunningRecord {
  readonly entries: ReadonlyArray<{ readonly state: string }>;
}

export type ColdOutboxRow = Pick<ContentRow, 'deleted' | 'payload'> & {
  readonly id?: string;
};

export interface SendingOutboxSummary {
  /** Rows that should count as running on a cold tab (live cross-tab sends, or unverifiable without Web Locks). */
  readonly running: number;
  /** Panel `'sending'` row ids whose Web Lock is not held (orphaned after a crash/close). */
  readonly orphanedPanelIds: readonly string[];
}

export interface ColdOutboxRunningCountOptions {
  /** Query currently held Web Lock names, or return `null` when Web Locks are unavailable. */
  readonly getHeldLocks?: () => Promise<ReadonlySet<string | undefined> | null>;
  /** Lazily recover unheld orphaned panel `'sending'` rows without touching live cross-tab sends. */
  readonly recoverOrphaned?: (orphanedPanelIds: readonly string[]) => Promise<unknown> | unknown;
}

const PANEL_LOCK_PREFIX = 'ifc-lite:bcf-panel:';

/** Web Lock name held by an active panel publication for `id`. */
export function panelLockName(id: string): string {
  return `${PANEL_LOCK_PREFIX}${id}`;
}

function rowSendingOriginAndId(
  row: ColdOutboxRow,
): { readonly origin: unknown; readonly id: string | null } | null {
  if (row.deleted || !row.payload || typeof row.payload !== 'object') return null;
  const payload = row.payload as { id?: unknown; origin?: unknown; entries?: unknown };
  if (!Array.isArray(payload.entries)) return null;
  const hasSending = payload.entries.some(
    (entry) => entry && typeof entry === 'object' && (entry as { state?: unknown }).state === 'sending',
  );
  if (!hasSending) return null;
  const id = typeof payload.id === 'string' && payload.id.length > 0
    ? payload.id
    : typeof row.id === 'string' && row.id.length > 0
      ? row.id
      : null;
  return { origin: payload.origin, id };
}

/** Count publication records that currently have at least one entry in `'sending'`. */
export function countRunningBcfPublications(records: readonly BcfOutboxRunningRecord[]): number {
  let count = 0;
  for (const record of records) {
    if (record.entries.some((entry) => entry.state === 'sending')) count += 1;
  }
  return count;
}

/** Count raw non-deleted `bcfOutbox` IndexedDB rows containing any `'sending'` entry. */
export function countSendingOutboxRows(rows: readonly ColdOutboxRow[]): number {
  let count = 0;
  for (const row of rows) {
    if (rowSendingOriginAndId(row) !== null) count += 1;
  }
  return count;
}

/**
 * Classify raw `bcfOutbox` `'sending'` rows using held Web Locks:
 * - Held panel locks are live cross-tab panel sends (counted as running, untouched).
 * - Unheld panel rows are orphaned crashed panel sends (excluded from running count,
 *   returned in `orphanedPanelIds` for scoped lock-guarded lazy recovery).
 * - Non-panel rows (`'draft'` / `'flow'`), or panel rows when Web Locks cannot be queried,
 *   stay read-only in `running` so another tab's live send is never disturbed.
 */
export function inspectSendingOutboxRows(
  rows: readonly ColdOutboxRow[],
  heldLockNames: ReadonlySet<string | undefined> | null,
): SendingOutboxSummary {
  let running = 0;
  const orphanedPanelIds: string[] = [];
  for (const row of rows) {
    const info = rowSendingOriginAndId(row);
    if (!info) continue;
    if (info.origin === 'panel' && info.id !== null && heldLockNames !== null) {
      if (heldLockNames.has(panelLockName(info.id))) {
        running += 1;
      } else {
        orphanedPanelIds.push(info.id);
      }
      continue;
    }
    running += 1;
  }
  return { running, orphanedPanelIds };
}

function hasPanelSendingOutboxRow(rows: readonly ColdOutboxRow[]): boolean {
  return rows.some((row) => {
    const info = rowSendingOriginAndId(row);
    return info !== null && info.origin === 'panel' && info.id !== null;
  });
}

async function readHeldLockNames(): Promise<ReadonlySet<string | undefined> | null> {
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof locks.query !== 'function') return null;
  try {
    return await heldLocks(locks);
  } catch (error: unknown) {
    console.warn('[BCF outbox] Could not inspect held Web Locks:', error);
    return null;
  }
}

async function recoverOrphanedPanelOutbox(orphanedPanelIds: readonly string[]): Promise<void> {
  if (orphanedPanelIds.length === 0) return;
  const { recoverOrphanedPanelPublications } = await import('./outbox-panel-recovery.js');
  await recoverOrphanedPanelPublications(orphanedPanelIds);
}

export const useBcfOutboxRunningCount = create<number>(() => 0);

let outboxStoreLoaded = false;

/** Called once when `outbox-store.ts` evaluates and takes authoritative ownership of the counter. */
export function markBcfOutboxStoreLoaded(): void {
  outboxStoreLoaded = true;
}

/** Synchronize the boot-light counter from `useBcfOutbox`'s entries. */
export function syncBcfOutboxRunningCount(records: readonly BcfOutboxRunningRecord[]): void {
  const next = countRunningBcfPublications(records);
  if (useBcfOutboxRunningCount.getState() !== next) {
    useBcfOutboxRunningCount.setState(next);
  }
}

/**
 * Create a generation-guarded cold-tab refresher that inspects raw `bcfOutbox`
 * rows and held Web Locks: live cross-tab sends update the running badge
 * read-only without importing `outbox-store.ts`, while unheld orphaned panel
 * `'sending'` rows lazily trigger scoped per-panel recovery without
 * auto-activating `outbox-store.ts` or touching live cross-tab `draft`/`flow` sends.
 */
export function createColdOutboxRunningCountRefresher(
  readRows: () => Promise<readonly ColdOutboxRow[]>,
  setCount: (next: number) => void,
  isStoreLoaded: () => boolean,
  options: ColdOutboxRunningCountOptions = {},
) {
  const getHeldLocks = options.getHeldLocks ?? readHeldLockNames;
  const recoverOrphaned = options.recoverOrphaned ?? recoverOrphanedPanelOutbox;
  let generation = 0;
  let recoveryInFlight: Promise<void> | null = null;
  const pendingOrphanIds = new Set<string>();
  const recoveringOrphanIds = new Set<string>();

  const startRecoveryDrain = (): Promise<void> => {
    const run = (async () => {
      while (pendingOrphanIds.size > 0) {
        if (isStoreLoaded()) {
          pendingOrphanIds.clear();
          break;
        }
        const batch = [...pendingOrphanIds];
        pendingOrphanIds.clear();
        for (const id of batch) recoveringOrphanIds.add(id);
        try {
          await recoverOrphaned(batch);
        } catch (error: unknown) {
          console.warn('[BCF outbox] Could not recover orphaned panel publication:', error);
        } finally {
          for (const id of batch) recoveringOrphanIds.delete(id);
        }
      }
    })().finally(() => {
      if (recoveryInFlight === run) {
        recoveryInFlight = pendingOrphanIds.size > 0 && !isStoreLoaded() ? startRecoveryDrain() : null;
      }
    });
    return run;
  };

  return async function refreshColdBcfOutboxRunningCount(): Promise<number> {
    if (isStoreLoaded()) return useBcfOutboxRunningCount.getState();
    const token = ++generation;
    try {
      const rows = await readRows();
      if (isStoreLoaded() || token !== generation) return useBcfOutboxRunningCount.getState();
      let heldLockNames: ReadonlySet<string | undefined> | null = null;
      if (hasPanelSendingOutboxRow(rows)) {
        try {
          heldLockNames = await getHeldLocks();
        } catch (error: unknown) {
          console.warn('[BCF outbox] Could not inspect held Web Locks:', error);
          heldLockNames = null;
        }
      }
      if (isStoreLoaded() || token !== generation) return useBcfOutboxRunningCount.getState();
      const summary = inspectSendingOutboxRows(rows, heldLockNames);
      setCount(summary.running);
      if (summary.orphanedPanelIds.length > 0 && !isStoreLoaded()) {
        for (const id of summary.orphanedPanelIds) {
          if (!recoveringOrphanIds.has(id)) pendingOrphanIds.add(id);
        }
        if (!recoveryInFlight && pendingOrphanIds.size > 0) {
          recoveryInFlight = startRecoveryDrain();
        }
        while (recoveryInFlight) {
          await recoveryInFlight;
        }
      }
      return summary.running;
    } catch (error: unknown) {
      console.warn('[BCF outbox] Could not inspect cold outbox running count:', error);
      return 0;
    }
  };
}

/**
 * Cold-tab refresh of the running publication badge before `outbox-store.ts`
 * has loaded (invoked by `content-boot.ts` on boot, focus, and cross-tab
 * `BroadcastChannel` `'bcfOutbox'` notifications).
 */
export const refreshColdBcfOutboxRunningCount = createColdOutboxRunningCountRefresher(
  () => (typeof indexedDB === 'undefined' ? Promise.resolve([]) : readContentRows('bcfOutbox')),
  (next) => {
    if (useBcfOutboxRunningCount.getState() !== next) {
      useBcfOutboxRunningCount.setState(next);
    }
  },
  () => outboxStoreLoaded,
);
