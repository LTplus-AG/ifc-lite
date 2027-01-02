/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { isQuantizedEnabled } from '../utils/quantizedConfig.js';
import { readPerfFlag } from './perf/flags.js';
import { sceneIdentityEnabled, tappedSceneSnapshots, resetSceneIdentityTap } from './perf/sceneIdentityTap.js';
import { appearanceSourceTriangle, MathUtils, type Renderer } from '@ifc-lite/renderer/core';
import type { MeshData } from '@ifc-lite/geometry';
import { compactHydrationStats } from '@ifc-lite/geometry/compact';
import { getPointCloudScanSample } from '@/hooks/ingest/pointCloudScanCache';
import { activeVisibilityReasons } from '@/lib/visibility/visibility-reasons';
import { useViewerStore } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { isSceneSettled } from '@/lib/scene-settled';
import { isSectionDrawingSettled } from '@/lib/section-drawing-settled';
import { geometryRestoreBackstopFires } from './geometry-restore-gate.js';
import type { PickParityRequest } from './perf/pickParity.js';

/** One resident part of an owner as plain data: no buffers, no live objects. */
export interface ScenePartSnapshot {
  geometryItemId: number | undefined;
  triangles: number;
  vertices: number;
  textured: boolean;
  color: [number, number, number, number];
  /** Canonical evaluated-surface ordinals still carried by this part. */
  sourceTriangles: number[];
}
export interface SceneFaceHitSnapshot {
  geometryItemId: number | undefined;
  sourceTriangleIndex: number;
  screen: { x: number; y: number };
}
/** What the scene currently renders for one federation-resolved id. */
export interface SceneOwnerSnapshot {
  /** Flat (resident) parts, `null` when the owner has none. */
  flat: ScenePartSnapshot[] | null;
  /** Whether the owner is currently drawn as a GPU instance. */
  instance: boolean;
  /** Placed corner positions of the flat parts, or of the instance, for exact comparisons across steps. */
  corners: number[];
  /** Client-space centre of the owner's bounds, where a viewport click would land; `null` off screen. */
  screen: { x: number; y: number } | null;
}

/** The streamed points after the exact matrix the point renderer applies. */
export interface RenderedPointCloudSnapshot {
  pointCount: number;
  points: Array<[number, number, number]>;
}

/** The current hide/isolation sets passed to the renderer, including storey filtering. */
export interface RenderVisibilitySnapshot {
  hiddenIds: number[];
  isolatedIds: number[] | null;
}

type SourceSegmentScreenProbe = (modelId: string, expressId: number, segmentIndex: number, t: number) =>
  { x: number; y: number; world: { x: number; y: number; z: number } } | null;

/** The source overlay supplies its current read-only E2E projection probe. */
export function setSourceSegmentScreenProbe(probe: SourceSegmentScreenProbe | null): void {
  const host = globalThis as Record<string, unknown>;
  if (probe) host.__ifc_lite_source_segment_screen__ = probe;
  else delete host.__ifc_lite_source_segment_screen__;
}

async function encodeColorFrame(framePromise: ReturnType<Renderer['captureColorFrame']>): Promise<string | null> {
  const frame = await framePromise;
  if (!frame) return null;
  try {
    const canvas = new OffscreenCanvas(frame.width, frame.height);
    const context = canvas.getContext('2d');
    if (!context) return null;
    // ImageData requires ArrayBuffer-backed bytes; readback's public surface
    // permits ArrayBufferLike, so make a short-lived owned copy at this E2E
    // boundary rather than leaking a SharedArrayBuffer assumption into it.
    context.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height), 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return `data:image/png;base64,${btoa(binary)}`;
  } catch (error) {
    console.warn('[Viewport] Color-frame debug encoding failed:', error);
    return null;
  }
}

/** A diagnostic must never copy an unbounded retained scan into page state. */
const RENDERED_POINT_CLOUD_DEBUG_LIMIT = 16;

function snapshot(part: MeshData): ScenePartSnapshot {
  const sourceTriangles: number[] = [];
  for (let triangle = 0; triangle < part.indices.length / 3; triangle++) {
    const source = appearanceSourceTriangle(part, triangle);
    if (source !== undefined) sourceTriangles.push(source);
  }
  return { geometryItemId: part.geometryItemId, triangles: part.indices.length / 3, vertices: part.positions.length / 3,
    textured: !!(part.uvs && (part.texture || (part.textureRef && part.textureBitmap))), color: [...part.color] as ScenePartSnapshot['color'], sourceTriangles };
}

/**
 * Read-only debug/e2e hooks on `globalThis`, the same convention as
 * `__ifc_lite_viewer_store__`: live frame stats, resident GPU/CPU bytes and a
 * per-owner scene snapshot for Playwright assertions and console inspection.
 * Installed by the viewport when its renderer is ready, cleared on teardown.
 */
