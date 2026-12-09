/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer ingest entry point for `?perf.unbounded=1`.
 *
 * Intercepts primary local `.ifc` loads BEFORE `localAdmission.preflight()`
 * (2 GiB cap) and `acquireFileBuffer()` (`SharedArrayBuffer(file.size)`),
 * keeping 100% of default viewer paths intact while mounting
 * `UnboundedSessionCoordinator` into the live WebGPU `Renderer` and store.
 */

import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { detectFormat, type IfcDataStore } from '@ifc-lite/parser';
import { nextPaintOrTimeout } from '../../lib/perf/loadTrace.js';
import { FORMAT_HEAD_BYTES, headIsZip } from './sourceBuffers.js';
import { getGlobalRenderer } from '../useBCF.js';
import { UnboundedSessionCoordinator } from '../../lib/unbounded/unbounded-coordinator.js';
import { useViewerStore } from '../../store/index.js';

let activeUnboundedCoordinator: UnboundedSessionCoordinator | null = null;

export function disposeActiveUnboundedCoordinator(): void {
  activeUnboundedCoordinator?.dispose();
  activeUnboundedCoordinator = null;
}

export interface LoadUnboundedIfcArgs {
  file: File;
  modelId: string;
  trace: Pick<LoadTrace, 'milestone' | 'finish'>;
  isCurrent: () => boolean;
  initializeModel: () => void;
  setProgress: (p: { phase: string; percent: number } | null) => void;
  setIfcDataStore: (ds: IfcDataStore | null) => void;
  setGeometryResult: (g: GeometryResult | null) => void;
  updateCoordinateInfo: (c: CoordinateInfo) => void;
  updateModel: (modelId: string, patch: Record<string, unknown>) => void;
  showLoadError: (message: string, code: string) => void;
  settleLoadUi: () => void;
}

export async function tryLoadUnboundedIfc(args: LoadUnboundedIfcArgs): Promise<boolean> {
  const probeHead = await args.file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
  if (!args.isCurrent()) return true;
  if (detectFormat(probeHead) !== 'ifc' || headIsZip(probeHead)) return false;
  await loadUnboundedIfc(args);
  return true;
}

export async function loadUnboundedIfc(args: LoadUnboundedIfcArgs): Promise<void> {
  const {
    file, modelId, trace, isCurrent, initializeModel, setProgress,
    setIfcDataStore, setGeometryResult, updateCoordinateInfo, updateModel,
    showLoadError, settleLoadUi,
  } = args;

  disposeActiveUnboundedCoordinator();
  initializeModel();
  setProgress({ phase: 'Opening unbounded IFC stream...', percent: 2 });

  const renderer = getGlobalRenderer();
  if (!renderer) {
    showLoadError('WebGPU renderer not initialized — reload and retry.', 'renderer_not_ready');
    settleLoadUi();
    return;
  }
  await renderer.whenReady();
  if (!isCurrent()) return;

  const coord = new UnboundedSessionCoordinator(file, renderer);
  activeUnboundedCoordinator = coord;

  try {
    await coord.start({
      onFirstFrame: ({ warmHit, fileKey, boundsMinYup, boundsMaxYup, dataStore }) => {
        if (!isCurrent()) { coord.dispose(); return; }
        const coordInfo: CoordinateInfo = {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: {
            min: { x: boundsMinYup[0], y: boundsMinYup[1], z: boundsMinYup[2] },
            max: { x: boundsMaxYup[0], y: boundsMaxYup[1], z: boundsMaxYup[2] },
          },
          shiftedBounds: {
            min: { x: boundsMinYup[0], y: boundsMinYup[1], z: boundsMinYup[2] },
            max: { x: boundsMaxYup[0], y: boundsMaxYup[1], z: boundsMaxYup[2] },
          },
          hasLargeCoordinates: false,
        };
        const min = boundsMinYup, max = boundsMaxYup;
        renderer.getCamera().fitToBounds(
          { x: min[0], y: min[1], z: min[2] },
          { x: max[0], y: max[1], z: max[2] },
        );
        renderer.requestRender();

        const geomResult: GeometryResult = {
          meshes: [],
          totalTriangles: renderer.getExternalTileLayer()?.getTriangleCount() ?? 0,
          totalVertices: 0,
          coordinateInfo: coordInfo,
        };
        setIfcDataStore(dataStore);
        setGeometryResult(geomResult);
        updateCoordinateInfo(coordInfo);
        updateModel(modelId, {
          name: file.name,
          loadState: 'complete',
          ifcDataStore: dataStore,
          geometryResult: geomResult,
          idOffset: 0,
          maxExpressId: 0xffffffff,
          // Pre-populate sourceContentHash so background 2D-drawing persistence
          // never launches source-identity.worker to SHA-256 a 100 GB file.
          sourceContentHash: `unbounded-v1:${fileKey}`,
        });
        useViewerStore.getState().setGeometryStreamingActive(false);
        setProgress(warmHit ? null : { phase: 'Streaming background index...', percent: 20 });
        const appendedAt = performance.now();
        void nextPaintOrTimeout(250).then((how) => {
          if (!isCurrent()) return;
          trace.milestone('geometry.firstVisible', how === 'paint' ? undefined : appendedAt);
          trace.milestone('geometry.streamComplete');
          trace.milestone(warmHit ? 'cache.storeReady' : 'parser.complete');
          trace.finish({ loadPath: warmHit ? 'unbounded-warm' : 'unbounded-cold' });
          settleLoadUi();
        });
      },
      onProgress: (phase, percent) => {
        if (isCurrent()) setProgress({ phase, percent });
      },
      onIndexComplete: ({ totalEntities, totalProducts, tileCount, scanMs }) => {
        if (!isCurrent()) return;
        console.log(
          `[unbounded] Index complete: ${totalEntities.toLocaleString()} entities, `
          + `${totalProducts.toLocaleString()} products across ${tileCount.toLocaleString()} tiles in ${(scanMs / 1000).toFixed(1)}s`,
        );
        setProgress(null);
        const triCount = renderer.getExternalTileLayer()?.getTriangleCount() ?? 0;
        const curGeom = useViewerStore.getState().geometryResult;
        if (curGeom) setGeometryResult({ ...curGeom, totalTriangles: triCount });
      },
      onError: (err) => {
        if (!isCurrent()) return;
        console.error('[unbounded] Background scan error:', err);
        showLoadError(`Unbounded IFC streaming error: ${err.message}`, 'unbounded_error');
        setProgress(null);
      },
    });
  } catch (err) {
    if (!isCurrent()) return;
    disposeActiveUnboundedCoordinator();
    const message = err instanceof Error ? err.message : String(err);
    showLoadError(`Unbounded IFC load failed: ${message}`, 'unbounded_error');
    settleLoadUi();
  }
}
