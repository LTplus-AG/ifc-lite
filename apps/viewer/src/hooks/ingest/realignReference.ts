/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The viewer store's side of a re-alignment: a model's own placement, and what follows a pass that changed nothing (#14950). */

import { resolve as translate } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import { useViewerStore, type FederatedModel } from '@/store';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { georeferencedPlacementFrameKey } from '@/lib/model-placement/persistence';
import type { GeorefMutationDataLike } from '@/lib/geo/effective-georef';
import { extractModelSpatialPlacement, findReferenceSpatialModel, type ModelSpatialPlacement } from './federationAlign.js';

/** Where a model's own georeference puts it, in the frame its geometry states. */
export function ownPlacement(model: FederatedModel, mutations: GeorefMutationDataLike | undefined): ModelSpatialPlacement | null {
  if (!model.geometryResult) return null;
  const { coordinateInfo } = model.geometryResult;
  if (model.spatialReference) return { spatialReference: model.spatialReference, coordinateInfo };
  return model.ifcDataStore ? extractModelSpatialPlacement(model.ifcDataStore, coordinateInfo, mutations) : null;
}

/**
 * Where the reference model stands now. A reference that is pinned but not
 * aligned to yet still stands in the former one, and what is put beside it has
 * to go there: its own georeference does not fit the frame its geometry is in.
 */
export function standingReference(): ModelSpatialPlacement | null {
  const state = useViewerStore.getState(), selection = findReferenceSpatialModel(state);
  return selection && (state.models.get(selection.modelId)?.alignmentReference ?? selection.placement);
}

/** Whether both placements describe the same frame, whatever the size of the models that stand in it. */
export function sameFrame(a: ModelSpatialPlacement | null, b: ModelSpatialPlacement | null): boolean {
  const key = (placement: ModelSpatialPlacement | null) => placement
    && JSON.stringify([georeferencedPlacementFrameKey(placement), totalYupOffset(placement.coordinateInfo)]);
  return key(a) === key(b);
}

/**
 * Choose the reference model again that the models still stand in. The user
 * pins another one before the alignment runs, so the menu would otherwise name
 * a reference nothing is aligned to.
 */
export function chooseAlignedReference(): void {
  const state = useViewerStore.getState();
  // Only a finished re-alignment marks its reference. Before the first one, the
  // models were aligned at load to the one that is chosen without a pin.
  const aligned = [...state.models].find(([, model]) => model.federationAlignmentStatus === 'anchor')?.[0] ?? null;
  const unpinned = findReferenceSpatialModel({ ...state, anchorModelIdOverride: null })?.modelId ?? null;
  const pin = aligned === unpinned ? null : aligned;
  if (state.anchorModelIdOverride !== pin) state.setAnchorModelIdOverride(pin);
}

/** The pinned model is open but has no georeference to align to. */
function pinWithoutPlacement(): boolean {
  const state = useViewerStore.getState();
  const pin = state.anchorModelIdOverride;
  return pin !== null && state.models.has(pin) && findReferenceSpatialModel(state)?.modelId !== pin;
}

/** Say why the models stay where they are, and choose their reference model again unless the user `choseAnother` meanwhile. */
export function reportNotRealigned(choseAnother = false): void {
  const unusable = pinWithoutPlacement();
  if (unusable || !choseAnother) chooseAlignedReference();
  toast.error(translate(unusable ? 'notices.federation.anchorNotGeoreferenced'
    : choseAnother ? 'notices.federation.anchorChanged' : 'notices.federation.notRealigned'));
}
