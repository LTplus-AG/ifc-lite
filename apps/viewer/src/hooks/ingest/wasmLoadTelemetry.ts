/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `ifc_model_loaded` capture that ends `loadFile`'s WASM path, and the
 * steady-state render-stats report after it. Moved out of `useIfcLoader.ts`
 * (module-size budget); behaviour is unchanged.
 */

import type { GeometryDiagnostics, SkippedHungElements, TessellationQuality } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { buildModelLoadedPayload, captureModelLoaded } from '../../utils/loadTelemetry.js';
import { reportRenderStats } from '../../utils/renderStatsReport.js';
import { buildModelLoadedGeometryProps } from '../modelLoadedGeometryProps.js';
import type { LoadTarget } from '../useIfcLoader.js';
import type { GeometryStreamState } from './geometryStreamState.js';
import type { DataModelMarks } from './stepDataModelParse.js';

export interface WasmLoadTelemetry {
  file: File;
  format: string;
  target: LoadTarget;
  fileSizeMB: number;
  trace: LoadTrace;
  resolvedCacheTier: string;
  state: GeometryStreamState;
  fileReadMs: number;
  dataModelMarks: DataModelMarks;
  firstAppendGeometryBatchMs: number | null;
  firstVisibleGeometryMs: number | null;
  wasHidden(): boolean;
  loadDiagnostics: GeometryDiagnostics | null;
  skippedHungElements: SkippedHungElements | undefined;
  loadTessellationTier: TessellationQuality | undefined;
  skipSmallCutsAtLoad: boolean;
  isResourceRetryLoad: boolean;
  isStale(): boolean;
}

export function captureWasmModelLoaded(telemetry: WasmLoadTelemetry): void {
  const {
    file, format, target, fileSizeMB, trace, resolvedCacheTier, fileReadMs, dataModelMarks, firstAppendGeometryBatchMs, firstVisibleGeometryMs, wasHidden,
    loadDiagnostics, skippedHungElements, loadTessellationTier, skipSmallCutsAtLoad, isResourceRetryLoad, isStale,
  } = telemetry;
  const { seenMeshCount, seenVertexCount, seenTriangleCount, streamCompleteMs, finalCsgFailures, compactRecords } = telemetry.state;
  const totalElapsedMs = trace.finish({ loadPath: 'wasm', cacheTier: resolvedCacheTier });
  const totalVertices = seenVertexCount;
  console.log(`[ifc-lite] ${file.name} (${fileSizeMB.toFixed(1)}MB) → ${seenMeshCount} meshes, ${(totalVertices / 1000).toFixed(0)}k verts in ${(totalElapsedMs / 1000).toFixed(1)}s`);
  const totalTriangles = seenTriangleCount;
  // Single home for this payload — see `utils/loadTelemetry.ts` for why
  // `was_hidden: false` and `total_csg_failures: 0` must survive to the
  // wire. captureModelLoaded also retains the snapshot for the device-loss
  // report (#2624): if the GPU device later dies, its capture can say how
  // big the model on the device was.
  captureModelLoaded(
    {
      ...buildModelLoadedPayload({
        format,
        fileSizeMB,
        loadTarget: target.kind,
        loadPath: 'wasm',
        meshCount: seenMeshCount,
        totalElapsedMs,
        totalVertices,
        totalTriangles,
        fileReadMs,
        metadataCompleteMs: dataModelMarks.metadataCompleteMs,
        firstGeometryBatchMs: firstAppendGeometryBatchMs,
        firstVisibleGeometryMs,
        streamCompleteMs,
        totalCsgFailures: finalCsgFailures,
        wasHidden: wasHidden(), compactRecords: compactRecords.produced(),
      }),
      // Geometry attribution (#2388): the CSG-failure counts this load
      // actually recorded, plus the two fidelity inputs (tier + small-cut
      // skip) that change triangle counts WITHOUT changing the mesh roster
      // and that no failure counter can see. Without these, a repeat of
      // #2388 is unattributable from telemetry. `total_csg_failures` here
      // is the same value `buildModelLoadedPayload` already put on the
      // payload (both read the streaming `complete` event's diagnostics),
      // so the spread below is a same-value overwrite, not a conflicting one.
      ...buildModelLoadedGeometryProps({
        diagnostics: loadDiagnostics,
        skippedHungElements,
        tessellationTier: loadTessellationTier,
        skipSmallCuts: skipSmallCutsAtLoad,
        isResourceRetry: isResourceRetryLoad,
      }),
    },
    { fileSizeMB, totalTriangles, meshCount: seenMeshCount }, trace,
  );
  // Steady-state draw-call/GPU-memory telemetry (issue #1682) — fired
  // separately from ifc_model_loaded because it must wait for the scene
  // to settle (queue drain + fragment finalize), which happens after this
  // summary on large models. Fire-and-forget by design; the stale guard
  // hands off to the newer load's reporter when a load supersedes this one.
  void reportRenderStats({
    fileName: file.name,
    fileSizeMB,
    isStale: () => isStale(),
  });
}
