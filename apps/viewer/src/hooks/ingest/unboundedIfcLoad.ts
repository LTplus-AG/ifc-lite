/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import { toast } from '../../components/ui/toast.js';
import { getGlobalRenderer } from '../../lib/renderer-ref.js';
import { UnboundedSessionCoordinator } from '../../lib/unbounded/unbounded-coordinator.js';
import { useViewerStore } from '../../store/index.js';
import { getViewerSchemaVersion } from './viewerModelIngest.js';

interface StreamingLoad {
  file: File;
  modelId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  begin: () => void;
  publish: () => void;
  onError: (message: string, code: string) => void;
}

type Point = readonly [number, number, number];

function xyz([x, y, z]: Point) { return { x, y, z }; }

// Tile bounds already include the WASM RTC shift, in viewer Y-up metres.
export function streamingCoordinates(min: Point, max: Point, rtcZup: Point, needsShift: boolean): CoordinateInfo {
  const [x, y, z] = rtcZup;
  const restore = (p: Point) => needsShift ? { x: p[0] + x, y: p[1] + z, z: p[2] - y } : xyz(p);
  return {
    shiftedBounds: { min: xyz(min), max: xyz(max) },
    originalBounds: { min: restore(min), max: restore(max) },
    hasLargeCoordinates: false,
    originShift: { x: 0, y: 0, z: 0 },
    ...(needsShift ? { wasmRtcOffset: xyz(rtcZup) } : {}),
  };
}

/** The loader owns cancellation until publication. From that point the
 * model owns the session, including cold indexing and warm revalidation. */
export async function loadUnboundedIfc(args: StreamingLoad): Promise<void> {
  const { file, modelId, signal, isCurrent } = args;
  const renderer = getGlobalRenderer();
  if (!renderer) throw new Error('A WebGPU renderer is required to stream this model');
  await renderer.whenReady();
  if (!isCurrent() || signal.aborted) return;
  const session = new UnboundedSessionCoordinator(file, renderer);
  let unsubscribe: (() => void) | undefined;
  let published = false;
  let warned = false;
  const owns = () => useViewerStore.getState().models.get(modelId)?.isUnboundedStreaming === true;
  const dispose = () => {
    unsubscribe?.();
    signal.removeEventListener('abort', dispose);
    session.dispose();
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    await session.start({
      onAdmitted() {
        if (!isCurrent()) return dispose();
        args.begin();
        // Guard federation and edits before the first asynchronous scan.
        // The session retains the File. Full-buffer fingerprinting and export
        // subscribers must not acquire a multi-gigabyte source from the row.
        useViewerStore.getState().updateModel(modelId, { isUnboundedStreaming: true, sourceFile: undefined });
        unsubscribe = useViewerStore.subscribe(() => { if (!owns()) dispose(); });
      },
      onProgress(phase, percent) {
        if (!published && isCurrent()) useViewerStore.getState().setProgress({ phase, percent });
      },
      onReady({ dataStore, boundsMinYup, boundsMaxYup, rtcZup, needsShift, warmHit, hasPreview }) {
        if (!isCurrent() || !owns()) return dispose();
        const state = useViewerStore.getState();
        const coordinateInfo = streamingCoordinates(boundsMinYup, boundsMaxYup, rtcZup, needsShift);
        const geometryResult: GeometryResult = {
          meshes: [], coordinateInfo, totalVertices: 0, totalTriangles: renderer.getExternalTileLayer()?.getTriangleCount() ?? 0,
        };
        state.setIfcDataStore(dataStore);
        state.setGeometryResult(geometryResult);
        state.updateCoordinateInfo(coordinateInfo);
        state.updateModel(modelId, {
          isUnboundedStreaming: true, geometryResult, ifcDataStore: dataStore,
          schemaVersion: getViewerSchemaVersion(dataStore), maxExpressId: 0xffffffff, idOffset: 0,
          loadState: 'complete', geometryLoadState: 'streaming', metadataLoadState: 'bootstrapping',
          interactiveReady: hasPreview, cacheState: warmHit ? 'hit' : 'none',
        });
        renderer.getCamera().fitToBounds(xyz(boundsMinYup), xyz(boundsMaxYup));
        renderer.requestRender();
        if (!published) {
          published = true;
          signal.removeEventListener('abort', dispose);
          args.publish();
        }
      },
      onIndexComplete({ boundsMinYup, boundsMaxYup, oversizedIdCount, truncatedRecordCount }) {
        if (!owns()) return dispose();
        const state = useViewerStore.getState();
        const current = state.models.get(modelId);
        if (current?.geometryResult) {
          const { wasmRtcOffset: shift } = current.geometryResult.coordinateInfo;
          const coordinateInfo = streamingCoordinates(boundsMinYup, boundsMaxYup,
            shift ? [shift.x, shift.y, shift.z] : [0, 0, 0], !!shift);
          const geometryResult = { ...current.geometryResult, coordinateInfo };
          state.setGeometryResult(geometryResult);
          state.updateCoordinateInfo(coordinateInfo);
          state.updateModel(modelId, { geometryResult, metadataLoadState: 'lazy',
            interactiveReady: true, geometryLoadState: 'interactive' });
          if (!current.interactiveReady) renderer.getCamera().fitToBounds(xyz(boundsMinYup), xyz(boundsMaxYup));
        }
        if (oversizedIdCount || truncatedRecordCount) {
          toast.info('Partial IFC index. ' + oversizedIdCount + ' oversized IDs and ' +
            truncatedRecordCount + ' records with incomplete data.');
        }
        renderer.requestRender();
      },
      onWarning(error) {
        if (!owns()) return;
        if (!warned) toast.info(error.message);
        warned = true;
      },
      onError(error) {
        if (owns()) {
          useViewerStore.getState().updateModel(modelId, { loadState: 'error', loadError: error.message,
            interactiveReady: false, geometryLoadState: 'error', metadataLoadState: 'error' });
          args.onError(error.message, 'unbounded_error');
        }
        dispose();
      },
    });
  } catch (error) {
    dispose();
    throw error;
  }
}
