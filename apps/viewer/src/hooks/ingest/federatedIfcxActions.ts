/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { assertWorkflowOwner, isNativeWorkflowBusy, WorkflowBusy } from '@/lib/flow/run-session';
import { showLoadError } from '@/lib/analytics';
import { messageOf } from '@/lib/load-errors';
import { detectFormat } from '@ifc-lite/parser';
import { useViewerStore } from '../../store/index.js';
import type {
  CompositionOutcome,
  CompositionReplacement,
  IfcxOverlayAddOptions,
  ModelLoadOptions,
} from '../modelLoadOptions.js';
import type { IfcxDataStore } from './federatedIfcxComposition.js';
import { refusal, shownRefusal } from '@/lib/refusal';
import { fileOpeningText } from '@/lib/file-opening-text';
import { type AddFederatedModel, CompositionBusy, swapIfcxStack } from './ifcxStackSwap.js';

export { CompositionBusy };

export type CanonicalLoadFile = (
  file: File,
  target?: import('../useIfcLoader.js').LoadTarget,
  options?: ModelLoadOptions,
) => Promise<void>;

export const reportFederationError = (
  message: string,
  code: string,
  retry: (() => void) | null,
) => // #5851: retry required
  showLoadError(useViewerStore.getState().setError, useViewerStore.getState().setLastLoadRetry, message, code, retry);

// Only unexpected, unreported rejections should put the Retry card back.
const retryComposition = (run: () => Promise<unknown>): (() => void) => () => {
  run().catch((error: unknown) => {
    if (error instanceof CompositionBusy) return;
    if (!useViewerStore.getState().error) reportFederationError(messageOf(error), 'ifcx_federated_load_refused', retryComposition(run));
    else console.warn('[useIfc] composition retry refused:', error); // the card already showing says why
  });
};

// A composition is a primary load, which a running workflow refuses. The
// error card covers fire-and-forget calls; the rejection stops an awaiting
// caller (a draft publish) from reading the refusal as a load and clearing edits.
const refuseWhileWorkflowRuns = (retry: (() => Promise<unknown>) | null): void => {
  if (!isNativeWorkflowBusy()) return;
  const busy = refusal('flowAssistant.preflightRunningWorkflow');
  reportFederationError(shownRefusal(busy), 'workflow_busy', retry && retryComposition(retry));
  throw new WorkflowBusy(busy.reason);
};

// The check loadFile runs where it commits to replacing the scene, after its own reads: a workflow may
// have started, or the caller's guard turned, since the hook's checks ran. A refusal there rejects the
// call and offers no Retry; `settle` reports it once loadFile returns. `committed` says the scene was
// replaced, so a Retry no longer needs the caller's guard.
const commitGuard = (guard?: () => void, requireIdle = false) => {
  // Check before loadFile claims primary admission. At commit, loading belongs to us.
  if (requireIdle && useViewerStore.getState().loading) {
    useViewerStore.getState().setLastLoadRetry(null);
    throw new CompositionBusy('Another load in progress');
  }
  const seen: { refusal?: { error: unknown }; committed: boolean } = { committed: false };
  const check = () => { try { assertWorkflowOwner(); guard?.(); seen.committed = true; } catch (error) { seen.refusal = { error }; throw error; } };
  const settle = () => { if (seen.refusal) { useViewerStore.getState().setLastLoadRetry(null); throw seen.refusal.error; } };
  return { check, settle, committed: () => seen.committed };
};

// A composition loaded when its model holds the layer stack; a failure (the card says why), a cancel or a newer load do not.
const outcomeOf = (modelId: string): CompositionOutcome => (
  useViewerStore.getState().layerStackModelId === modelId ? 'loaded' : 'failed'
);

