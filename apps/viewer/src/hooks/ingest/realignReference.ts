/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The viewer store's side of a re-alignment: a model's own placement, and what follows a pass that changed nothing (#14950). */

import { resolve as translate } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import { useViewerStore, type FederatedModel } from '@/store';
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

export function reportNotRealigned(): void {
  chooseAlignedReference();
  toast.error(translate('notices.federation.notRealigned'));
}
