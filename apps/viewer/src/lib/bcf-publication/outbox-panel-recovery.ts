/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scoped lock-guarded outbox persistence and orphaned-panel recovery.
 *
 * Kept separate from `outbox-store.ts` so cold tabs can recover unheld orphaned
 * `origin: 'panel'` `'sending'` rows under their per-topic Web Lock without
 * importing `outbox-store.ts`, registering `bcfOutboxLibrary`, or triggering
 * broad `initializeBcfOutbox()` auto-activation (which scans all records and
 * would mark another tab's live `draft`/`flow` `'sending'` row as `'uncertain'`).
 */

import { readContentRows, writeContent } from '../storage/content-database.js';
import { whenUnused } from '../storage/in-use-lock.js';
import { decodePublication } from './outbox-codec.js';
import { panelLockName } from './outbox-running-count.js';
import { recoverInterrupted } from './outbox-state.js';
import type { BcfPublication } from './outbox-types.js';

const EMPTY_IN_FLIGHT: ReadonlySet<string> = new Set();

export interface MutatePublicationRowOptions {
  /** Optional post-commit callback (e.g. `bcfOutboxLibrary.refresh` when `outbox-store` is loaded). */
  readonly onCommitted?: () => void;
}

/**
 * Apply `change` to the committed `bcfOutbox` record with compare-and-swap,
 * re-reading on a concurrent write. `change` returns `null` to leave the row
 * unchanged. Resolves to the committed record, or `null` when storage refused
 * (the caller must then not dispatch).
 */
export async function mutatePublicationRow(
  id: string,
  change: (current: BcfPublication | undefined) => BcfPublication | null,
  options?: MutatePublicationRowOptions,
): Promise<BcfPublication | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    let current: BcfPublication | undefined;
    let revision = 0;
    try {
      const rows = await readContentRows('bcfOutbox');
      const row = rows.find((item) => item.id === id);
      revision = row?.revision ?? 0;
      if (row && !row.deleted) {
        const record = decodePublication(row.payload);
        if (!record) {
          console.warn('[BCF outbox] Stored publication record is unreadable; refusing to overwrite history');
          return null;
        }
        current = record;
      }
    } catch (error) {
      console.warn('[BCF outbox] Could not read the publication record', error);
      return null;
    }
    const next = change(current);
    if (!next) return current ?? null;
    const validated = decodePublication(next);
    if (!validated) {
      console.warn('[BCF outbox] Refusing to persist unreadable publication record');
      return null;
    }
    const result = await writeContent('bcfOutbox', id, validated, revision);
    if (result.ok) {
      options?.onCommitted?.();
      return validated;
    }
    if (result.reason !== 'conflict') return null;
  }
  return null;
}

/**
 * A tab cannot see another tab's inFlightEntries. Hold this per-topic lock
 * from staging through receipt persistence. Recovery takes the same lock
 * without waiting, so a live sender can finish saving its receipt.
 * Without cross-tab exclusion neither operation can safely proceed.
 */
export async function withPanelLock<T>(id: string, work: () => Promise<T>): Promise<T | null> {
  const locks = globalThis.navigator?.locks;
  return locks ? whenUnused(locks, [panelLockName(id)], work) : null;
}

/**
 * Cold-tab recovery scoped strictly to the identified orphaned panel record ids.
 *
 * Each id is recovered individually under `withPanelLock(id, ...)`, verifying
 * `current.origin === 'panel'` inside the CAS callback so live cross-tab
 * `panel` sends (lock held) and live cross-tab `draft`/`flow` sends (never
 * targeted and rejected by the `origin === 'panel'` guard) remain untouched.
 */
export async function recoverOrphanedPanelPublications(
  orphanedPanelIds: readonly string[],
  now = () => new Date().toISOString(),
): Promise<number> {
  let recovered = 0;
  for (const id of new Set(orphanedPanelIds)) {
    if (!id) continue;
    let recordRecovered = 0;
    let committed = false;
    await withPanelLock(id, () =>
      mutatePublicationRow(
        id,
        (current) => {
          recordRecovered = 0;
          if (!current || current.origin !== 'panel') return null;
          if (!current.entries.some((entry) => entry.state === 'sending')) return null;
          const next = recoverInterrupted(current, EMPTY_IN_FLIGHT, now());
          if (next) {
            recordRecovered = next.entries.filter(
              (entry, index) => entry.state === 'uncertain' && current.entries[index]?.state === 'sending',
            ).length;
          }
          return next;
        },
        { onCommitted: () => { committed = true; } },
      ),
    );
    if (committed) recovered += recordRecovered;
  }
  return recovered;
}