export async function loadFederatedIfcxFiles(
  loadFile: CanonicalLoadFile,
  files: File[],
  beforePrimaryReset?: () => void,
  onLoadError?: (message: string) => void,
  offerRetry = true,
  { requireIdle, onPrimaryReset, retry }: CompositionReplacement = {},
): Promise<CompositionOutcome> {
  if (files.length === 0) {
    const message = fileOpeningText('ifcx.noFiles');
    reportFederationError(message, 'ifcx_federated_no_files', null); // no retry: empty list
    onLoadError?.(message);
    return 'failed';
  }

  // Check that all files are IFCX format and read buffers.
  // IFCX is JSON; SAB streaming would force a SAB→scratch copy in
  // safeUtf8Decode on top of the JSON string (net worse peak than
  // ArrayBuffer). Keep on file.arrayBuffer(). The copy is no longer
  // *retained* since #2183, but the ArrayBuffer path avoids it.
  // The base's bytes are dropped after the check: loadFile reads the base itself.
  const overlays: Array<{ buffer: ArrayBuffer; name: string }> = [];
  for (const [index, file] of files.entries()) {
    const buffer = await file.arrayBuffer();
    const format = detectFormat(buffer);
    if (format !== 'ifcx') {
      const message = fileOpeningText('ifcx.onlyIfcx', { name: file.name });
      reportFederationError(message, 'ifcx_federated_not_ifcx', null); // no retry: still not IFCX
      onLoadError?.(message);
      return 'failed';
    }
    if (index > 0) overlays.push({ buffer, name: file.name });
  }
  const retryStack = (guard?: () => void) => loadFederatedIfcxFiles(
    loadFile,
    files,
    guard,
    undefined,
    offerRetry,
    { requireIdle, onPrimaryReset },
  );
  refuseWhileWorkflowRuns(retry ?? (offerRetry && !beforePrimaryReset ? retryStack : null)); // a guarded caller decides again
  // A guard refusal stays refused, so it offers no Retry; an earlier failure's Retry would replace the
  // scene the guard protects. The guard runs again at loadFile's commit, so it must be a pure check.
  try { beforePrimaryReset?.(); } catch (error) { useViewerStore.getState().setLastLoadRetry(null); throw error; }
  const commit = commitGuard(beforePrimaryReset, requireIdle), modelId = crypto.randomUUID();
  // A user's Retry re-composes the same files. After the load committed the guard described a scene
  // that is gone; before that (a preflight failure) the scene is intact, so the guard still applies.
  await loadFile(
    files[0],
    { kind: 'primary', modelId },
    {
      ifcxOverlays: overlays,
      beforePrimaryReset: commit.check,
      onPrimaryReset,
      onLoadError,
      retryOperation: offerRetry ? retryComposition(retry ?? (() => retryStack(commit.committed() ? undefined : beforePrimaryReset))) : null,
    },
  );
  commit.settle();
  return outcomeOf(modelId);
}

