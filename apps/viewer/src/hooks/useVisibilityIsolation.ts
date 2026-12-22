/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The isolation allowlist the 3D viewport draws with: storey selection (Solo)
 * ∩ class filter ∩ manual isolation (`computeVisibilityIsolation`), memoised.
 *
 * The mutation revision is a dependency on purpose. An element drawn this
 * session joins its storey by an IN-PLACE edit of the loaded spatial tree
 * (`registerAuthoredElement`), so neither `models` nor any other input changes
 * identity, and a memo keyed on those alone kept the storey set from before the
 * draw: with Solo on, a newly drawn wall was left out of the isolation and
 * disappeared from 3D the moment it was committed (#6232 ledger defect).
 *
 * Writes that bypass the store (raw SDK, skip-history, remote) move pending
 * containment the same way, so the views' own revisions are subscribed too.
 */

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { computeVisibilityIsolation } from '@/lib/visibility/effective-empty';
import type { MutablePropertyView } from '@ifc-lite/mutations';

const NO_REVISION = '';

export function useVisibilityIsolation(): Set<number> | null {
  const models = useViewerStore((s) => s.models);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const selectedStoreys = useViewerStore((s) => s.selectedStoreys);
  const isolatedEntities = useViewerStore((s) => s.isolatedEntities);
  const classFilter = useViewerStore((s) => s.classFilter);
  const resolveGlobalIdFromModels = useViewerStore((s) => s.resolveGlobalIdFromModels);
  // Only while a storey is isolated does an edit move the result.
  const storeyRevision = useViewerStore((s) => (s.selectedStoreys.size > 0 ? s.mutationVersion : 0));
  // Raw SDK, skip-history and remote writes move a view's revision (and so its
  // pending containment) without a `mutationVersion` bump or a new `mutationViews`
  // Map. Reading the revision in render would not schedule that render, so the
  // views are subscribed, and only while a storey is isolated.
  const isolating = selectedStoreys.size > 0;
  const subscribeViews = useCallback((notify: () => void) => {
    if (!isolating) return () => {};
    const stops = [...mutationViews.values()].map((view: MutablePropertyView) => view.subscribeOverlayChanges?.(notify));
    return () => { for (const stop of stops) stop?.(); };
  }, [isolating, mutationViews]);
  const viewRevision = useSyncExternalStore(
    subscribeViews,
    () => (isolating ? [...mutationViews.values()].map((view) => view.getMutationRevision?.()).join() : NO_REVISION),
  );
  return useMemo(() => {
    void storeyRevision;
    void viewRevision;
    return computeVisibilityIsolation({
      models, ifcDataStore, mutationViews, selectedStoreys, isolatedEntities, classFilter, resolveGlobalIdFromModels,
    });
  }, [models, ifcDataStore, mutationViews, selectedStoreys, isolatedEntities, classFilter, resolveGlobalIdFromModels, storeyRevision, viewRevision]);
}
