/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore, type FederatedModel } from '@/store';
import type { ModelSpatialPlacement } from '@/hooks/ingest/federationAlign';
import { georeferencedPlacementFrameKey } from './persistence';

/** Re-alignment and edits replace model records and geometry while the source
 * and its store stay. A cleared, replaced or expanded federation is a different
 * job. Without a store, only the geometry tells two files apart (#14950). */
export function commitRealignmentFrame(
  models: ReadonlyMap<string, FederatedModel>, georef: ModelSpatialPlacement,
): boolean {
  const current = useViewerStore.getState();
  if (current.models.size !== models.size || [...models].some(([id, model]) => {
    const live = current.models.get(id);
    return !live || (!live.ifcDataStore && live.geometryResult !== model.geometryResult) || live.ifcDataStore !== model.ifcDataStore ||
      live.sourceFile !== model.sourceFile || live.sourceFingerprint !== model.sourceFingerprint;
  })) return false;
  useViewerStore.setState({ modelPlacement: { ...current.modelPlacement,
    realignedFrameKey: georeferencedPlacementFrameKey(georef),
    revision: current.modelPlacement.revision + 1 } });
  return true;
}
