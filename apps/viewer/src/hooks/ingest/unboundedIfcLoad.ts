/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { toast } from '../../components/ui/toast.js';
import { dismiss, getToasts } from '../../components/ui/toast-store.js';
import { resolve } from '../../i18n/registry.js';
import { refusalFrom, shownRefusal } from '../../lib/refusal.js';
import { getGlobalRenderer, isGlobalRendererConfigured, subscribeGlobalRenderer } from '../../lib/renderer-ref.js';
import { lengthUnitFailure } from '../../lib/unbounded/length-unit-refusal.js';
import { storageFailure, storageRefusal } from '../../lib/unbounded/opfs-storage-error.js';
import { streamingWarningText } from './streaming-warning-text.js';
import { captureCameraPose, UnboundedPreAdmissionError } from '../../lib/unbounded/unbounded-layer-binding.js';
import { formatSize, type UnboundedStorageCheckResult } from '../../lib/unbounded/opfs-quota-guard.js';
import type { UnboundedDataStore } from '../../lib/unbounded/unbounded-data-store.js';
import { UnboundedSessionCoordinator } from '../../lib/unbounded/unbounded-coordinator.js';
import { readMixedProjectUnits } from '../../lib/unbounded/unbounded-project-units.js';
import { mixedProjectUnitMessages } from '../../lib/units/mixed-project-units.js';
import { useViewerStore } from '../../store/index.js';
import { waitRendererReady } from '../sceneSnapshotLoad.js';
import { webGPUUnavailable } from '../useWebGPU.js';
import type { LoadFailureReporter } from './loadFailureReport.js';
import { getViewerSchemaVersion } from './viewerModelIngest.js';

interface StreamingLoad {
  file: File;
  modelId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  begin: () => void;
  publish: () => void;
  onError: LoadFailureReporter;
  /** Ends the loading UI for a load refused before the session starts. */
  settle: () => void;
  /** When true (optional < 2 GiB streaming), pre-admission capability failures return `'fallback'` so standard admission runs. */
  fallbackAllowed?: boolean;
}

type Point = readonly [number, number, number];

function xyz([x, y, z]: Point) { return { x, y, z }; }

type StreamingFrame = Omit<CoordinateInfo, 'shiftedBounds' | 'originalBounds'>;

export function streamingFrame(rtcZup: Point, needsShift: boolean): StreamingFrame {
  return {
    hasLargeCoordinates: false,
    originShift: { x: 0, y: 0, z: 0 },
    ...(needsShift ? { wasmRtcOffset: xyz(rtcZup) } : {}),
  };
}

// Preview and full-index bounds are already in the same Y-up render frame.
export function streamingCoordinates(min: Point, max: Point, frame: StreamingFrame): CoordinateInfo {
  const offset = totalYupOffset(frame);
  const restore = (p: Point) => ({ x: p[0] + offset.x, y: p[1] + offset.y, z: p[2] + offset.z });
  return {
    ...frame,
    shiftedBounds: { min: xyz(min), max: xyz(max) },
    originalBounds: { min: restore(min), max: restore(max) },
  };
}

/** The file would have been streamed. Say why it takes the ordinary way, and with it far more memory (#14928). */
function explainOrdinaryLoad(storage: UnboundedStorageCheckResult | undefined): void {
  let message: string;
  if (!storage) message = resolve('unboundedStreaming.fallback.webgpu');
  else if (storage.reason === 'already-open') message = resolve('unboundedStreaming.fallback.alreadyOpen');
  else if (storage.reason && storageRefusal(storage.reason).code === 'unbounded_storage_too_small') {
    message = resolve('unboundedStreaming.fallback.space', { needed: formatSize(storage.requiredBytes), available: formatSize(storage.availableBytes ?? 0) });
  } else message = resolve('unboundedStreaming.fallback.storage');
  toast.info(message, undefined, 15_000);
}

/** The loader owns cancellation until publication. From that point the
 * model owns the session, including cold indexing and warm revalidation. */
