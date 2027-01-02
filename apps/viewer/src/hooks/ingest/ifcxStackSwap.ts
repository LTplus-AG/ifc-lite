/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Load the IFCX layer stack again while other models stay open (#14633).
 *
 * The new composition is added beside the open models under an id of its own, out of sight, and takes the place of
 * the old one only once it is complete. Every other model keeps its edits, visibility and position. A load that
 * fails, or that may not go ahead, leaves the old composition open with its draft.
 */

import { assertWorkflowOwner } from '@/lib/flow/run-session';
import { carryEllipsoidalMark } from '@/lib/geo/ellipsoidal-mark';
import { captureModelTags, restoreModelTags } from '@/lib/model-tags/carry-over';
import { useViewerStore } from '../../store/index.js';
import { viewerTeardown } from '../../store/teardown-registry.js';
import { modelRemovedScope } from '../../store/teardown-scope.js';
import type { CompositionOutcome, FederationAddModelOptions, ModelLoadOptions } from '../modelLoadOptions.js';
import { removeFederatedModel } from './federationRemove.js';

/** A composition was refused because another load or edit came in between. Nothing was replaced. */
export class CompositionBusy extends Error {}

export type AddFederatedModel = (file: File, options?: FederationAddModelOptions) => Promise<string | null>;

/** The replacement stands where the old model stood: position, heading and lock. */
function carryPlacement(previousId: string, modelId: string): void {
  const { modelPlacement } = useViewerStore.getState();
  const place = modelPlacement.placements.get(previousId);
  if (!place) return;
  const placements = new Map(modelPlacement.placements).set(modelId, place);
  useViewerStore.setState({ modelPlacement: { ...modelPlacement, placements, revision: modelPlacement.revision + 1 } });
}

/**
 * Replace the composition `previousId` with `base` and `ifcxOverlays` (weakest first). `loaded` once the new one is
 * the layer stack; `failed` when its load failed or was cancelled, or the old one was closed meanwhile. Rejects when
 * another load or a workflow is running, or the old composition was edited meanwhile.
 */
export async function swapIfcxStack(
  previousId: string,
  base: File,
  ifcxOverlays: NonNullable<ModelLoadOptions['ifcxOverlays']>,
  addModel: AddFederatedModel,
  requireIdle = false,
): Promise<CompositionOutcome> {
  const before = useViewerStore.getState();
  if (requireIdle && before.loading) {
    before.setLastLoadRetry(null);
    throw new CompositionBusy('Another load in progress');
  }
  const previous = before.models.get(previousId);
  if (!previous) return 'failed';
  const edits = before.undoStacks.get(previousId), georef = before.georefMutations.get(previousId);
  const collapsed = [...before.models.values()].filter(({ id }) => id !== previousId).map((model) => [model.id, model.collapsed] as const);
  const modelId = crypto.randomUUID();
  const held: { publish?: () => void } = {};
  let swapped = false;
  try {
    const added = await addModel(base, {
      modelId, name: previous.name, loadedAt: previous.loadedAt, collapsed: previous.collapsed,
      visible: false, // two copies of one model are never drawn together
      retryOperation: null, // the caller owns what follows the load; a card Retry would skip it
      ifcxOverlays,
      holdLayerStack: (publish) => { held.publish = publish; },
    });
    const now = useViewerStore.getState(), current = now.models.get(previousId);
    if (!added || !held.publish || !current || current.ifcDataStore !== previous.ifcDataStore) return 'failed';
    // From here to the end nothing waits, so nobody sees the scene in between.
    assertWorkflowOwner();
    if (now.undoStacks.get(previousId) !== edits || now.georefMutations.get(previousId) !== georef) {
      throw new CompositionBusy('The layer stack was edited in the meantime');
    }
    const wasActive = now.activeModelId === previousId;
    carryPlacement(previousId, modelId);
    restoreModelTags(now, captureModelTags(now, [previousId]), previousId, modelId);
    carryEllipsoidalMark(now.cesiumEllipsoidalModelIds, modelId, previousId);
    held.publish();
    swapped = true;
    if (now.anchorModelIdOverride === previousId) now.setAnchorModelIdOverride(modelId);
    removeFederatedModel(previousId); // drops its edits, which the new layer holds, and no others
    // As in `syncSourceModel`: ids of the old composition must not resolve into the new one's fresh range.
    const removed = useViewerStore.getState();
    useViewerStore.setState(viewerTeardown(modelRemovedScope(removed, previousId, modelId), removed));
    const after = useViewerStore.getState();
    after.setModelVisibility(modelId, current.visible);
    if (wasActive) after.setActiveModel(modelId);
    return 'loaded';
  } finally {
    if (!swapped && useViewerStore.getState().models.has(modelId)) removeFederatedModel(modelId);
    // Adding a model collapses the others in the tree.
    for (const [id, state] of collapsed) useViewerStore.getState().setModelCollapsed(id, state);
    if (!swapped) useViewerStore.getState().setModelCollapsed(previousId, previous.collapsed);
  }
}
