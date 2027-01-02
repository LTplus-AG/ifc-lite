/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Independent strict corner picking behind `Renderer.pickCorner(x, y)` (#16138).
 *
 * Kept strictly out of exported `RaycastEngine` and never shared with magnetic
 * snapping: each `Renderer` gets its own `StrictCornerPicker` lazily in a
 * module-private `WeakMap` on the first `pickCorner` call. Zero work runs
 * before that call.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { BVH } from './bvh.js';
import type { Camera } from './camera.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import { isEntityVisible } from './entity-visibility.js';
import type { PickClipState } from './pick-types.js';
import { RaycastFlatIndex } from './raycast-flat-index.js';
import { RaycastInstancedIndex } from './raycast-instanced-pieces.js';
import { Raycaster, type Ray, type Vec3 } from './raycaster.js';
import type { Scene } from './scene.js';
import { pointClipped } from './scene-raycaster.js';
import { entityClip } from './section-exclusions.js';
import { gridKey, idsOf } from './snap-corner-key.js';
import { CornerBuildPipeline, DEFAULT_MAX_SLICE_MS } from './snap-corner-pipeline.js';
import { SnapDetector } from './snap-detector.js';
import type { ScreenCornerCandidate } from './snap-screen-corners.js';
import { createPickCornerAbortError, SharpCornerCache } from './snap-sharp-corners.js';
import { assertCompleteCpuCoverage, exactRayToPoint } from './strict-corner-coverage.js';
import type { LastingVisibility } from './visibility-epoch.js';

const CORNER_RADIUS_PX = 10;
const BVH_THRESHOLD = 100;

export interface StrictCornerPickHost {
  readonly camera: Camera;
  readonly scene: Scene;
  readonly canvas: HTMLCanvasElement;
  readonly readbackViewKey: () => string;
  readonly activePickClip: () => PickClipState | null;
  readonly markerVisibility: LastingVisibility;
  readonly visibilityVersion: () => number;
}

interface ReadbackState {
  meshes: readonly MeshData[];
  pointScoped: boolean;
  version: number;
}

interface PickSnapshot {
  viewKey: string;
  pickGeometryRevision: number;
  instancedEntityRevision: number;
  clearEpoch: number;
  visibilityKey: string;
  visibilityVersion: number;
  readbackVersion: number;
}

class StrictCornerPicker {
  readonly pipeline = new CornerBuildPipeline();
  readonly flatIndex: RaycastFlatIndex;
  readonly instancedIndex: RaycastInstancedIndex;
  readonly raycaster = new Raycaster();
  readonly snapDetector = new SnapDetector();
  private readonly readbackBvh = new BVH();
  private readbackBvhPieces: readonly MeshData[] | null = null;
  sharpCache = new SharpCornerCache();
  clearEpoch: number;
  private cornerInventory: { resident: readonly MeshData[]; readback: readonly MeshData[]; pieces: readonly MeshData[] } | null = null;
  private readonly unsubscribeEviction: (() => void) | void;

  constructor(private readonly scene: Scene) {
    this.clearEpoch = scene.clearEpoch;
    this.flatIndex = new RaycastFlatIndex(scene, BVH_THRESHOLD);
    this.instancedIndex = new RaycastInstancedIndex(scene, BVH_THRESHOLD);
    this.unsubscribeEviction = scene.onHostEviction?.(() => this.clear());
  }

  syncClearEpoch(): void {
    if (this.scene.clearEpoch !== this.clearEpoch) {
      this.clearEpoch = this.scene.clearEpoch;
      this.clear();
    }
  }

  clear(): void {
    this.pipeline.clear();
    this.flatIndex.invalidate();
    this.instancedIndex.invalidate();
    this.snapDetector.clearCache();
    this.readbackBvh.clear();
    this.readbackBvhPieces = null;
    this.cornerInventory = null;
    this.sharpCache = new SharpCornerCache();
  }

  modelMoved(modelIndex: number): void {
    this.flatIndex.invalidate();
    this.instancedIndex.invalidate();
    this.snapDetector.clearCache();
    this.cornerInventory = null;
    this.pipeline.modelMoved(modelIndex);
    this.sharpCache = new SharpCornerCache();
  }

  dispose(): void {
    this.unsubscribeEviction?.();
    this.clear();
  }

  allFlatPieces(fullReadback: readonly MeshData[]): readonly MeshData[] {
    const resident = this.flatIndex.allPieces();
    if (fullReadback.length === 0) return resident;
    if (this.cornerInventory?.resident === resident && this.cornerInventory.readback === fullReadback) {
      return this.cornerInventory.pieces;
    }
    const pieces = resident.length ? Array.from(new Set([...resident, ...fullReadback])) : fullReadback;
    this.cornerInventory = { resident, readback: fullReadback, pieces };
    return pieces;
  }

  meshesOnRay(
    ray: Ray,
    hiddenIds: ReadonlySet<number> | undefined,
    isolatedIds: ReadonlySet<number> | null,
    fullReadback: readonly MeshData[],
  ): MeshData[] {
    const visible = (hiddenIds && hiddenIds.size > 0) || isolatedIds !== null
      ? (piece: MeshData) => isEntityVisible(piece.expressId, hiddenIds, isolatedIds)
      : undefined;
    const out = this.flatIndex.query(ray, visible);
    if (fullReadback.length > BVH_THRESHOLD) {
      if (this.readbackBvhPieces !== fullReadback) {
        this.readbackBvh.build(fullReadback);
        this.readbackBvhPieces = fullReadback;
      }
      for (const i of this.readbackBvh.getMeshesForRay(ray, fullReadback)) {
        const piece = fullReadback[i];
        if (!visible || visible(piece)) out.push(piece);
      }
    } else {
      for (const piece of fullReadback) {
        if (!visible || visible(piece)) out.push(piece);
      }
    }
    this.instancedIndex.pushOnRay(ray, { hiddenIds, isolatedIds }, out);
    return out;
  }

  visitCpuGeometry(visit: CpuGeometryVisitor): void {
    this.flatIndex.visitCpuGeometry(visit);
    this.instancedIndex.visitCpuGeometry(visit);
  }
}

const pickers = new WeakMap<object, StrictCornerPicker>();
const readbacks = new WeakMap<object, ReadbackState>();

function getOrCreatePicker(owner: object, scene: Scene): StrictCornerPicker {
  let picker = pickers.get(owner);
  if (!picker) {
    picker = new StrictCornerPicker(scene);
    pickers.set(owner, picker);
  }
  return picker;
}

/** Track readback meshes without allocating a picker until `pickCorner` is actually called. */
export function notifyStrictCornerReadback(
  owner: object,
  meshes: readonly MeshData[] | null,
  at?: { x: number; y: number },
): void {
  const existing = readbacks.get(owner);
  if (!meshes && !existing) return;
  const nextVersion = (existing?.version ?? 0) + 1;
  if (!meshes) {
    readbacks.set(owner, { meshes: [], pointScoped: false, version: nextVersion });
  } else {
    readbacks.set(owner, { meshes, pointScoped: at !== undefined, version: nextVersion });
  }
  pickers.get(owner)?.clear();
}

export function clearStrictCornerPicker(owner: object): void { pickers.get(owner)?.clear(); }
export function notifyStrictCornerModelMoved(owner: object, modelIndex: number): void { pickers.get(owner)?.modelMoved(modelIndex); }
export function disposeStrictCornerPicker(owner: object): void {
  const picker = pickers.get(owner);
  if (picker) { picker.dispose(); pickers.delete(owner); }
  readbacks.delete(owner);
}
export function visitStrictCornerCpuGeometry(owner: object, visit: CpuGeometryVisitor): void {
  pickers.get(owner)?.visitCpuGeometry(visit);
}

function cssViewport(canvas: HTMLCanvasElement): { width: number; height: number } | null {
  const rect = canvas.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? { width: rect.width, height: rect.height } : null;
}

function snapshotOf(owner: object, host: StrictCornerPickHost): PickSnapshot {
  const vis = host.markerVisibility.current();
  return {
    viewKey: host.readbackViewKey(),
    pickGeometryRevision: host.scene.getPickGeometryRevision(),
    instancedEntityRevision: host.scene.getInstancedEntityRevision(),
    clearEpoch: host.scene.clearEpoch,
    visibilityKey: `${idsOf(vis.hiddenIds)}|${idsOf(vis.isolatedIds)}`,
    visibilityVersion: host.visibilityVersion(),
    readbackVersion: readbacks.get(owner)?.version ?? 0,
  };
}

function sameSnapshot(a: PickSnapshot, b: PickSnapshot): boolean {
  return a.viewKey === b.viewKey
    && a.pickGeometryRevision === b.pickGeometryRevision
    && a.instancedEntityRevision === b.instancedEntityRevision
    && a.clearEpoch === b.clearEpoch
    && a.visibilityKey === b.visibilityKey
    && a.visibilityVersion === b.visibilityVersion
    && a.readbackVersion === b.readbackVersion;
}

/** Execute `Renderer.pickCorner(x, y)` on the renderer's own lazy strict corner picker. */
export async function pickStrictCorner(
  owner: object,
  host: StrictCornerPickHost,
  x: number,
  y: number,
): Promise<ScreenCornerCandidate | null> {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const viewport = cssViewport(host.canvas);
  if (!viewport) return null;
  if (x < 0 || x > viewport.width || y < 0 || y > viewport.height) return null;

  const picker = getOrCreatePicker(owner, host.scene);
  picker.syncClearEpoch();

  const before = snapshotOf(owner, host);
  const vis = host.markerVisibility.current();
  const clip = host.activePickClip();
  const rb = readbacks.get(owner);
  const fullReadback = rb && !rb.pointScoped ? rb.meshes : [];

  assertCompleteCpuCoverage(host.scene, host.camera, viewport, x, y, CORNER_RADIUS_PX, vis.hiddenIds, vis.isolatedIds, fullReadback);

  const cell = Math.max(CORNER_RADIUS_PX, Math.max(viewport.width, viewport.height) / 1024);
  const liveViewKey = () => [host.readbackViewKey(), host.scene.getPickGeometryRevision(), host.scene.getInstancedEntityRevision()].join('|');
  const viewKey = liveViewKey();
  const key = gridKey(viewKey, clip, viewport.width, viewport.height, vis.hiddenIds, vis.isolatedIds, cell, undefined);
  const snapOccurrences = host.scene.snapOccurrences.bind(host.scene);

  const grid = await picker.pipeline.completeFor({
    snapOccurrences,
    pieces: picker.allFlatPieces(fullReadback),
    refreshPieces: () => picker.allFlatPieces(fullReadback),
    geometryFor: (mesh) => picker.snapDetector.getGeometryCache(mesh),
    startGeometry: (mesh) => picker.snapDetector.startGeometryCache(mesh),
    camera: host.camera,
    viewport,
    liveViewKey,
    hiddenIds: vis.hiddenIds,
    isolatedIds: vis.isolatedIds,
    clip,
    cell,
    settleMs: 0,
    maxSliceMs: DEFAULT_MAX_SLICE_MS,
    now: () => performance.now(),
  }, key);

  const after = snapshotOf(owner, host);
  if (!grid || !sameSnapshot(before, after)) {
    throw createPickCornerAbortError();
  }
  const viewportAfter = cssViewport(host.canvas);
  if (!viewportAfter || viewportAfter.width !== viewport.width || viewportAfter.height !== viewport.height) {
    throw createPickCornerAbortError();
  }

  assertCompleteCpuCoverage(host.scene, host.camera, viewport, x, y, CORNER_RADIUS_PX, vis.hiddenIds, vis.isolatedIds, fullReadback);

  const flatCandidates = picker.pipeline.getFlatCandidates();
  const templateCandidates = picker.pipeline.getTemplateCandidates();
  const cursorRay = host.camera.unprojectToRay(x, y, viewport.width, viewport.height);
  const unclipped = (hit: { expressId: number; point: Vec3 }) =>
    !pointClipped(entityClip(clip, hit.expressId), hit.point.x, hit.point.y, hit.point.z);

  const [best] = grid.candidatesNear(x, y, CORNER_RADIUS_PX, 1, cursorRay, null, (piece, position, screen, cornerOrd) => {
    if (screen.x < 0 || screen.x > viewport.width || screen.y < 0 || screen.y > viewport.height) return false;
    const verdict = picker.sharpCache.check(piece, position, cornerOrd, flatCandidates, templateCandidates, snapOccurrences);
    if (!verdict || !verdict.sharp) return false;

    const cast = exactRayToPoint(host.camera, position);
    if (!cast) return false;
    const localScale = Math.max(Math.abs(verdict.localPos.x), Math.abs(verdict.localPos.y), Math.abs(verdict.localPos.z));
    // Rounding-error tolerance: float64 ray/MT error plus float32 vertex precision, independent of camera distance.
    const tol = 1e-6 + 1e-12 * cast.depth + 1e-6 * localScale;
    const meshes = picker.meshesOnRay(cast.ray, vis.hiddenIds, vis.isolatedIds, fullReadback);
    const hit = picker.raycaster.raycast(cast.ray, meshes, unclipped);
    return hit === null || hit.distance >= cast.depth - tol;
  });

  return best ?? null;
}
