/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deferred server-side IFC parsing runtime (`useIfcServer`).
 *
 * Loaded only when a processing server is actually reachable or a `?processed=`
 * model is requested, keeping `@ifc-lite/server-client`, server mesh/data-model
 * converters, and server instancing helpers off the initial boot closure.
 */

import { useViewerStore } from '../../store/index.js';
import { loadedModelData, modelDataWriters } from './modelDataWriters.js';
import type { MeshData, CoordinateInfo } from '@ifc-lite/geometry';
import {
  IfcServerClient,
  decodeDataModel,
  isProcessedModelRef,
  processedModelSize,
  type ParquetBatch,
  type ParquetParseResponse,
  type ParquetStreamResult,
  type ParseResponse,
  type ModelMetadata,
} from '@ifc-lite/server-client';
import type { ProcessedModelSource } from '../../lib/processed-model.js';
import { getProcessingServerUrl, hasRuntimeProcessingServer } from '../../lib/processing-server.js';
import { isServerAvailable, isServerReachable } from './serverAvailability.js';
import { ProcessedModelUnavailable } from './processedModel.js';
import { ServedInstancing } from './servedInstancing.js';
import { serverModelProperties } from './useServerModelProperties.js';
import {
  type Bounds3D,
  createEmptyBounds,
  updateBoundsFromPositions,
  calculateMeshBounds,
  MAX_VALID_COORD,
  getServerStreamIntervalMs,
} from '../../utils/localParsingUtils.js';
import { convertServerDataModel, type ServerParseResult } from '../../utils/serverDataModel.js';
import { convertServerMesh } from '../../utils/serverMesh.js';
import { serverOriginShift } from '../../utils/serverOriginShift.js';
import {
  restoreMeshSiteRotation,
  restoreSharedShapesSiteRotation,
  siteHeadingAboutZ,
  siteOriginFromTransform,
  siteRotationYup,
} from '../../utils/serverSiteFrame.js';
import { mergeBounds } from '../../utils/serverInstancing.js';
import { loadPhase } from '@/lib/file-opening-text';
import { toast } from '../../components/ui/toast.js';
import { reportRefusedLengthUnit } from '../modelLoadedGeometryProps.js';
import { resolve } from '@/i18n/registry';

function reportServerLengthUnit(name: string, metadata: ModelMetadata): void {
  const id = metadata.length_unit_refused;
  if (id != null) {
    const projects = metadata.projects;
    const cause = projects?.length
      ? (projects.some(project => project.project_id === id) ? 'project' : 'factor')
      : undefined;
    reportRefusedLengthUnit(name, toast.error, cause);
    return;
  }
  // Other projects can have unreadable units even when the first one drew.
  const project = metadata.projects?.find(row => row.length_unit_status === 'unreadable');
  if (project) toast.info(resolve('loadReportPanel.unreadableProjectLength', { name, id: project.project_id }));
}

type ServerParseResultType = ParquetParseResponse | ParquetStreamResult | ParseResponse;

export interface LoadFromServerArgs {
  file: File | ProcessedModelSource;
  buffer: Pick<ArrayBuffer, 'byteLength'>;
  isStale: (() => boolean) | undefined;
  signal: AbortSignal | undefined;
  modelId: string;
  beforePublish?: () => void;
  sink?: import('./processedModelLoad.js').ServedModelSink;
}

function serverCoordinates(
  bounds: Bounds3D,
  metadata: ModelMetadata,
  siteTransform?: readonly number[],
): CoordinateInfo {
  const originShift = serverOriginShift(metadata?.coordinate_info?.origin_shift);
  const buildingRotation = siteHeadingAboutZ(siteTransform);
  const siteOrigin = siteOriginFromTransform(siteTransform);
  return {
    originShift,
    originalBounds: {
      min: {
        x: bounds.min.x + originShift.x,
        y: bounds.min.y + originShift.y,
        z: bounds.min.z + originShift.z,
      },
      max: {
        x: bounds.max.x + originShift.x,
        y: bounds.max.y + originShift.y,
        z: bounds.max.z + originShift.z,
      },
    },
    shiftedBounds: bounds,
    hasLargeCoordinates: metadata?.coordinate_info?.is_geo_referenced ?? false,
    ...(buildingRotation !== undefined ? { buildingRotation } : {}),
    ...(siteOrigin !== undefined ? { siteOrigin } : {}),
  };
}

