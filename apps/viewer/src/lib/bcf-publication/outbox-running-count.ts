/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light reactive counter of active BCF publications so `ActivityTrayButton`
 * does not pull `outbox-store`, `outbox-codec`, `draft-codec`, or `review/types`
 * into the initial startup bundle before any BCF publication work runs, while
 * still preserving read-only cross-tab badge visibility on cold tabs via
 * `content-boot.ts`.
 */

import { create } from 'zustand';
import { readContentRows, type ContentRow } from '../storage/content-database.js';

export interface BcfOutboxRunningRecord {
  readonly entries: ReadonlyArray<{ readonly state: string }>;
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
export function countSendingOutboxRows(rows: readonly Pick<ContentRow, 'deleted' | 'payload'>[]): number {
  let count = 0;
  for (const row of rows) {
    if (row.deleted || !row.payload || typeof row.payload !== 'object') continue;
    const entries = (row.payload as { entries?: unknown }).entries;
    if (!Array.isArray(entries)) continue;
    if (entries.some((entry) => entry && typeof entry === 'object' && (entry as { state?: unknown }).state === 'sending')) {
      count += 1;
    }
  }
  return count;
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
 * Create a generation-guarded, strictly read-only cold-tab refresher that
 * inspects raw `bcfOutbox` rows and updates the running badge count without
 * importing `outbox-store.ts` or invoking `initializeBcfOutbox()` recovery
 * (which uses tab-local `inFlightEntries` and must never run in response to
 * another tab's active publication).
 */
export function createColdOutboxRunningCountRefresher(
  readRows: () => Promise<readonly Pick<ContentRow, 'deleted' | 'payload'>[]>,
  setCount: (next: number) => void,
  isStoreLoaded: () => boolean,
) {
  let generation = 0;

  return function refreshColdBcfOutboxRunningCount(): Promise<number> {
    if (isStoreLoaded()) return Promise.resolve(useBcfOutboxRunningCount.getState());
    const token = ++generation;
    return readRows()
      .then((rows) => {
        if (isStoreLoaded() || token !== generation) return useBcfOutboxRunningCount.getState();
        const next = countSendingOutboxRows(rows);
        setCount(next);
        return next;
      })
      .catch((error: unknown) => {
        console.warn('[BCF outbox] Could not inspect cold outbox running count:', error);
        return 0;
      });
  };
}

/**
 * Strictly read-only refresh of the running publication badge on a cold tab
 * before `outbox-store.ts` has loaded (invoked by `content-boot.ts` on boot,
 * focus, and cross-tab `BroadcastChannel` `'bcfOutbox'` notifications).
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