export async function loadUnboundedIfc(args: StreamingLoad): Promise<'handled' | 'fallback'> {
  const { file, modelId, signal, isCurrent } = args;
  // The load mounts the viewport, so the renderer may still be starting here.
  const renderer = await waitRendererReady(() => !isCurrent() || signal.aborted);
  if (!isCurrent() || signal.aborted) return 'handled';
  if (!renderer) {
    if (args.fallbackAllowed) {
      console.warn('[useIfc] WebGPU renderer unavailable for optional local streaming; falling back to standard loader.');
      explainOrdinaryLoad(undefined);
      return 'fallback';
    }
    // Without WebGPU a retry fails the same way, so it gets no Retry.
    if (webGPUUnavailable()) args.onError(resolve('unboundedStreaming.error.webgpu'), 'unbounded_webgpu_unavailable', null);
    else args.onError(resolve('unboundedStreaming.error.rendererUnavailable'), 'unbounded_renderer_unavailable');
    args.settle();
    return 'handled';
  }
  let unsubscribe: (() => void) | undefined;
  let admitted = false;
  let published = false;
  let warned = false;
  /** The pose the loader chose. Once it differs, the view belongs to the user. */
  let fittedPose: string | undefined;
  /** Only a tile told where the model is, and the view had its chance to go there. */
  let placedByTile = false;
  const readPose = () => {
    const pose = captureCameraPose(session.getRenderer());
    if (!pose) return undefined;
    // A remount restores orthoSize only in orthographic mode; in perspective it has no effect on the view.
    return JSON.stringify(pose.projectionMode === 'orthographic' ? pose : { ...pose, orthoSize: undefined });
  };
  /** The stores this session has published: a rebuilt index gets a new one. Another model can take over the ID. */
  const stores = new WeakSet<object>();
  const owns = () => {
    const model = useViewerStore.getState().models.get(modelId);
    return model?.isUnboundedStreaming === true && (!published || (model.ifcDataStore !== null && stores.has(model.ifcDataStore)));
  };
  let streamedStore: UnboundedDataStore | undefined;
  const mixedUnitsNotice = `mixed-project-units:${modelId}:`;
  /** #14566: the index knows the projects, their units are read from the file. */
  const reportMixedUnits = async (store: UnboundedDataStore, projectIds: number[], drawn: Parameters<typeof readMixedProjectUnits>[2]) => {
    const mixedProjectUnits = await readMixedProjectUnits(store, projectIds, drawn);
    // The model may have been closed, or opened again under the same id, while the file was read.
    if (streamedStore !== store || useViewerStore.getState().models.get(modelId)?.ifcDataStore !== store) return;
    useViewerStore.getState().updateModel(modelId, { mixedProjectUnits });
    mixedProjectUnitMessages(resolve, file.name, mixedProjectUnits)
      .forEach((message, i) => toast.error(message, `${mixedUnitsNotice}${i}`));
  };
  const session = new UnboundedSessionCoordinator(
    file,
    renderer,
    (sessionSignal) => waitRendererReady(() => sessionSignal.aborted || (!published && (!isCurrent() || signal.aborted))),
    (onRendererChanged) => {
      const read = () => {
        const current = getGlobalRenderer();
        return current && current.getGPUDevice() && current.getPipeline() && isGlobalRendererConfigured(current) ? current : null;
      };
      const unsub = subscribeGlobalRenderer(() => onRendererChanged(read()));
      try {
        onRendererChanged(read());
      } catch (error) {
        unsub();
        throw error;
      }
      return unsub;
    },
  );
  const dispose = () => {
    streamedStore = undefined;
    unsubscribe?.();
    signal.removeEventListener('abort', dispose);
    session.dispose();
  };
  const fail = (error: Error) => {
    const unit = lengthUnitFailure(error);
    const known = unit ?? storageFailure(error);
    const message = known ? resolve(known.key) : shownRefusal(refusalFrom(error));
    if (owns()) {
      useViewerStore.getState().updateModel(modelId, { loadState: 'error', loadError: message,
        interactiveReady: false, geometryLoadState: 'error', metadataLoadState: 'error' });
    }
    args.onError(message, known?.code ?? 'unbounded_error', unit?.retry);
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    await session.start({
      onAdmitted() {
        if (!isCurrent() || signal.aborted) return dispose();
        admitted = true;
        args.begin();
        if (!owns()) return dispose();
        unsubscribe = useViewerStore.subscribe(() => { if (!owns()) dispose(); });
      },
      onProgress(phase, percent) {
        if (!published && isCurrent()) useViewerStore.getState().setProgress({ ...phase, percent });
      },
      onUnshown(streamingUnshown) {
        if (owns()) useViewerStore.getState().updateModel(modelId, { streamingUnshown });
      },
      onReady({ dataStore, boundsMinYup, boundsMaxYup, rtcZup, needsShift, warmHit, hasPreview }) {
        if ((!published && (!isCurrent() || signal.aborted)) || !owns()) return dispose();
        const activeRenderer = session.getRenderer();
        const state = useViewerStore.getState();
        const coordinateInfo = streamingCoordinates(boundsMinYup, boundsMaxYup, streamingFrame(rtcZup, needsShift));
        const geometryResult: GeometryResult = {
          meshes: [], coordinateInfo, totalVertices: 0, totalTriangles: activeRenderer.getExternalTileLayer()?.getTriangleCount() ?? 0,
        };
        stores.add(dataStore);
        // A stale index may already have framed one of its tiles before
        // verification. The replacement gets its own first placement (#14994).
        placedByTile = false;
        streamedStore = dataStore;
        // A stale saved index is rebuilt from the changed file: what the old one said no longer holds.
        for (const { id, key } of getToasts()) if (key?.startsWith(mixedUnitsNotice)) dismiss(id);
        state.setIfcDataStore(modelId, dataStore);
        state.setGeometryResult(modelId, geometryResult);
        state.updateCoordinateInfo(modelId, coordinateInfo);
        state.updateModel(modelId, {
          isUnboundedStreaming: true, geometryResult, ifcDataStore: dataStore,
          schemaVersion: getViewerSchemaVersion(dataStore), maxExpressId: 0xffffffff, idOffset: 0,
          loadState: 'complete', geometryLoadState: 'streaming', metadataLoadState: 'bootstrapping',
          interactiveReady: hasPreview, cacheState: warmHit ? 'hit' : 'none', mixedProjectUnits: undefined,
          // A changed file is indexed anew, and what was known about the old one no longer holds.
          streamingUnshown: undefined,
        });
        activeRenderer.getCamera().fitToBounds(xyz(boundsMinYup), xyz(boundsMaxYup));
        fittedPose = readPose();
        activeRenderer.requestRender();
        if (!published) {
          published = true;
          signal.removeEventListener('abort', dispose);
          args.publish();
        }
      },
      onIndexComplete({ boundsMinYup, boundsMaxYup, oversizedIdCount, truncatedRecordCount, unreadStoreys, unresolvedDuplicates, projectIds, frame }) {
        if (!owns()) return dispose();
        const activeRenderer = session.getRenderer();
        const state = useViewerStore.getState();
        const current = state.models.get(modelId);
        if (current?.geometryResult) {
          const coordinateInfo = streamingCoordinates(boundsMinYup, boundsMaxYup, streamingFrame(frame.rtcZup, frame.needsShift));
          const geometryResult = { ...current.geometryResult, coordinateInfo };
          state.setGeometryResult(modelId, geometryResult);
          state.updateCoordinateInfo(modelId, coordinateInfo);
          state.updateModel(modelId, { geometryResult, metadataLoadState: 'lazy',
            interactiveReady: true, geometryLoadState: 'interactive' });
          // The preview only covers the start of the file. Show the whole model unless the user has moved.
          // A preview without any size leaves no pose at all: the camera sits on its target.
          if (!placedByTile && (!current.interactiveReady || readPose() === fittedPose)) {
            activeRenderer.getCamera().fitToBounds(xyz(boundsMinYup), xyz(boundsMaxYup));
            fittedPose = readPose();
          }
        }
        if (oversizedIdCount || truncatedRecordCount) {
          toast.info(resolve('notices.load.partialIndex', { oversized: oversizedIdCount, incomplete: truncatedRecordCount }));
        }
        if (unreadStoreys) toast.info(resolve('notices.load.unreadStoreys', { count: unreadStoreys }));
        if (unresolvedDuplicates) toast.info(resolve('unboundedStreaming.warning.unresolvedDuplicates'));
        activeRenderer.requestRender();
        if (streamedStore) {
          reportMixedUnits(streamedStore, projectIds, frame).catch((error: unknown) => {
            console.warn(`[useIfc] ${file.name}: could not compare the units of its projects`, error);
          });
        }
      },
      onFirstPlace({ boundsMinYup, boundsMaxYup }) {
        if (!owns() || placedByTile) return;
        placedByTile = true;
        if (readPose() !== fittedPose) return;
        const activeRenderer = session.getRenderer();
        activeRenderer.getCamera().fitToBounds(xyz(boundsMinYup), xyz(boundsMaxYup));
        activeRenderer.requestRender();
      },
      onPartsMissing(missing) {
        if (owns()) useViewerStore.getState().updateModel(modelId, { streamingPartsMissing: missing });
      },
      onWarning(error) {
        if (!owns()) return;
        console.warn(`[useIfc] ${file.name}: streaming warning`, error);
        if (!warned) toast.info(streamingWarningText(error));
        warned = true;
      },
      onError(error) {
        if (owns()) fail(error);
        dispose();
      },
    });
    return 'handled';
  } catch (error) {
    dispose();
    if (!admitted && args.fallbackAllowed && error instanceof UnboundedPreAdmissionError) {
      console.warn('[useIfc] Local streaming prerequisites unavailable before admission; falling back to standard loader:', error.message);
      explainOrdinaryLoad(error.storage);
      return 'fallback';
    }
    if (!isCurrent() || signal.aborted) throw error;
    if (error instanceof Error && (lengthUnitFailure(error) || storageFailure(error))) {
      fail(error);
      args.settle();
      return 'handled';
    }
    if (error instanceof UnboundedPreAdmissionError && error.storage?.reason) {
      const { reason, requiredBytes, availableBytes } = error.storage;
      const { key, code, retry } = storageRefusal(reason);
      const message = resolve(key, { needed: formatSize(requiredBytes), available: formatSize(availableBytes ?? 0) });
      args.onError(message, code, retry ? undefined : null);
      args.settle();
      return 'handled';
    }
    throw error;
  }
}