// The stream can publish intermediate geometry before metadata arrives.
// Only the final response carries the project's unit status.
function createStreamReceiver(
  sizeMB: number,
  instancing: ServedInstancing,
  cancelled: () => boolean | undefined,
  setProgress: ReturnType<typeof useViewerStore.getState>['setProgress'],
  publishGeometry: ReturnType<typeof modelDataWriters>['setGeometryResult'],
) {
  const allMeshes: MeshData[] = [];
  let totalVertices = 0;
  let totalTriangles = 0;
  let batchCount = 0;

  const bounds = createEmptyBounds();
  let lastServerStreamRenderTime = 0;
  const SERVER_STREAM_INTERVAL_MS = getServerStreamIntervalMs(sizeMB);

  function onBatch(batch: ParquetBatch) {
    if (cancelled()) return;

    batchCount++;

    const batchMeshes: MeshData[] = [...batch.meshes, ...instancing.add(batch.shared_shapes, bounds)].map(convertServerMesh);

    for (const mesh of batchMeshes) {
      updateBoundsFromPositions(bounds, mesh.positions, MAX_VALID_COORD, mesh.origin ?? null);
      totalVertices += mesh.positions.length / 3;
      totalTriangles += mesh.indices.length / 3;
    }

    for (let i = 0; i < batchMeshes.length; i++) allMeshes.push(batchMeshes[i]);

    const now = performance.now();
    const shouldRender = batchCount === 1 || (now - lastServerStreamRenderTime >= SERVER_STREAM_INTERVAL_MS);

    if (shouldRender) {
      lastServerStreamRenderTime = now;

      setProgress({
        ...loadPhase('batch', { number: batchCount }),
        percent: Math.min(15 + (batchCount * 5), 85),
      });

      const coordinateInfo = {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: bounds,
        shiftedBounds: bounds,
        hasLargeCoordinates: false,
      };

      publishGeometry({
        meshes: [...allMeshes],
        totalVertices,
        totalTriangles,
        coordinateInfo,
      });
    }
  }

  function finish(metadata: ModelMetadata): MeshData[] {
    const coordinateInfo = serverCoordinates(bounds, metadata);
    const instancedGeometryAabbs = instancing.aabbs(new Set(allMeshes.map((m) => m.expressId)), coordinateInfo.originShift);
    publishGeometry({
      meshes: allMeshes,
      totalVertices,
      totalTriangles,
      coordinateInfo,
      ...(instancedGeometryAabbs ? { instancedGeometryAabbs } : {}),
    });
    return allMeshes;
  }
  return { onBatch, finish };
}

