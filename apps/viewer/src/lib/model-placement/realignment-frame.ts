/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore, type FederatedModel } from '@/store';
import type { ModelSpatialPlacement } from '@/hooks/ingest/federationAlign';
import { georeferencedPlacementFrameKey } from './persistence';

/**
 * The records a re-alignment leaves and the frame it moved the models into, in
 * one store update. Placements are saved under that frame by a listener of the
 * store: with the records written first, it would see the new reference model
 * beside the old frame and save the placements where the reference model's
 * file, without its georeference edits, has its own (#14950).
 */
export function commitRealignmentFrame(
  georef: ModelSpatialPlacement, patches: ReadonlyMap<string, Partial<FederatedModel>> = new Map(),
): void {
  useViewerStore.setState((state) => ({
    models: new Map([...state.models].map(([id, model]) => [id, patches.has(id) ? { ...model, ...patches.get(id) } : model])),
    modelPlacement: { ...state.modelPlacement,
      realignedFrameKey: georeferencedPlacementFrameKey(georef),
      revision: state.modelPlacement.revision + 1 },
  }));
}
