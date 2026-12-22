/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The end of every server load `loadFile` makes (upload, processed model):
 * the source identity, finalize, and its `ifc_model_loaded` capture. Moved
 * out of `useIfcLoader.ts` (module-size budget); behaviour is unchanged.
 */

import type { LoadTrace } from '@ifc-lite/load-trace';
import { startLoadSourceIdentity } from '@/lib/model-placement/loaded-source-identity';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { type ViewerState, useViewerStore } from '@/store';
import { captureModelLoaded, snapshotFromGeometry } from '../../utils/loadTelemetry.js';
import { LOAD_COMPLETE } from '../modelLoadCanceller.js';
import type { LoadTarget } from '../useIfcLoader.js';
import type { FinalizeModel } from './modelFinalize.js';
import { servedModelParts, type ServedModelSink } from './processedModelLoad.js';
import type { StreamingFileOocSession } from './streamingFileOoc.js';
import { getViewerSchemaVersion } from './viewerModelIngest.js';

/** The load's source identities, which a server load may still have to compute. */
export interface LoadSourceIdentity {
  modelSourceIdentity: string;
  placementIdentity: Promise<string | undefined>;
}

export interface ServerLoadCompletionContext {
  file: File | undefined;
  modelId: string;
  target: LoadTarget;
  processedModel: unknown;
  fileSizeMB: number;
  totalStartTime: number;
  wasHidden(): boolean;
  isResourceRetryLoad: boolean;
  trace: LoadTrace;
  isStale(): boolean;
  metadataAbort: AbortController;
  identity: LoadSourceIdentity;
  /** Read when the load completes: format detection and the out-of-core session come later. */
  format(): string;
  oocSession(): StreamingFileOocSession;
  updateModel: ViewerState['updateModel'];
  finalizeModel: FinalizeModel;
  settleLoadUi(progress: typeof LOAD_COMPLETE): void;
}

export function createServerLoadCompletion(ctx: ServerLoadCompletionContext) {
  const {
    file, modelId, target, processedModel, fileSizeMB, totalStartTime, wasHidden, isResourceRetryLoad, trace, isStale, metadataAbort, identity,
    updateModel, finalizeModel, settleLoadUi,
  } = ctx;
  // Ends every server load, upload or processed model: the geometry is in the active slot, or a federated slot's `served`.
  return async (served?: ServedModelSink) => {
    if (file && !identity.modelSourceIdentity) {
      const fingerprint = await computeSourceFingerprintFromBlob(file);
      if (isStale()) return;
      identity.modelSourceIdentity = `${file.name}:${fingerprint.hex}`;
      updateModel(modelId, { sourceFingerprint: identity.modelSourceIdentity });
      identity.placementIdentity = startLoadSourceIdentity(modelId, file, () => isStale());
    } else if (file && ctx.oocSession().active) {
      ctx.oocSession().resolveServerIdentity(() => placementSourceIdentity(file, () => isStale()));
    }
    const state = useViewerStore.getState();
    const parts = served ? await servedModelParts(served, metadataAbort.signal, isStale, modelId) : { ifcDataStore: state.ifcDataStore, geometryResult: state.geometryResult, instancedShards: [] };
    if (!parts) return; // a primary's shards were queued live; a federated slot's go after `addModel` (#11861)
    await finalizeModel(parts.ifcDataStore, parts.geometryResult, getViewerSchemaVersion(parts.ifcDataStore), { loadPath: 'server' }, parts.instancedShards);
    if (isStale()) return;
    const serverTotalMs = trace.finish({ loadPath: 'server' });
    console.log(`[useIfc] TOTAL LOAD TIME (server): ${serverTotalMs.toFixed(0)}ms`);
    // Geometry attribution (#2388), server row: `is_resource_retry`, never the two fidelity fields.
    // A resource retry re-enters `loadFile` and can land here after a WASM attempt failed, so the
    // flag tells that row apart. `tessellation_tier` / `skip_small_cuts` describe LOCAL-WASM
    // tessellation, which the server never applies (it caches canonical full-fidelity geometry
    // under its own key): reporting them would fabricate exactly the attribution #2388 prevents.
    captureModelLoaded({ format: ctx.format(), file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: target.kind, load_path: 'server', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden(), is_resource_retry: isResourceRetryLoad, processed_model: processedModel !== undefined }, snapshotFromGeometry(fileSizeMB, parts.geometryResult), trace);
    settleLoadUi(LOAD_COMPLETE);
  };
}