export async function loadFromServerImpl({
  file,
  buffer,
  isStale,
  signal,
  modelId,
  beforePublish,
  sink,
}: LoadFromServerArgs): Promise<boolean> {
  const { start: hydrateProperties, cancel: cancelProperties } = serverModelProperties;
  const cancelled = () => signal?.aborted || isStale?.();
  if (cancelled()) return false;
  if (!beforePublish && !sink) cancelProperties(modelId);
  const { setProgress: storeProgress } = useViewerStore.getState();
  const { setGeometryResult } = modelDataWriters(modelId);
  const setProgress: typeof storeProgress = sink ? () => {} : storeProgress;
  // A processed model has no fallback, so its failures reach the caller to be worded; an
  // upload's stay silent here and fall back to local processing.
  const processed = isProcessedModelRef(file);
  let published = false;
  // Shapes the server sent once stay GPU-instanced, as a local parse's do; queued once this load owns the slot.
  const instancing = new ServedInstancing(modelId);
  const publishGeometry: typeof setGeometryResult = (result) => {
    if (sink) { sink.geometry = result; return; }
    if (beforePublish) {
      const progress = useViewerStore.getState().progress;
      beforePublish();
      setProgress(progress);
    }
    if (!published) cancelProperties(modelId);
    published = true;
    setGeometryResult(result);
    instancing.begin();
  };
  try {
    setProgress({ ...loadPhase('connecting'), percent: 5 });

    const serverUrl = (processed ? file.serverUrl : undefined) ?? getProcessingServerUrl();
    const client = new IfcServerClient({ baseUrl: serverUrl });

    // Silent server availability check (cached, no error logging). A processed model skips the
    // health round trip: its geometry request asks the same question, and a down server ends in
    // the same error card either way.
    const explicitlyConfigured = (processed && file.serverUrl !== undefined) || hasRuntimeProcessingServer();
    const serverAvailable = processed
      ? isServerReachable(serverUrl, undefined, explicitlyConfigured)
      : await isServerAvailable(serverUrl, client, explicitlyConfigured);
    if (!serverAvailable) {
      if (processed) throw new ProcessedModelUnavailable(serverUrl === '' ? 'no-server' : 'unreachable');
      return false;
    }
    // The route follows the size the server parses; the model info shows the file as opened.
    // They differ for an .ifcZIP upload, whose buffer is already unwrapped.
    const parsedBytes = processed ? processedModelSize(file.bytes) : buffer.byteLength;
    const openedBytes = processed ? parsedBytes : file.size;

    if (cancelled()) return false;
    setProgress({ ...loadPhase('onServer'), percent: 15 });

    // Check if Parquet is supported (requires parquet-wasm)
    const parquetSupported = await client.isParquetSupported();
    if (cancelled()) return false;

    let allMeshes: MeshData[];
    let result: ServerParseResultType;
    const sharedBounds = createEmptyBounds(); // the instanced occurrences' extent, non-streaming paths

    const fileSizeMB = parsedBytes / (1024 * 1024);
    const USE_STREAMING_THRESHOLD_MB = 150;
    // A processed model of unknown size streams: the streamed route works at any size.
    const streaming = parquetSupported && (fileSizeMB > USE_STREAMING_THRESHOLD_MB || (processed && parsedBytes === 0));

    if (streaming) {
      const receiver = createStreamReceiver(
        parsedBytes === 0 ? Infinity : fileSizeMB, instancing, cancelled, setProgress, publishGeometry,
      );
      result = await client.parseParquetStream(file, receiver.onBatch, { signal, sharedShapes: true, sharedBuffers: true });
      if (cancelled()) return false;
      allMeshes = receiver.finish(result.metadata);
    } else if (parquetSupported) {
      const parquetResult = await client.parseParquet(file, { signal, sharedShapes: true, sharedBuffers: true });
      if (cancelled()) return false;
      result = parquetResult;

      setProgress({ ...loadPhase('convertingMeshes'), percent: 70 });

      const siteRot = siteRotationYup(parquetResult.mesh_coordinate_space, parquetResult.site_transform);
      const flatMeshes = parquetResult.meshes.map((m) => {
        const mesh = convertServerMesh(m);
        return siteRot ? restoreMeshSiteRotation(mesh, siteRot) : mesh;
      });
      const sharedShapes = siteRot
        ? restoreSharedShapesSiteRotation(parquetResult.shared_shapes, siteRot)
        : parquetResult.shared_shapes;
      allMeshes = [...flatMeshes, ...instancing.add(sharedShapes, sharedBounds).map(convertServerMesh)];
    } else {
      if (processed) throw new ProcessedModelUnavailable('parquet-init');
      result = await client.parse(file, { signal });
      if (cancelled()) return false;

      setProgress({ ...loadPhase('convertingMeshes'), percent: 70 });

      const jsonResult = result as ParseResponse;
      const siteRot = siteRotationYup(jsonResult.mesh_coordinate_space, jsonResult.site_transform);
      allMeshes = jsonResult.meshes.map((m) => {
        const mesh = convertServerMesh(m);
        return siteRot ? restoreMeshSiteRotation(mesh, siteRot) : mesh;
      });
    }

    if (!streaming) {
      const { bounds } = calculateMeshBounds(allMeshes);
      mergeBounds(bounds, sharedBounds);

      const siteTransform = 'site_transform' in result ? result.site_transform : undefined;
      const coordinateInfo = serverCoordinates(bounds, result.metadata, siteTransform);
      const { originShift } = coordinateInfo;
      setProgress({ ...loadPhase('renderingGeometry'), percent: 80 });
      const instancedGeometryAabbs = instancing.aabbs(new Set(allMeshes.map((m) => m.expressId)), originShift);
      publishGeometry({
        meshes: allMeshes,
        totalVertices: Math.max(0, result.stats.total_vertices - instancing.vertices),
        totalTriangles: Math.max(0, result.stats.total_triangles - instancing.triangles),
        coordinateInfo,
        ...(instancedGeometryAabbs ? { instancedGeometryAabbs } : {}),
      });
    }

    if (cancelled()) return false;
    reportServerLengthUnit(processed ? file.sha256.slice(0, 12) : file.name, result.metadata);
    if (instancing.occurrences > 0) console.log(`[useIfc] Server geometry: ${allMeshes.length} flat meshes, ${instancing.occurrences} instanced occurrences in ${instancing.shards.length} shards`);
    const properties = async (propertySignal: AbortSignal) => {
      const included = 'data_model' in result ? result.data_model : null;
      const dataModelBuffer = included?.byteLength ? included : await client.fetchDataModel(result.cache_key, { signal: propertySignal });
      if (!dataModelBuffer) return null;
      const dataModel = await decodeDataModel(dataModelBuffer);
      return convertServerDataModel(dataModel, result as ServerParseResult, { size: openedBytes }, allMeshes);
    };
    if (sink) Object.assign(sink, { instancedShards: [...instancing.shards], properties });
    else { instancing.complete(); hydrateProperties(modelId, isStale, properties); }
    setProgress({ ...loadPhase('complete'), percent: 100 });
    return true;
  } catch (err) {
    if (cancelled()) return false;
    if (processed || (beforePublish && published)) {
      // What was drawn stays on screen: the model keeps the boxes that name its instances (#14549).
      const drawn = published ? loadedModelData(modelId).geometryResult : null;
      const instancedGeometryAabbs = drawn && instancing.aabbs(new Set(drawn.meshes.map((m) => m.expressId)), drawn.coordinateInfo.originShift);
      if (instancedGeometryAabbs) setGeometryResult({ ...drawn, instancedGeometryAabbs });
      throw err;
    }
    console.error('[useIfc] Server parse failed:', err);
    return false;
  }
}
