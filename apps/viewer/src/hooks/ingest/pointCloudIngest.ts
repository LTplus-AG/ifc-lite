/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * LAS / LAZ (and COPC, via `copc/copcLodStream.ts`) ingest path for the viewer.
 *
 * Streams a Blob through `@ifc-lite/pointcloud`'s decode worker and
 * pushes chunks directly into the renderer via the streaming API. The
 * federated model entry carries no per-chunk data — it only holds the
 * renderer handle, summary metadata, and bbox so removeModel can free
 * the GPU resources cleanly.
 */

import type { Renderer } from '@ifc-lite/renderer';
import type {
  StreamPointCloudOptions,
  StreamHandle,
  PointSourceSpatialMetadata,
} from '@ifc-lite/pointcloud';
import type { GeometryResult, ModelSpatialReference } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { SchemaVersion } from '../../store/types.js';
import {
  registerPointCloudAlignment, retargetPointCloudDecodeOrigin,
  type PointCloudAlignmentTransform,
} from './pointCloudAlignment.js';
import {
  addPointsToScanCache,
  registerPointCloudScanCache,
  setPointCloudScanCacheOrigin,
} from './pointCloudScanCache.js';
import { swapZupChunkToYup } from './pointCloudFrame.js';
import { syncPointCloudRenderFrame, watchPointCloudRenderFrame } from './pointCloudFrameSync.js';
import { streamPointCloudOrCopc } from './copc/copcLodStream.js';
import {
  cleanupPointCloudIngest,
  createPointCloudClassCountsTracker,
  createPointCloudDataStore,
  createPointCloudGeometryResult,
  maybeLogChunkClassHistogram,
} from './pointCloudIngestHelpers.js';

import type { PointCloudFormat } from './pointCloudFormat.js';
import { loadPhase } from '@/lib/file-opening-text';
export type { PointCloudFormat } from './pointCloudFormat.js';

export interface PointCloudIngestResult {
  dataStore: IfcDataStore;
  geometryResult: GeometryResult;
  schemaVersion: SchemaVersion;
  /** Renderer handle so the model removal path can free GPU resources. */
  rendererHandle: { id: number };
  /** Stream handle so the caller can `cancel()` mid-flight. */
  streamHandle: StreamHandle;
  /** Resolves once decoding finishes (or rejects on error / cancel). */
  done: Promise<void>;
}

export interface PointCloudIngestOptions {
  format: PointCloudFormat;
  blob: Blob;
  fileName: string;
  /** Source file size in bytes — used only for the synthetic data store.
   *  Point clouds stream from `blob`; the whole file is never read into
   *  memory here, so we take the size rather than an ArrayBuffer. */
  fileSize: number;
  /** Renderer to push chunks into. Streaming starts immediately. */
  renderer: Renderer;
  /** Express ID assigned to this asset (for picking + federation). The
   *  global id and model index are bound after registration (#6887,
   *  `pointCloudIdentity.ts`), since neither exists while streaming starts. */
  expressId?: number;
  /** Soft cap on points held on the GPU. Default: 25M. */
  maxPointsInMemory?: number;
  /** Hard cap on file size in bytes. Default: per format, see `streamPointCloud`. */
  maxFileSize?: number;
  /**
   * Points retained CPU-side (reservoir-sampled) for the 2D section scan
   * layer (issue #1805) — the GPU upload never keeps a JS-side copy, so
   * this is the only way the section view can select an in-band slice.
   * Default: {@link DEFAULT_SCAN_CACHE_CAPACITY}.
   */
  maxScanCachePoints?: number;
  /** Progress callback shared with the existing UI. */
  onProgress?: (progress: { phase: string; percent: number }) => void;
  /** Source-declared CRS metadata, delivered before the first GPU chunk. */
  onSpatialMetadata?: (metadata: PointSourceSpatialMetadata | undefined) => void;
  /** Notified with +1 when streaming starts and -1 if it errors. */
  onAssetCountDelta?: (delta: number) => void;
  /**
   * Classification histogram for the streamed scan (#1783). Called
   * with the renderer handle id and the running classId → point-count
   * record — periodically during streaming so the classes checklist
   * fills in progressively, and once more on completion. Called with
   * `null` when the stream errors (asset removed) or when no chunk
   * carried classifications.
   */
  onClassCounts?: (handleId: number, counts: Record<number, number> | null) => void;
  /** Abort signal to cancel ingest. */
  signal?: AbortSignal;
  /** In-process decoder seam used by integration tests; production uses the worker source. */
  createSource?: StreamPointCloudOptions['createSource'];
  /**
   * IfcMapConversion-derived alignment transform for this scan (issue
   * #1804), computed by the caller from the reference model's
   * georeference (`computePointCloudAlignment`). `undefined` when the
   * loaded model has no usable `IfcMapConversion` — the scan keeps its
   * native coordinates relative to the shared render origin.
   * When present:
   *   - decoding subtracts a nearby scan origin in f64 before narrowing,
   *     then retargets this alignment to that origin before the first chunk.
   *     This preserves detail even when the scan is far from the IFC.
   *   - the asset defaults to the ALIGNED matrix (alignment ON) and is
   *     registered so the panel's toggle can flip every loaded scan
   *     between aligned/unaligned without re-streaming.
   */
  alignment?: PointCloudAlignmentTransform;
  /** Alignment toggle's current value at ingest time. Defaults to `true`
   *  (aligned) — matches the issue's "on by default" requirement. Only
   *  consulted when `alignment` is provided. */
  alignmentEnabled?: boolean;
  /** Declared scan CRS retained even when no compatible anchor exists yet. */
  spatialReference?: ModelSpatialReference;
}

