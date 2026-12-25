/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Re-aligning the models that are open: the viewer store's side of `federationRealign.ts`, for `useIfcFederation`. */

import { resolve as translate } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import { commitRealignmentFrame } from '@/lib/model-placement/realignment-frame';
import { loadingPlacementRefusal } from '@/lib/model-placement/loading-refusal';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { remeshOversizedInstances } from '@/lib/geo/oversized-instances';
import { remeshAlignedGpuParametricModels } from '@/components/viewer/gpu-parametric-fallback';
import { liftStoreToScene } from '@/components/viewer/lift-arrivals';
import { withModelRotationsUnbaked } from '@/components/viewer/useModelRotationSync';
import { useViewerStore, type FederatedModel } from '@/store';
import { findReferenceSpatialModel } from './federationAlign.js';
import { bringInStoredModelsToRealign } from './federationStoredModels.js';
import { realignFederationModels } from './federationRealign.js';
import { publishPointCloudAlignment, realignFederatedPointClouds } from './pointCloudFederationLifecycle.js';
import { realignPointCloudsToAnchor } from './pointCloudAlignmentRealign.js';
import { chooseAlignedReference, ownPlacement, reportNotRealigned } from './realignReference.js';

/** Counts the requests of every component: the models and the pinned reference they work on are the same (#14950). */
let latestRequest = 0;
/** The request that has published nothing yet, or 0. */
let openRequest = 0;
/** Ends the wait of the request that reads shapes of a reopened model (#14787). */
let openRead: AbortController | undefined;
/** How many requests have published. */
let published = 0;
/** Models that finished loading beside another reference while a request was open. */
const lateModels = new Set<string>();

/**
 * Re-apply federation alignment using the currently selected anchor
 * (`anchorModelIdOverride` from the store, falling back to earliest-loaded).
 *
 * Restores every model's geometry from its pre-alignment snapshot — the
 * anchor included, because it may have been aligned under a previous anchor
 * (#2007) — then re-runs alignment on the non-anchors. Models with no
 * geometry or no georeference are left in their own frame and counted as
 * skipped. Updates `federationAlignmentStatus` on every touched model so the
 * UI badges reflect the new state.
 *
 * Per user preference: this is an explicit operation, not auto-triggered by
 * remove/reorder/anchor-change.
 *
 * With `requiredAnchorId` it aligns to that model or to none: a saved setup
 * names its reference model, and another one in its place is not that setup.
 *
 * Resolves to whether the models now stand in that frame. If not, they all
 * stand as before and the user is told, unless a newer request took over. The
 * former reference is then chosen again, unless the user chose another one
 * meanwhile (#14950).
 */
export function realignLoadedFederation(requiredAnchorId?: string): Promise<boolean> {
  return runRealignment(requiredAnchorId);
}

async function runRealignment(requiredAnchorId?: string, outcome = { aligned: false, superseded: false }): Promise<boolean> {
  try {
    outcome.aligned = await realign(requiredAnchorId);
    return outcome.aligned;
  } finally {
    // Another request took over while this one was open; recorded before draining lateModels starts a retry of its own.
    outcome.superseded = openRequest !== 0;
    // The request it relied on published nothing: it still stands beside the former reference.
    if (!outcome.superseded) {
      const late = [...lateModels].find((id) => useViewerStore.getState().models.has(id));
      lateModels.clear();
      if (late !== undefined) realignLateModel(late);
    }
  }
}

function realign(requiredAnchorId: string | undefined): Promise<boolean> {
  const former = openRead;
  openRead = undefined;
  const latest = attempt(requiredAnchorId); // runs up to its own read
  former?.abort(); // only now: a read both of them need goes on
  return latest;
}