export async function addIfcxOverlayFiles(
  loadFile: CanonicalLoadFile,
  files: File[],
  { beforePrimaryReset: callerGuard, requireIdle, onPrimaryReset, offerRetry = !callerGuard, keepOtherModels }: IfcxOverlayAddOptions = {},
  addModel?: AddFederatedModel,
): Promise<CompositionOutcome> {
  const { ifcDataStore: activeStore, models: currentModels, layerStackModelId } = useViewerStore.getState();
  // The stack gets the layer, also while another open model is the active one (#14633).
  const stackModel = keepOtherModels && layerStackModelId !== null ? currentModels.get(layerStackModelId) : undefined;
  const currentStore = (stackModel?.ifcDataStore ?? activeStore) as IfcxDataStore | null;
  // A stack that is loaded as the only model must not close one that was opened meanwhile.
  const beforePrimaryReset = keepOtherModels ? () => {
    callerGuard?.();
    if (useViewerStore.getState().models.size > 1) throw new CompositionBusy('Another model was opened in the meantime');
  } : callerGuard;

  // The base layer and the overlays already above it, from the bytes the
  // model retains: the file on disk may have changed or gone since it loaded.
  const asFile = (bytes: BlobPart, name: string) => new File([bytes], name, { type: 'application/json' });
  let base: File;
  let existingOverlays: Array<{ buffer: ArrayBuffer; name: string }> = [];

  if (currentStore?._federatedBuffers) {
    // Already federated - use stored buffers
    const [stored, ...rest] = currentStore._federatedBuffers;
    base = asFile(stored.buffer, stored.name);
    existingOverlays = rest;
  } else if (currentStore?.source && currentStore.schemaVersion === 'IFC5') {
    // Single IFCX file loaded via loadFile() - reconstruct buffer from source
    // Get the model name from the models map
    let modelName = 'base.ifcx';
    for (const [, model] of currentModels) {
      // Compare object identity (cast needed due to IFC5 schema extension)
      if ((model.ifcDataStore as unknown) === currentStore || model.schemaVersion === 'IFC5') {
        modelName = model.name;
        break;
      }
    }
    base = currentStore.source.withMaterialized((bytes) => asFile(bytes.slice(), modelName));
  } else {
    reportFederationError(
      fileOpeningText('ifcx.noBase'),
      'ifcx_overlay_no_base',
      offerRetry && !beforePrimaryReset
        ? retryComposition(() => addIfcxOverlayFiles(loadFile, files, { offerRetry, requireIdle, onPrimaryReset }))
        : null,
    ); // a base model may load before a retry
    return 'failed';
  }

  // Read new overlay buffers.
  // IFCX is JSON; SAB streaming would force a SAB→scratch copy in
  // safeUtf8Decode on top of the JSON string (net worse peak than
  // ArrayBuffer). Keep on file.arrayBuffer(). The copy is no longer
  // *retained* since #2183, but the ArrayBuffer path avoids it.
  const newBuffers: Array<{ buffer: ArrayBuffer; name: string }> = [];
  for (const file of files) {
    const buffer = await file.arrayBuffer();
    const format = detectFormat(buffer);
    if (format !== 'ifcx') {
      reportFederationError(fileOpeningText('ifcx.notIfcx', { name: file.name }), 'ifcx_overlay_not_ifcx', null); // no retry: still not IFCX
      return 'failed';
    }
    newBuffers.push({ buffer, name: file.name });
  }

  // Combine: existing layers first, new overlays LAST. parseFederatedIfcx
  // treats the first file as weakest and the last as strongest, so a new
  // overlay must trail the existing stack — leading it made every added
  // overlay the WEAKEST layer, silently shadowed by the model it was
  // meant to override (#1717 V2).
  // Re-composing resets viewer state; see loadFederatedIfcx for why.
  refuseWhileWorkflowRuns(null); // awaiting callers (Flow and draft publish) own what follows the add; a card Retry would skip it
  const ifcxOverlays = [...existingOverlays, ...newBuffers];
  const recompose = async (): Promise<CompositionOutcome> => {
    if (stackModel && addModel && useViewerStore.getState().models.size > 1) return swapIfcxStack(stackModel.id, base, ifcxOverlays, addModel, requireIdle);
    const commit = commitGuard(beforePrimaryReset, requireIdle), modelId = crypto.randomUUID();
    // Before loadFile as well: a load refused only at its commit shows as a failed one, and drops an add that starts meanwhile.
    try { beforePrimaryReset?.(); } catch (error) { useViewerStore.getState().setLastLoadRetry(null); throw error; }
    await loadFile(
      base,
      { kind: 'primary', modelId },
      {
        ifcxOverlays,
        beforePrimaryReset: commit.check,
        onPrimaryReset,
        // A Retry passes the same guard, also after the load committed: what was opened or edited since would go.
        retryOperation: offerRetry ? retryComposition(recompose) : null,
      },
    );
    commit.settle();
    return outcomeOf(modelId);
  };
  return recompose();
}
