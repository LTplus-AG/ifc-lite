/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `loadFile` branch for LAS / LAZ / PLY / PCD / E57 / PTS / XYZ point
 * clouds: stream chunks straight to the renderer. No on-disk cache, no server
 * upload — the data goes worker → GPU. Moved out of `useIfcLoader.ts`
 * (module-size budget); behaviour is unchanged.
 */

import { useViewerStore } from '@/store';
import { pointCloudRenderer } from './pointCloudRenderer.js';
import { identifyLoadedPlacementSource } from '@/lib/model-placement/loaded-source-identity';
import { captureModelLoaded } from '../../utils/loadTelemetry.js';
import { LOAD_COMPLETE, type createModelLoadActivity } from '../modelLoadCanceller.js';
import type { PointCloudFormat } from './pointCloudFormat.js';
import { bindPointCloudIdentity } from './pointCloudIdentity.js';
import { pointCloudSpatialReferenceFromMetadata, preparePointCloudSpatialLoad, settlePointCloudLoadFailure } from './pointCloudSpatialLoad.js';
import { removePointCloudScanCache } from './pointCloudScanCache.js';
import { stopCopcLodStream } from './copc/copcLodStream.js';
import { hasRegisteredPointCloudAlignment, unregisterPointCloudAlignment, type PointCloudSourceUnit } from './pointCloudAlignment.js';
import type { LoadBranchContext } from './modelFinalize.js';

export interface PointCloudModelLoadOptions extends LoadBranchContext {
  format: PointCloudFormat;
  activity: ReturnType<typeof createModelLoadActivity>;
  setError(error: string | null): void;
  /** Hands the load's canceller the stream's own cancel, so Cancel stops the decode. */
  ownStreamCanceller(cancel: () => void): void;
}