async function attempt(requiredAnchorId: string | undefined): Promise<boolean> {
  const request = ++latestRequest;
  const state = useViewerStore.getState();
  if (state.models.size === 0) { toast.info(translate('notices.federation.noModels')); return false; }
  const refusal = loadingPlacementRefusal(state.modelPlacement, state.models.keys());
  if (refusal) { chooseAlignedReference(); toast.info(refusal); return false; }

  const selection = findReferenceSpatialModel();
  if (!selection) {
    realignFederatedPointClouds(null);
    toast.error(translate('notices.federation.noGeoreference'));
    return false;
  }
  // Its georeference may have come from an edit that was not saved in its file.
  if (requiredAnchorId !== undefined && selection.modelId !== requiredAnchorId) { reportNotRealigned(); return false; }
  const { modelId: anchorModelId } = selection, anchorModel = state.models.get(anchorModelId), pin = state.anchorModelIdOverride;
  if (!anchorModel) return false;
  const isLatest = () => request === latestRequest;
  /** The reference model is chosen before the alignment runs, and can be chosen anew while it does. A closed one is not a choice. */
  const stillChosen = () => {
    const now = useViewerStore.getState();
    return now.models.has(anchorModelId) ? findReferenceSpatialModel(now)?.modelId === anchorModelId : now.anchorModelIdOverride === pin;
  };
  const wait = new AbortController();
  const reading = bringInStoredModelsToRealign(anchorModelId, wait.signal, () => isLatest() && stillChosen()); // no meshes to align until they are read (#14787)
  if (reading) {
    openRequest = request;
    openRead = wait;
    const unwatch = useViewerStore.subscribe((now, before) => {
      if ((now.anchorModelIdOverride !== before.anchorModelIdOverride || now.models !== before.models) && !stillChosen()) wait.abort();
    });
    const read = await reading.finally(() => { unwatch(); if (openRead === wait) openRead = undefined; if (openRequest === request) openRequest = 0; });
    if (!isLatest()) return false;
    if (read === 'read' && stillChosen()) return realign(requiredAnchorId); // on the models as they are now
    if (read !== 'refused') reportNotRealigned(true);
    else if (useViewerStore.getState().anchorModelIdOverride === pin) chooseAlignedReference(); // the user knows why
    return false;
  }
  openRequest = request;
  state.closeReposition();
  // Keep rotations outside preAlignment; useModelRotationSync reapplies headings once.
  const result = await withModelRotationsUnbaked(() => realignFederationModels<FederatedModel>({
    models: () => [...useViewerStore.getState().models],
    anchorModelId, anchorModel,
    assumeIfcSharedVerticalDatum: state.ifcSharedVerticalDatum,
    resolveGeoref: (_modelId, model, edits) => ownPlacement(model, edits),
    georefEdits: () => useViewerStore.getState().georefMutations,
    // Manual offsets remain explicit workspace vectors after re-alignment.
    // Picked anchors were cancelled above; exchange files must name the new frame.
    commit: (patches, anchorGeoref) => { openRequest = 0; published += 1; lateModels.clear(); commitRealignmentFrame(anchorGeoref, patches); },
    prepare: (anchorGeoref) => realignPointCloudsToAnchor(getGlobalRenderer(), anchorGeoref),
    isCurrent: () => isLatest() && stillChosen(),
  })).finally(liftStoreToScene).catch((error: unknown) => {
    if (isLatest() && useViewerStore.getState().anchorModelIdOverride === pin) chooseAlignedReference();
    throw error;
  }).finally(() => { if (openRequest === request) openRequest = 0; });
  if (result.stale) { // Nothing was published, so there is no frame, index or scan to follow.
    if (isLatest()) reportNotRealigned(!stillChosen());
    return false;
  }
  const { counts, anchorGeoref, movedModelIds } = result;
  remeshAlignedGpuParametricModels(getGlobalRenderer());
  for (const modelId of useViewerStore.getState().models.keys()) remeshOversizedInstances(modelId);

  // Everything keyed on "whose geometry actually moved", not on the align
  // count — a restored anchor (#2007) and a restored-then-skipped model both
  // move without being aligned.
  if (movedModelIds.length > 0) {
    // Signal that mesh content was mutated in place — forces the merged-mesh
    // cache in ViewportContainer to rebuild AND the streaming hook to clear
    // the WebGPU scene and re-upload buffers. Without this, the success toast
    // fires but the visible model doesn't move because the GPU still has the
    // old vertex positions cached. The repeated shapes only got another frame, so
    // their stored shards and moves hold.
    useViewerStore.getState().bumpGeometryContentVersion(true);

    // The placement index sync observes the content revision and rebuilds
    // from placed flat meshes plus any uploaded instances.
    const models = useViewerStore.getState().models;
    for (const modelId of movedModelIds) {
      const moved = models.get(modelId);
      if (moved?.ifcDataStore && moved.geometryResult) useViewerStore.getState().updateModel(modelId, {});
    }
  }

  publishPointCloudAlignment();

  const messageParts: string[] = [];
  if (counts.aligned > 0) messageParts.push(translate('notices.federation.count.aligned', { number: counts.aligned }));
  if (counts.reprojected > 0) messageParts.push(translate('notices.federation.count.reprojected', { number: counts.reprojected }));
  if (counts.skipped > 0) messageParts.push(translate('notices.federation.count.skipped', { number: counts.skipped }));
  if (counts.failed > 0) messageParts.push(translate('notices.federation.count.failed', { number: counts.failed }));
  const summary = messageParts.length > 0 ? messageParts.join(', ') : translate('notices.federation.count.none');
  const crs = anchorGeoref.spatialReference.horizontal?.id ?? translate('notices.federation.unknownCrs');
  const message = translate('notices.federation.realigned', { crs, summary });
  if (counts.failed > 0) toast.error(message);
  else toast.success(message);
  return true;
}

/**
 * A model that was aligned while it loaded was registered after the others had
 * moved to another reference: align it with them. A request that is still
 * waiting starts over with the new model by itself; if it ends without having
 * moved anything, the model is aligned then.
 */
export function realignLateModel(modelId: string): void {
  if (openRequest !== 0) { lateModels.add(modelId); return; }
  const before = published, outcome = { aligned: false, superseded: false };
  void runRealignment(undefined, outcome).catch((error: unknown) => {
    console.error('[federation] a model that loaded during a re-alignment was not aligned:', error);
    return false;
  }).then((aligned) => {
    if (aligned || published !== before) return; // a newer request may have brought the model along
    if (outcome.superseded) lateModels.add(modelId); // the newer one is still to bring it along, and may fail as well
    else toast.error(translate('notices.federation.lateModelNotAligned'));
  });
}