export function installViewportDebugHooks(
  renderer: Renderer,
  visibility: () => { hiddenIds: ReadonlySet<number>; isolatedIds: ReadonlySet<number> | null },
  annotationLineVertexCount: () => number,
  gridLineVertexCount?: () => number,
): void {
  const host = globalThis as Record<string, unknown>;
  const restoreHook = host.__ifc_lite_geometry_restore_test__ as { backstopFires?: number; geometryRestoreBackstopFires?: () => number } | undefined;
  if (restoreHook) restoreHook.geometryRestoreBackstopFires = geometryRestoreBackstopFires;
  const timingFlag = readPerfFlag('gpuFrameTiming');
  // Opt-in only: a renderer starts with timing off, so the default install
  // still just stores the renderer (#5895 witness contract).
  if (timingFlag === true || timingFlag === 1 || timingFlag === '1') renderer.setGpuFrameTiming(true);
  // #13694: the BeginFrame rig can finish the viewport's deferred pipeline
  // validation before choosing a file. Never opt a disabled scene into it.
  if (host.__ifc_lite_frame_probe__) {
    host.__ifc_lite_prepare_frame_pipelines__ = async () => isQuantizedEnabled() && renderer.enableQuantizedBatches();
  }
  // Scoreboard identity pass only (`?perf.sceneIdentity=1`): hash what the scene holds, after the timer.
  if (sceneIdentityEnabled()) {
    host.__ifc_lite_scene_identity__ = async (opts?: { perElement?: boolean }) => {
      const scene = renderer.getScene();
      const { scenePieceIdentity } = await import('./perf/sceneIdentity.js');
      // The viewer's own settled check (queued meshes, streaming fragments, pending shards too), so the
      // scoreboard never hashes a scene that is still filling in (review #9863).
      const { isSceneSettled } = await import('./scene-settled.js');
      const settled = isSceneSettled();
      const tap = tappedSceneSnapshots();
      const pieces = scenePieceIdentity(scene);
      return { settled, hydrating: scene.isSceneSnapshotHydrating(), finalizing: scene.isFinalizeInProgress(), instancedEntities: scene.getInstancedEntityCount(),
        pieces: { pieces: pieces.pieces, elements: pieces.elements, sig: pieces.sig, ...(opts?.perElement ? { perElement: pieces.perElement } : {}) },
        snapshots: tap.snapshots, pending: tap.pending };
    };
  }
  // Constant-time read of the renderer-owned snapshot; no scene collection walks.
  host.__ifc_lite_render_frame__ = () => renderer.getFrameStats();
  // Compact geometry (primary loads past the small-file tier): pages drawn, and how many compact meshes something decoded back to f32 (0 after a plain load);
  // `scene`: meshes on pages, and those the scene sent to buckets decoded, by reason.
  host.__ifc_lite_compact_stats__ = () => {
    const scene = renderer.getScene();
    return {
      pages: scene.getBatchedMeshes().filter((batch) => batch.indexFormat === 'uint16').length,
      decoded: compactHydrationStats(),
      scene: scene.getCompactStats?.() ?? null,
    };
  };
  // Constant-time: the viewer's own settled rule (store not streaming, no pending shards, no queued meshes,
  // no streaming fragments, no finalize running), and a wanted section drawing (cap, 2D panel) caught up
  // with the live cut, so a screenshot never races the cap (#11428). The load scoreboard gates its
  // interactive mark on it; a load with no section open is unaffected.
  host.__ifc_lite_scene_settled__ = () => isSceneSettled() && isSectionDrawingSettled(useViewerStore.getState());
  host.__ifc_lite_render_stats__ = () => ({
    gpuTiming: renderer.getGpuFrameTiming(),
    adapter: renderer.getAdapterInfo(),
    frame: renderer.getFrameStats(),
    // `total` stays the scene geometry sum; `renderTargets` carries the
    // screen-sized attachments (MSAA colour/object-id/depth, picker, post passes).
    gpu: { ...renderer.getScene().getResidentGpuBytes(), renderTargets: renderer.getRenderTargetBytes() },
    cpuBytes: renderer.getScene().getResidentCpuBytes(),
    // Instanced occurrences/templates and the GPU-driven pool's engagement (gpu-instancing-phase2 qualification).
    instancing: renderer.getScene().getInstancingStats?.() ?? null,
    // GPU-resident point-cloud points: what COPC LOD bounds by its budget (#6869).
    pointCloudPoints: renderer.getPointCloudPointCount(),
    // Internal Gaussian adapter residency and pass counters (#8565): no capture contents.
    gaussianSplats: renderer.gaussianSplats.getStats(),
  });
  // Renderer-owned color evidence for hardware E2E. The RGBA bytes are copied
  // before the production frame submits, so this avoids compositor retention
  // and exposes no scene/model data to the browser test.
  // Opt-in diagnostic shares the production copy, never schedules a second frame.
  if (import.meta.env.VITE_GAUSSIAN_SPLATS === 'internal-unqualified') host.__ifc_lite_capture_color_diagnostic__ = async () => {
    const frame = await renderer.captureColorFrame(true);
    if (!frame || !frame.duplicate) return null;
    const base64 = (bytes: Uint8ClampedArray) => {
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    };
    return { width: frame.width, height: frame.height, metadata: frame.metadata,
      raw: base64(frame.rgba), duplicate: base64(frame.duplicate), png: await encodeColorFrame(Promise.resolve(frame)) };
  };
  host.__ifc_lite_capture_color_frame__ = () => encodeColorFrame(renderer.captureColorFrame());
  // CPU geometry still referenced on the main thread, by holder (#10264). One walk per call, loaded on first use.
  host.__ifc_lite_cpu_geometry_held__ = async () => {
    const { measureCpuGeometryHeld } = await import('./perf/cpuGeometryHeld.js');
    const { uncutTerrainMeshes } = await import('./site-context/uncut-terrain.js');
    const state = useViewerStore.getState();
    return measureCpuGeometryHeld({ models: state.models.values(), geometryResult: state.geometryResult,
      removedMeshes: state.removedMeshes.values(), uncutTerrain: uncutTerrainMeshes(), renderer });
  };
  // Test/debug-only live geometry backing (#10264). Loaded on first use; releases nothing.
  host.__ifc_lite_geometry_backing__ = async (command: import('./geometry-backing/backing-debug-hook.js').GeometryBackingCommand) => {
    const { geometryBackingCommand } = await import('./geometry-backing/backing-debug-hook.js');
    return geometryBackingCommand(useViewerStore, renderer, command, visibility);
  };
  // GPU click pick vs the exact CPU raycast over a texel grid, under the current
  // hide/isolate (#10264 S1). Loaded on first use; drives no frame or load path.
  host.__ifc_lite_pick_parity__ = async (request: Omit<PickParityRequest, 'options' | 'isAnnotationOwner'>) => {
    const { runPickParity } = await import('./perf/pickParity.js');
    const { hiddenIds, isolatedIds } = visibility();
    const isAnnotationOwner = (globalId: number): boolean => {
      const ref = resolveEntityRef(globalId);
      const type = useViewerStore.getState().models.get(ref.modelId)?.ifcDataStore?.entities.getTypeName(ref.expressId) ?? '';
      return /^Ifc(Annotation|Grid|GridAxis)$/i.test(type);
    };
    return runPickParity(renderer, { ...request, isAnnotationOwner, options: { hiddenIds: new Set(hiddenIds), isolatedIds: isolatedIds ? new Set(isolatedIds) : null } });
  };
  // The camera's world view-projection, the matrix every mesh draw packs as
  // `uniforms.viewProj` (the depth nudge reads its projection from it, #6729).
  host.__ifc_lite_view_projection__ = () => Array.from(renderer.getCamera().getViewProjMatrix().m);
  host.__ifc_lite_render_visibility__ = (): RenderVisibilitySnapshot => {
    const current = visibility();
    return { hiddenIds: [...current.hiddenIds], isolatedIds: current.isolatedIds ? [...current.isolatedIds] : null };
  };
  host.__ifc_lite_annotation_line_vertices__ = annotationLineVertexCount;
  host.__ifc_lite_grid_line_vertices__ = gridLineVertexCount ?? (() => 0);
  // The adapter's own state for an exact handle taken from the store (#8565).
  host.__ifc_lite_gaussian_handle_state__ = (handle: Parameters<Renderer['gaussianSplats']['getState']>[0]) => renderer.gaussianSplats.getState(handle);
  host.__ifc_lite_visibility_reasons__ = () => activeVisibilityReasons(useViewerStore.getState())
    .map(({ id, resetPolicy }) => ({ id, resetPolicy }));
  host.__ifc_lite_scene_owner__ = (globalId: number): SceneOwnerSnapshot => {
    const scene = renderer.getScene();
    const flat = scene.getMeshDataPieces(globalId), instanced = scene.getInstancedMeshDataPieces(globalId);
    const corners: number[] = [];
    for (const part of flat ?? instanced ?? []) for (let corner = 0; corner < part.indices.length; corner++) {
      for (let axis = 0; axis < 3; axis++) corners.push(part.positions[part.indices[corner] * 3 + axis] + (part.origin?.[axis] ?? 0));
    }
    const box = scene.getEntityBoundingBox(globalId) ?? scene.getInstancedEntityBounds(globalId);
    const rect = renderer.getCanvas().getBoundingClientRect();
    const centre = box && renderer.getCamera().projectToScreen({ x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 }, rect.width, rect.height);
    return { flat: flat?.map(snapshot) ?? null, instance: !!instanced, corners, screen: centre ? { x: rect.left + centre.x, y: rect.top + centre.y } : null };
  };
  host.__ifc_lite_scene_face_hits__ = (globalId: number): SceneFaceHitSnapshot[] => {
    const scene = renderer.getScene(), rect = renderer.getCanvas().getBoundingClientRect();
    const parts = scene.getMeshDataPieces(globalId) ?? scene.getInstancedMeshDataPieces(globalId) ?? [];
    const hits = new Map<number, SceneFaceHitSnapshot>();
    for (const part of parts) for (let triangle = 0; triangle < part.indices.length / 3; triangle++) {
      const sourceTriangleIndex = appearanceSourceTriangle(part, triangle);
      if (sourceTriangleIndex === undefined || hits.has(sourceTriangleIndex)) continue;
      const point = { x: 0, y: 0, z: 0 };
      for (let corner = 0; corner < 3; corner++) {
        const vertex = part.indices[triangle * 3 + corner];
        point.x += (part.positions[vertex * 3] + (part.origin?.[0] ?? 0)) / 3;
        point.y += (part.positions[vertex * 3 + 1] + (part.origin?.[1] ?? 0)) / 3;
        point.z += (part.positions[vertex * 3 + 2] + (part.origin?.[2] ?? 0)) / 3;
      }
      const screen = renderer.getCamera().projectToScreen(point, rect.width, rect.height);
      if (!screen) continue;
      const state = useViewerStore.getState();
      const exact = renderer.raycastScene(screen.x, screen.y, {
        hiddenIds: state.hiddenEntities, isolatedIds: state.isolatedEntities,
      })?.intersection;
      if (exact?.expressId !== globalId || exact.sourceTriangleIndex !== sourceTriangleIndex
        || exact.geometryItemId !== part.geometryItemId) continue;
      hits.set(sourceTriangleIndex, { geometryItemId: part.geometryItemId, sourceTriangleIndex,
        screen: { x: rect.left + screen.x, y: rect.top + screen.y } });
    }
    return [...hits.values()].sort((a, b) => a.sourceTriangleIndex - b.sourceTriangleIndex);
  };
  // Streamed point data is GPU-resident, while the bounded cache retains the
  // same post-Y-up decode points for product features such as scan sections.
  // This read-only diagnostic returns only a small prefix and applies the
  // renderer's live matrix, rather than making E2E recreate alignment, RTC,
  // or manual-placement math outside the production path.
  host.__ifc_lite_rendered_point_cloud__ = (handleId: number): RenderedPointCloudSnapshot | null => {
    const sample = getPointCloudScanSample(handleId);
    if (!sample) return null;
    const matrix = renderer.getPointCloudTransform({ id: handleId });
    const points: Array<[number, number, number]> = [];
    for (let index = 0; index < Math.min(sample.count, RENDERED_POINT_CLOUD_DEBUG_LIMIT); index++) {
      const offset = index * 3;
      const raw = { x: sample.positions[offset]!, y: sample.positions[offset + 1]!, z: sample.positions[offset + 2]! };
      const placed = matrix ? MathUtils.transformPoint({ m: matrix }, raw) : raw;
      points.push([placed.x, placed.y, placed.z]);
    }
    return { pointCount: sample.seen, points };
  };
}