// `describeUnsupportedFormat` moved to ./unsupportedFormat.ts (#4099) — this
// module was at its module-size budget and that function has no dependency
// on the point-cloud pipeline below.

/**
 * Counter for synthetic expressIds when callers don't supply one.
 * Multiple inline-LAS/LAZ/E57 ingests in the same session would
 * otherwise collide on `1`, breaking federation lookup, picking, and
 * BCF hooks. Bumping a process-local counter is enough — the
 * FederationRegistry then layers in the per-model offset on top.
 */
let nextSyntheticExpressId = 1;

/**
 * Stream a point cloud into the renderer. Returns immediately; await
 * `result.done` for completion.
 */
export function ingestPointCloud(opts: PointCloudIngestOptions): PointCloudIngestResult {
  const expressId = opts.expressId ?? nextSyntheticExpressId++;
  // Use 'IfcGeographicElement' for PLY/PCD/LAS/LAZ — IFC4 doesn't define
  // an IfcPointCloud entity, and IfcGeographicElement is the closest
  // semantic fit (a real-world geographic feature backed by a scan).
  const handle = opts.renderer.beginPointCloudStream({
    expressId,
    ifcType: 'IfcGeographicElement',
  });
  const onCountChange = opts.onAssetCountDelta ?? (() => {});
  onCountChange(+1);
  // Reservoir-sample a bounded CPU-side copy for the 2D section scan layer
  // (issue #1805) — see pointCloudScanCache.ts for why this can't just read
  // back the GPU buffer.
  registerPointCloudScanCache(handle.id, opts.maxScanCachePoints);

  // IfcMapConversion alignment (issue #1804): register so the panel's
  // global toggle can flip this asset later, and push the initial matrix
  // now (default ON — matches the issue's "apply by default" ask).
  //
  // The aligned matrix assumes positions were decode-shifted by
  // `decodeOriginOffset` (in f64, inside the decoder). Every format's
  // streaming source now consumes `streamPointCloud`'s `originOffset`
  // (originally LAS/LAZ-only; extended to E57/PLY/PCD/PTS/XYZ), so the
  // matrix is valid for any format here — no gate needed.
  const alignment = opts.alignment;
  const alignmentEnabled = opts.alignmentEnabled ?? true;
  // Register every scan, even before a compatible anchor exists. The registry
  // retains its explicit source CRS and can atomically realign it when an IFC
  // anchor loads later; omitting raw scans made model-after-scan order depend
  // on a manual reload.
  try {
    watchPointCloudRenderFrame(opts.renderer);
    registerPointCloudAlignment(handle, alignment, alignmentEnabled, {
      sourceSpatialReference: opts.spatialReference,
      sourceUnit: opts.format === 'las' || opts.format === 'laz' ? 'mapUnit' : 'metre',
    });
    retargetPointCloudDecodeOrigin(opts.renderer, handle, alignment?.decodeOriginOffset ?? [0, 0, 0]);
  } catch (error) {
    cleanupPointCloudIngest(opts.renderer, handle, onCountChange);
    throw error;
  }

  const classCountsTracker = createPointCloudClassCountsTracker(
    () => Boolean(opts.onClassCounts),
    (counts) => opts.onClassCounts?.(handle.id, counts),
  );
  const clearClassCounts = () => opts.onClassCounts?.(handle.id, null);

  // `streamPointCloud()` can throw synchronously during validation /
  // worker setup (e.g. invalid `chunkSize`, oversized blob). The
  // renderer asset + counter increment have already happened above, so
  // a sync throw must clean those up before propagating — otherwise
  // we leak an empty GPU asset and the `pointCloudAssetCount` stays
  // permanently inflated.
  let stream: StreamHandle;
  try {
    // A COPC file (detected by its VLR) streams view-dependent LOD nodes instead (#6869).
    stream = streamPointCloudOrCopc({
      format: opts.format,
      blob: opts.blob,
      label: opts.fileName,
      maxPointsInMemory: opts.maxPointsInMemory,
      maxFileSize: opts.maxFileSize,
      signal: opts.signal,
      createSource: opts.createSource,
      autoOrigin: true,
      onOpen: (info) => {
        opts.onSpatialMetadata?.(info.spatialMetadata);
        syncPointCloudRenderFrame(opts.renderer);
        if (info.originOffset) { retargetPointCloudDecodeOrigin(opts.renderer, handle, info.originOffset); setPointCloudScanCacheOrigin(handle.id, info.originOffset); }
        opts.onProgress?.({
          ...(info.stride > 1
            ? loadPhase('pointsDownsampled', { stride: info.stride, points: info.totalPointCount.toLocaleString() })
            : loadPhase('points', { points: info.totalPointCount.toLocaleString() })),
          percent: 10,
        });
      },
      onChunk: (chunk) => {
        maybeLogChunkClassHistogram(opts.fileName, opts.format, chunk);
        // LAS / LAZ / E57 / typical scan-style PLY + PCD all store data
        // Z-up by convention (LIDAR / surveying tradition). The renderer
        // is Y-up internally — the IFCx ingest path applies the same
        // swap inside `pointcloud-extractor.ts`. Without this, the scan
        // shows up rotated 90° onto its side.
        const yUp = swapZupChunkToYup(chunk);
        opts.renderer.appendPointCloudChunk(handle, yUp);
        opts.renderer.requestRender();
        // Feed the SAME Y-up points into the bounded CPU reservoir the 2D
        // section scan layer reads from (issue #1805) — must be the
        // post-swap chunk so the retained sample and the GPU-rendered scan
        // agree on orientation.
        addPointsToScanCache(handle.id, yUp);
        classCountsTracker.recordChunk(chunk);
      },
      onProgress: (loaded, total) => {
        const pct = total > 0 ? Math.min(99, 10 + Math.floor((loaded / total) * 89)) : 50;
        opts.onProgress?.({
          ...loadPhase('pointsLoaded', { loaded: loaded.toLocaleString(), total: total.toLocaleString() }),
          percent: pct,
        });
      },
      onComplete: () => {
        opts.renderer.endPointCloudStream(handle);
        classCountsTracker.flush();
        opts.onProgress?.({ ...loadPhase('pointsComplete'), percent: 100 });
      },
      onError: () => {
        cleanupPointCloudIngest(opts.renderer, handle, onCountChange, clearClassCounts);
      },
    }, { renderer: opts.renderer, handle, onClassCounts: (counts) => opts.onClassCounts?.(handle.id, counts) });
  } catch (err) {
    cleanupPointCloudIngest(opts.renderer, handle, onCountChange, clearClassCounts);
    throw err;
  }

  return {
    dataStore: createPointCloudDataStore(opts.fileSize, expressId, opts.fileName),
    geometryResult: createPointCloudGeometryResult(expressId),
    schemaVersion: 'IFC4',
    rendererHandle: handle,
    streamHandle: stream,
    done: stream.done,
  };
}
