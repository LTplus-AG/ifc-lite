/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Parsed model snapshots for the material tree and totals panel (#5249). */

import { useEffect, useMemo, useState } from 'react';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { posthog } from '@/lib/analytics';
import { useViewerStore, type FederatedModel } from '@/store';
import type { SchemaVersion } from '@/store/types';
import { materializeEffectiveIfcStore } from '@/lib/effective-ifc-store';
import { editsCanReachMaterials } from '@/lib/material-edits';
import { getLegacyMutationView } from '@/sdk/adapters/model-compat';

export interface MaterialStoreSource {
  modelId: string;
  store: IfcDataStore;
  schemaVersion: SchemaVersion;
  legacy?: boolean;
}

interface SnapshotCacheEntry {
  revision: number;
  promise: Promise<IfcDataStore>;
}

// Both material consumers can be mounted together. Share one export/reparse
// for each model and edit revision, rather than doing the expensive work twice.
const snapshots = new WeakMap<IfcDataStore, WeakMap<MutablePropertyView, SnapshotCacheEntry>>();

function viewForSource(
  source: MaterialStoreSource,
  views: ReadonlyMap<string, MutablePropertyView>,
): MutablePropertyView | undefined {
  if (!source.legacy) return views.get(source.modelId);
  return getLegacyMutationView(views);
}

export async function loadEffectiveMaterialStores(
  sources: readonly MaterialStoreSource[],
  views: ReadonlyMap<string, MutablePropertyView>,
  revision: number,
): Promise<Map<string, IfcDataStore>> {
  const resolved = await Promise.all(sources.map(async (source) => {
    const { modelId, store, schemaVersion } = source;
    const view = viewForSource(source, views);
    if (!view?.hasPendingChanges() || !editsCanReachMaterials(store, view)) return [modelId, store] as const;
    let byView = snapshots.get(store);
    if (!byView) {
      byView = new WeakMap();
      snapshots.set(store, byView);
    }
    let cached = byView.get(view);
    if (!cached || cached.revision !== revision) {
      // Material usage needs edited relationships,
      // created materials and quantities, so filtering a cached source map
      // after the fact cannot give the full answer.
      cached = { revision, promise: materializeEffectiveIfcStore(store, view, schemaVersion) };
      byView.set(view, cached);
    }
    return [modelId, await cached.promise] as const;
  }));
  return new Map(resolved);
}

export function useEffectiveMaterialStores(
  models: ReadonlyMap<string, FederatedModel>,
  legacyStore: IfcDataStore | null | undefined,
  enabled: boolean,
): { stores: ReadonlyMap<string, IfcDataStore>; ready: boolean; pendingEditsMissing: boolean } {
  const views = useViewerStore((s) => s.mutationViews);
  const revision = useViewerStore((s) => s.mutationVersion);
  const sources = useMemo((): MaterialStoreSource[] => {
    if (models.size > 0) {
      return [...models].flatMap(([modelId, model]) => model.ifcDataStore
        ? [{ modelId, store: model.ifcDataStore as IfcDataStore, schemaVersion: model.schemaVersion }]
        : []);
    }
    return legacyStore
      ? [{ modelId: 'legacy', store: legacyStore, schemaVersion: legacyStore.schemaVersion as SchemaVersion, legacy: true }]
      : [];
  }, [models, legacyStore]);
  const sourceStores = useMemo(() => new Map(sources.map(({ modelId, store }) => [modelId, store])), [sources]);
  // Edits that no material reader can see leave the file's own stores in place, without a moment of an empty tree.
  const hasPending = useMemo(() => enabled && sources.some((source) => {
    const view = viewForSource(source, views);
    return Boolean(view?.hasPendingChanges() && editsCanReachMaterials(source.store, view));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the views are edited in place, so `revision` marks new content
  }), [enabled, sources, views, revision]);
  const token = useMemo(() => ({ sources, views, revision }), [sources, views, revision]);
  const [resolved, setResolved] = useState<{
    token: typeof token;
    stores?: Map<string, IfcDataStore>;
    error?: unknown;
  }>();

  useEffect(() => {
    if (!hasPending) return;
    let active = true;
    void loadEffectiveMaterialStores(sources, views, revision).then(
      (stores) => { if (active) setResolved({ token, stores }); },
      (error: unknown) => {
        console.error('[useEffectiveMaterialStores] Could not bake pending edits:', error);
        posthog.captureException(error, { context: 'effective_material_stores' });
        if (active) setResolved({ token, error });
      },
    );
    return () => { active = false; };
  }, [hasPending, token, sources, views, revision]);

  if (!hasPending) return { stores: sourceStores, ready: true, pendingEditsMissing: false };
  if (resolved?.token !== token) return { stores: new Map(), ready: false, pendingEditsMissing: false };
  // An edit the exporter refuses (a NaN quantity, #8407) belongs to the export
  // that writes it. Throwing here took the panel down for merely being opened.
  if (resolved.error) return { stores: sourceStores, ready: true, pendingEditsMissing: true };
  return { stores: resolved.stores ?? new Map(), ready: true, pendingEditsMissing: false };
}
