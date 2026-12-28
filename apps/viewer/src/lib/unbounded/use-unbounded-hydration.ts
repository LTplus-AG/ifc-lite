/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-coupling React hook that triggers on-demand OPFS/File entity hydration
 * when the active data store implements `hydrateEntityAsync`.
 *
 * Uses a pure structural duck-type guard (zero static imports from the
 * unbounded runtime) so `PropertiesPanel` pulls zero unbounded storage/decoder
 * bytes into the eager viewer startup bundle.
 */

import { useEffect, useState } from 'react';

export interface HydrationChangeEvent {
  kind: 'hydrated' | 'invalidated';
  expressId?: number;
}

export interface AsyncHydratingDataStore {
  hydrateEntityAsync(expressId: number): Promise<unknown>;
  isEntityHydrated?: (expressId: number) => boolean;
  isEntityUnread?: (expressId: number) => boolean;
  isEntitySetsTruncated?: (expressId: number) => boolean;
  hasOmittedPredefinedSets?: (expressId: number) => boolean;
  onHydrationChange?: (listener: (event?: HydrationChangeEvent) => void) => () => void;
  setActiveEntity?: (expressId: number | null) => void;
}

export function isAsyncHydratingDataStore(value: unknown): value is AsyncHydratingDataStore {
  return typeof value === 'object'
    && value !== null
    && typeof (value as { hydrateEntityAsync?: unknown }).hydrateEntityAsync === 'function';
}

/** What the panel says when the data of an object is missing, or a part of it. */
export function unboundedGapNotice(dataStore: unknown, expressId: number | null | undefined) {
  if (!expressId || !isAsyncHydratingDataStore(dataStore)) return null;
  if (dataStore.isEntityUnread?.(expressId)) return 'properties.panel.recordUnreadNotice';
  return dataStore.isEntitySetsTruncated?.(expressId) ? 'properties.panel.setsTruncatedNotice' : null;
}

export function hasUnboundedOmittedPredefinedSets(dataStore: unknown, expressId: number | null | undefined): boolean {
  if (!expressId || !isAsyncHydratingDataStore(dataStore)) return false;
  return Boolean(dataStore.hasOmittedPredefinedSets?.(expressId));
}

export function useUnboundedEntityHydration(
  dataStore: unknown,
  expressId: number | null | undefined,
): number {
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!isAsyncHydratingDataStore(dataStore)) return;
    if (!expressId) {
      dataStore.setActiveEntity?.(null);
      return;
    }
    let cancelled = false;
    dataStore.setActiveEntity?.(expressId);
    const triggerHydrate = () => {
      void dataStore.hydrateEntityAsync(expressId).then(
        () => { if (!cancelled) setRev((r) => r + 1); },
        () => { if (!cancelled) setRev((r) => r + 1); },
      );
    };
    triggerHydrate();
    // Advance rev immediately on invalidation so cleared/stale memoized panel data never lingers if re-hydration rejects.
    const unsubscribe = dataStore.onHydrationChange?.((evt) => {
      if (cancelled) return;
      if (!evt || evt.kind === 'invalidated') {
        setRev((r) => r + 1);
        triggerHydrate();
      } else if (evt.expressId === undefined || evt.expressId === expressId) {
        setRev((r) => r + 1);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
      dataStore.setActiveEntity?.(null);
    };
  }, [dataStore, expressId]);
  return rev;
}
