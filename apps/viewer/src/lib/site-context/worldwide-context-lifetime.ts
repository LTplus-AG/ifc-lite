/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { removeFederatedModel } from '@/hooks/ingest/federationRemove';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { placementFor } from '@/lib/model-placement/state';
import { useViewerStore, type ViewerState } from '@/store';
import type { WorldwideAnchor } from '@/store/slices/siteContextSlice';
import { requestCovers, type RequestArea } from './request-boxes';
import type { StreetscapeOwner } from './streetscape-plan';
import { modelPlacement, modelProjectedCentre } from './site-context-anchor';

/** A provider request belongs to the project's georeference, independent of renderer RTC rebasing. */
export function worldwideAnchorDeclaration(modelId: string): string | null {
  const { models, georefMutations } = useViewerStore.getState();
  const model = models.get(modelId);
  const ref = model ? modelPlacement(model).own?.spatialReference : null;
  if (!ref?.horizontal?.id) return null;
  // A model with its own reference keeps it when the user edits the georeference: only the edits tell.
  return JSON.stringify([ref.horizontal.id, ref.vertical?.id, ref.localToProjected ?? null, ref.source, georefMutations.get(modelId) ?? null]);
}

/** Whether a loaded layer is a detailed one that covers this area. It then stays while its source cannot be reached. */
export function isKeptLayer(layer: WorldwideAnchor | undefined, modelId: string, declaration: string | null, area: RequestArea): boolean {
  return layer?.request !== undefined && !layer.approximate && !layer.hasGaps && layer.modelId === modelId && layer.declaration === declaration
    && requestCovers(layer.request, area);
}

/** What a model and the reference the federation is placed by declare, or null where the model states no CRS id. */
export function declaredPlacement(modelId: string): string | null {
  const own = worldwideAnchorDeclaration(modelId);
  const reference = findReferenceSpatialModel()?.modelId;
  return own && JSON.stringify([own, reference ? worldwideAnchorDeclaration(reference) : null]);
}

/** Editing shapes shifts the centre of a model a little; the area asked for still fits it. */
const MOVED_METRES = 1;

/**
 * Tells whether the model has left the place it has now: by its georeference, by being moved or turned in the
 * workspace, or by its geometry alone. A move still being dragged does not count, nor does one straight up.
 */
export function watchModelPlace(modelId: string) {
  const workspace = () => {
    const { translation, rotation } = placementFor(useViewerStore.getState().modelPlacement, modelId);
    return { x: translation[0], y: translation[1], angle: rotation.angle };
  };
  const declared = declaredPlacement(modelId), centre = modelProjectedCentre(modelId), start = workspace();
  const wasEdited = () => {
    const now = workspace();
    return now.angle !== start.angle || Math.hypot(now.x - start.x, now.y - start.y) > MOVED_METRES || declaredPlacement(modelId) !== declared;
  };
  const hasMoved = () => {
    if (wasEdited()) return true;
    const at = modelProjectedCentre(modelId);
    return centre && at ? Math.hypot(at[0] - centre[0], at[1] - centre[1]) > MOVED_METRES : centre !== at;
  };
  return {
    /** For an arrival. The bounds that a turn rewrites in place publish nothing, so `follow` does not see them. */
    hasMoved,
    /** For a store subscription: calls `onMoved` once a change has moved the model. */
    follow(state: ViewerState, previous: ViewerState, onMoved: () => void): void {
      if (state.models === previous.models && state.georefMutations === previous.georefMutations
        && state.modelPlacement === previous.modelPlacement && state.anchorModelIdOverride === previous.anchorModelIdOverride) return;
      if (wasEdited()) return onMoved();
      // A new render frame shifts the bounds first and the model's reference last, publishing in between
      // (`convergeFederationRtcFrame`). The centre means something only when that has run to its end.
      queueMicrotask(() => { if (hasMoved()) onMoved(); });
    },
  };
}

/** Swiss terrain is tied to both the project and the reference the federation used for placement. */
export function currentPlanOwner(owner: StreetscapeOwner): boolean {
  const declaration = owner.swissArea ? declaredPlacement(owner.modelId) : worldwideAnchorDeclaration(owner.modelId);
  return declaration === owner.declaration;
}

let watching = false;
export function watchWorldwideContextPlacement(): void {
  if (watching) return;
  watching = true;
  let scheduled = false;
  useViewerStore.subscribe((state, previous) => {
    if (scheduled || (state.models === previous.models && state.georefMutations === previous.georefMutations
      && state.anchorModelIdOverride === previous.anchorModelIdOverride)) return;
    if (!state.siteStreetscapePlan && !state.siteStreetscapeError && ![...state.siteContextModels.values()].some(record => record.worldwideAnchor)) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const current = useViewerStore.getState();
      const moved = (owner: StreetscapeOwner | null) => owner !== null && !currentPlanOwner(owner);
      if (moved(current.siteStreetscapePlan)) useViewerStore.setState({ siteStreetscapePlan: null });
      if (moved(current.siteStreetscapeError)) useViewerStore.setState({ siteStreetscapeError: null });
      const declarations = new Map<string, ReturnType<typeof worldwideAnchorDeclaration>>();
      for (const [id, record] of current.siteContextModels) {
        const owner = record.worldwideAnchor;
        if (!owner) continue;
        if (!declarations.has(owner.modelId)) declarations.set(owner.modelId, worldwideAnchorDeclaration(owner.modelId));
        if (declarations.get(owner.modelId) !== owner.declaration) removeFederatedModel(id);
      }
    });
  });
}