export function clearViewportDebugHooks(): void {
  resetSceneIdentityTap();
  const host = globalThis as Record<string, unknown>;
  setSourceSegmentScreenProbe(null);
  delete host.__ifc_lite_render_frame__;
  delete host.__ifc_lite_prepare_frame_pipelines__;
  delete host.__ifc_lite_compact_stats__;
  delete host.__ifc_lite_scene_settled__;
  delete host.__ifc_lite_render_stats__;
  delete host.__ifc_lite_scene_identity__;
  delete host.__ifc_lite_capture_color_frame__;
  delete host.__ifc_lite_cpu_geometry_held__;
  delete host.__ifc_lite_geometry_backing__;
  delete host.__ifc_lite_pick_parity__;
  delete host.__ifc_lite_capture_color_diagnostic__;
  delete host.__ifc_lite_view_projection__;
  delete host.__ifc_lite_render_visibility__;
  delete host.__ifc_lite_annotation_line_vertices__;
  delete host.__ifc_lite_grid_line_vertices__;
  delete host.__ifc_lite_gaussian_handle_state__;
  delete host.__ifc_lite_visibility_reasons__;
  delete host.__ifc_lite_scene_owner__;
  delete host.__ifc_lite_scene_face_hits__;
  delete host.__ifc_lite_rendered_point_cloud__;
}