export async function loadPointCloudModel(opts: PointCloudModelLoadOptions): Promise<void> {
  const {
    file, format, modelId, targetKind, fileSizeMB, totalStartTime, wasHidden, trace, isStale, isCurrent, activity,
    showLoadError, settleLoadUi, setProgress, setError, updateModel, setGeometryResult, setIfcDataStore, finalize,
  } = opts;
  const updatePointCloudError = (loadError: string) => updateModel(modelId, { loadState: 'error', loadError });
  const renderer = await pointCloudRenderer({ isStale, showLoadError, settleLoadUi, updateModelError: updatePointCloudError });
  if (!renderer) return;
  setProgress({ phase: `Streaming ${format.toUpperCase()}`, percent: 5 });
  const blob = file;
  const incCount = useViewerStore.getState().incrementPointCloudAssetCount;
  const setClassCounts = useViewerStore.getState().setPointCloudClassCounts;
  // IfcMapConversion alignment (issue #1804): reuse the SAME
  // reference-model georef federated IFC loads already align to
  // (`findReferenceSpatialModel`) — a point cloud aligns to whichever
  // model is the federation anchor, not necessarily the one just
  // dropped. `null` (no loaded model has a usable IfcMapConversion)
  // leaves the scan at its raw native coordinates, unchanged from
  // before this feature existed. Every format's decoder now consumes
  // the decode-time offset (originally LAS/LAZ-only; extended to
  // E57/PLY/PCD/PTS/XYZ), so alignment applies uniformly — no
  // per-format gate or "unsupported format" toast needed.
  //
  // PR #2623 review: the offset and the aligned matrix's linear
  // factor must agree on a UNIT, and that unit is per-format, not
  // universal (see `pointCloudAlignment.ts`'s module doc). LAS/LAZ
  // coordinates are natively `IfcProjectedCRS.MapUnit`; E57 is
  // metres by spec (ASTM E2807) and PCD/PLY/PTS/XYZ have no format
  // convention so metres is the documented assumption here too.
  const sourceUnit: PointCloudSourceUnit = format === 'las' || format === 'laz' ? 'mapUnit' : 'metre';
  const onPointCloudCancelled = () => {
    activity.cancelled = true;
    useViewerStore.getState().noteLoadCancelled();
    setError(null);
  };
  let spatialLoad: Awaited<ReturnType<typeof preparePointCloudSpatialLoad>>;
  try {
    spatialLoad = await preparePointCloudSpatialLoad(file, format, sourceUnit, () => isCurrent());
  } catch (err) {
    settlePointCloudLoadFailure(err, {
      format, fileName: file.name, modelId, stage: 'preflight', isStale,
      onCancelled: onPointCloudCancelled, updateModelError: updatePointCloudError, showLoadError, settleLoadUi,
    });
    return;
  }
  let { sourceSpatialReference } = spatialLoad;
  const { alignment } = spatialLoad;
  // Publish alignment metadata only while this load owns the session.
  if (isStale()) return;
  const setAlignmentAvailable = useViewerStore.getState().setPointCloudAlignmentAvailable;
  const alignmentEnabled = useViewerStore.getState().pointCloudAlignmentEnabled;
  const [{ ingestPointCloud }] = await Promise.all([import('./pointCloudIngest.js'), import('@ifc-lite/renderer')]);
  if (isStale()) return;
  const ingest = ingestPointCloud({
    format,
    blob,
    fileName: file.name,
    fileSize: file.size,
    renderer,
    onProgress: setProgress,
    onAssetCountDelta: incCount,
    alignment,
    alignmentEnabled,
    spatialReference: sourceSpatialReference,
    onSpatialMetadata: (metadata) => {
      sourceSpatialReference ??= pointCloudSpatialReferenceFromMetadata(format, metadata);
    },
    // A superseded stream may publish counts until `done` settles.
    onClassCounts: (handleId, counts) => {
      if (isCurrent()) {
        setClassCounts(handleId, counts);
      }
    },
  });
  // Availability is derived from the live registry AFTER ingest
  // (registration is synchronous inside ingestPointCloud): the
  // panel's toggle shows iff at least one loaded scan actually has
  // an alignment registered — never for e.g. a PLY-only session or
  // after a sync ingest failure already rolled the registration back.
  setAlignmentAvailable(hasRegisteredPointCloudAlignment());
  // Expose cancellation to the UI (StatusBar shows a Cancel
  // button while this is non-null). Cleared via the
  // `clearOwnedCanceller` helper below so a later load that
  // installed its own canceller never gets clobbered by our
  // cleanup paths — the helper only nulls the store when the
  // stored function is still ours.
  const { setActiveStreamCanceller } = useViewerStore.getState();
  const cancelStream = () => ingest.streamHandle.cancel();
  opts.ownStreamCanceller(cancelStream);
  setActiveStreamCanceller(cancelStream);
  const clearOwnedCanceller = () => {
    if (useViewerStore.getState().activeStreamCanceller === cancelStream) {
      setActiveStreamCanceller(null);
    }
  };
  // ingestPointCloud's onError callback already runs renderer cleanup
  // + incCount(-1); the outer catch must NOT repeat them or the
  // pointCloudAssetCount will go negative.
  try {
    await ingest.done;
  } catch (err) {
    settlePointCloudLoadFailure(err, {
      format, fileName: file.name, modelId, stage: 'ingest', handleId: ingest.rendererHandle.id, isStale,
      onStale: () => {
        renderer.removePointCloudAsset(ingest.rendererHandle);
        setClassCounts(ingest.rendererHandle.id, null);
        unregisterPointCloudAlignment(ingest.rendererHandle.id);
        setAlignmentAvailable(hasRegisteredPointCloudAlignment());
        removePointCloudScanCache(ingest.rendererHandle.id); stopCopcLodStream(ingest.rendererHandle.id);
        clearOwnedCanceller();
      },
      onCancelled: onPointCloudCancelled, updateModelError: updatePointCloudError,
      showLoadError, onSettled: clearOwnedCanceller, settleLoadUi,
    });
    return;
  }
  clearOwnedCanceller();
  if (isStale()) {
    // A newer load already began. Drop our streamed asset and
    // skip every store/UI mutation so we don't overwrite the
    // newer model's state. The completed stream already published
    // its histogram under this handle and no model was registered
    // for the lifecycle hook to clean up, so drop the counts too.
    renderer.removePointCloudAsset(ingest.rendererHandle);
    setClassCounts(ingest.rendererHandle.id, null);
    unregisterPointCloudAlignment(ingest.rendererHandle.id);
    setAlignmentAvailable(hasRegisteredPointCloudAlignment());
    removePointCloudScanCache(ingest.rendererHandle.id); stopCopcLodStream(ingest.rendererHandle.id);
    return;
  }
  // Primary owns the active-model slots; a federated add must not touch
  // them (finalizeModel's federated branch wires via addModel instead).
  if (targetKind === 'primary') {
    setGeometryResult(ingest.geometryResult);
    setIfcDataStore(ingest.dataStore);
  }
  await finalize(ingest.dataStore, ingest.geometryResult, ingest.schemaVersion, {
    pointCloudHandleId: ingest.rendererHandle.id, loadPath: 'point-cloud',
    ...(sourceSpatialReference ? { spatialReference: sourceSpatialReference } : {}),
  });
  // Every streamed format, primary or federated: the asset takes the
  // global id and model index the model was registered under (#6887).
  bindPointCloudIdentity(renderer, ingest.rendererHandle, modelId, useViewerStore.getState().models);
  // finalizeModel may await federated alignment. Its completion belongs
  // to this session only; do not publish completion telemetry/UI state
  // into a newer load after that await.
  if (isStale()) return;
  void identifyLoadedPlacementSource(modelId, file);
  // Snapshot: points, not meshes - the ingest GeometryResult's zero
  // triangle/mesh totals are placeholders, not measurements, so only the
  // file size is recorded (absent != 0, see ModelLoadedSnapshot).
  captureModelLoaded({ format, file_size_mb: Math.round(fileSizeMB * 100) / 100, load_target: targetKind, load_path: 'point-cloud', total_elapsed_ms: Math.round(performance.now() - totalStartTime), was_hidden: wasHidden() }, { fileSizeMB }, trace);
  settleLoadUi(LOAD_COMPLETE);
}
