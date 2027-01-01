/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { UnboundedStorageCheckResult } from './opfs-quota-guard.js';
import { RefusalError, type Refusal } from '../refusal.js';
import type { LoadPhase } from '../file-opening-text.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { isStorageLost } from './opfs-storage-error.js';
import { decodeTilePayload } from './tile-codec.js';
import type { UnboundedDataStore } from './unbounded-data-store.js';
import { framedTilesFirst } from './unbounded-framed-tiles.js';
import { RecyclingMesherPool } from './unbounded-mesher-pool.js';
import { bindProductBounds } from './unbounded-product-bounds.js';
import type { attachStreamingProbe } from './unbounded-probe.js';
import type { ScanCompletePayload, ScoutResult } from './unbounded-scan-protocol.js';
import type { TileFrame } from './unbounded-sparse-tile.js';
import { TileDemand } from './unbounded-tile-demand.js';
import { center, completeTile } from './unbounded-tile-mesh.js';
import type { UnshownCounts, UnshownObjects } from './unbounded-unshown-objects.js';

export type Point3 = readonly [number, number, number];
export type Bounds = Pick<ScanCompletePayload, 'boundsMinYup' | 'boundsMaxYup'>;
export type Summary = Pick<ScanCompletePayload, 'totalEntities' | 'totalProducts' | 'oversizedIdCount' | 'truncatedRecordCount' | 'unreadStoreys' | 'unresolvedDuplicates'>;

/** Thrown before `onAdmitted()` when local streaming prerequisites (OPFS/quota/WebGPU) are absent. */
export class UnboundedPreAdmissionError extends RefusalError {
  constructor(refusal: Refusal, readonly storage?: UnboundedStorageCheckResult) {
    super(refusal);
    this.name = 'UnboundedPreAdmissionError';
  }
}

export interface SessionCallbacks {
  /** Only now may the loader replace a displayed model. */
  onAdmitted: () => void;
  onReady: (info: Bounds & Pick<TileFrame, 'rtcZup' | 'needsShift'> & { warmHit: boolean; dataStore: UnboundedDataStore; hasPreview: boolean }) => void;
  onProgress: (phase: LoadPhase, percent: number) => void;
  /** Which objects can't be shown, whenever that changes. Nothing is reported while there are none. */
  onUnshown?: (counts: UnshownCounts) => void;
  onIndexComplete: (info: Summary & Bounds & {
    tileCount: number; scanMs: number; projectIds: number[]; frame: Pick<TileFrame, 'lengthScale' | 'planeAngleToRadians' | 'projectUnits' | 'rtcZup' | 'needsShift'>;
  }) => void;
  /** The scan found no position for any object. This is the box of the first tile that tells where it is. */
  onFirstPlace?: (bounds: Bounds) => void;
  /** Whether parts of the picture stay out because there is no room for them. */
  onPartsMissing?: (missing: boolean) => void;
  onWarning: (error: Error) => void;
  onError: (error: Error) => void;
}

export function buildTileFrame(scout: ScoutResult): TileFrame {
  const { lengthScale, planeAngleToRadians, rtcZup, needsShift, preamble, repMapIds, projectUnits } = scout;
  if (![...rtcZup, ...scout.window0BoundsMin, ...scout.window0BoundsMax].every(Number.isFinite)) {
    throw new RangeError('IFC world coordinates exceed the supported range');
  }
  return { lengthScale, planeAngleToRadians, rtcZup, needsShift, preamble, repMapIds, ...(projectUnits && { projectUnits }) };
}

export async function meshPreviewTile(
  file: File, scout: ScoutResult, frame: TileFrame, signal: AbortSignal, onWarning: (error: Error) => void,
): Promise<{ buffer: ArrayBuffer; complete: boolean } | null> {
  if (!scout.firstProductIds.length) return null;
  const { blocks, voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals, typeKeys, typeVals } = scout;
  const meshers = new RecyclingMesherPool({
    file, blocks, frame, shadowedRecords: scout.shadowedRecords, wasmModule: null,
    scout: { voidKeys, voidVals, styleKeys, styleVals, matKeys, matVals, typeKeys, typeVals },
  });
  try {
    const result = await meshers.mesh({
      tileId: 0, productIds: scout.firstProductIds, originYup: center(scout.window0BoundsMin, scout.window0BoundsMax), discoverOrigin: true,
    }, signal);
    signal.throwIfAborted();
    return { buffer: result.buffer, complete: completeTile(result) };
  } catch (error) {
    signal.throwIfAborted();
    // A partial window can lack forward dependencies. Continue to the full scan.
    onWarning(error instanceof Error ? error : new Error(String(error)));
  } finally {
    meshers.dispose();
  }
  return null;
}

export interface AttachedSession<TCallbacks> {
  store: UnboundedDataStore;
  opfs: OpfsStorageClient;
  callbacks: TCallbacks;
  warm: boolean;
  verified?: () => boolean;
  boundsMinYup: Point3;
  boundsMaxYup: Point3;
  previewBuffer: ArrayBuffer | null;
}

export interface BoundIndexState<TCallbacks> {
  tiles: ScanCompletePayload['tiles'];
  boundsMinYup: Point3;
  boundsMaxYup: Point3;
  callbacks: TCallbacks;
  unshown: UnshownObjects;
}

export interface CameraPoseSnapshot {
  position: { x: number; y: number; z: number };
  target: { x: number; y: number; z: number };
  up?: { x: number; y: number; z: number };
  fov?: number;
  projectionMode?: 'perspective' | 'orthographic';
  orthoSize?: number;
}

/** Snapshot a renderer's camera pose before viewport remount; returns null if unavailable or degenerate. */
export function captureCameraPose(renderer: Renderer): CameraPoseSnapshot | null {
  try {
    const cam = renderer.getCamera?.();
    if (!cam || typeof cam.getPosition !== 'function' || typeof cam.getTarget !== 'function') return null;
    const position = cam.getPosition();
    const target = cam.getTarget();
    if (![position.x, position.y, position.z, target.x, target.y, target.z].every(Number.isFinite)) return null;
    const dx = position.x - target.x, dy = position.y - target.y, dz = position.z - target.z;
    if (dx * dx + dy * dy + dz * dz < 1e-12) return null;
    const up = typeof cam.getUp === 'function' ? cam.getUp() : undefined;
    const projectionMode = typeof cam.getProjectionMode === 'function' ? cam.getProjectionMode() : undefined;
    const fov = typeof cam.getFOV === 'function' ? cam.getFOV() : undefined;
    const orthoSize = typeof cam.getOrthoSize === 'function' ? cam.getOrthoSize() : undefined;
    return { position, target, up, fov, projectionMode, orthoSize };
  } catch {
    // swallow-ok: torn-down or stub renderers may lack camera pose getters; caller falls back to fitToBounds
    return null;
  }
}

/** Restore a captured camera pose onto a replacement renderer, falling back to fitting model bounds. */
export function restoreCameraPose(renderer: Renderer, pose: CameraPoseSnapshot | null, min: Point3, max: Point3): void {
  const cam = renderer.getCamera?.();
  if (!cam) return;
  if (pose && typeof cam.setPosition === 'function' && typeof cam.setTarget === 'function') {
    if (pose.projectionMode && typeof cam.setProjectionMode === 'function') cam.setProjectionMode(pose.projectionMode);
    if (pose.fov !== undefined && Number.isFinite(pose.fov) && typeof cam.setFOV === 'function') cam.setFOV(pose.fov);
    if (pose.up && [pose.up.x, pose.up.y, pose.up.z].every(Number.isFinite) && typeof cam.setUp === 'function') {
      cam.setUp(pose.up.x, pose.up.y, pose.up.z);
    }
    cam.setPosition(pose.position.x, pose.position.y, pose.position.z);
    cam.setTarget(pose.target.x, pose.target.y, pose.target.z);
    if (pose.projectionMode === 'orthographic' && pose.orthoSize !== undefined && Number.isFinite(pose.orthoSize) && typeof cam.setOrthoSize === 'function') {
      cam.setOrthoSize(pose.orthoSize);
    }
    return;
  }
  cam.fitToBounds?.({ x: min[0], y: min[1], z: min[2] }, { x: max[0], y: max[1], z: max[2] });
}

export function decodePreviewTile(buffer: ArrayBuffer) {
  if (buffer.byteLength === 0) return null;
  const payload = decodeTilePayload(buffer);
  return payload?.tileId === 0 && (payload.flatTriangles || payload.instanceCount) ? payload : null;
}

export function uploadPreviewTile(layer: UnboundedTileLayer, buffer: ArrayBuffer): boolean {
  const payload = decodePreviewTile(buffer);
  return payload !== null && layer.uploadTile(payload);
}

/** Attach HLOD boxes, TileDemand, element bounds, probe handle, and camera-frame demand scheduling onto `layer`. */
export function bindTileLayerIndex(args: {
  layer: UnboundedTileLayer;
  renderer: Renderer;
  isActiveLayer: () => boolean;
  store: UnboundedDataStore;
  tiles: ScanCompletePayload['tiles'];
  boundsMinYup: Point3;
  boundsMaxYup: Point3;
  meshers: Pick<RecyclingMesherPool, 'mesh'>;
  opfs: OpfsStorageClient;
  signal: AbortSignal;
  unshown?: UnshownObjects;
  onWarning: (error: Error) => void;
  /** Tiles, or the index behind a lookup, can no longer be read. The session has to end, or parts of the model stay missing without a word. */
  onStorageLost: (error: Error) => void;
  onFirstPlace?: SessionCallbacks['onFirstPlace'];
  onPartsMissing?: SessionCallbacks['onPartsMissing'];
  indexProbe?: ReturnType<typeof attachStreamingProbe>;
}): void {
  const { layer, renderer, isActiveLayer, store, tiles, boundsMinYup, boundsMaxYup, meshers, opfs, signal, onWarning, onStorageLost, onFirstPlace, onPartsMissing, indexProbe } = args;
  const boxes = tiles.filter(tile => !tile.suppressHlod), origin = center(boundsMinYup, boundsMaxYup);
  // Not every tile has a box, and Home shows the whole model. Without any known position its place is not known either.
  const modelBounds = tiles.some(tile => !tile.unplaced) ? { min: boundsMinYup, max: boundsMaxYup } : undefined;
  layer.setHlodBoxes(boxes, origin, modelBounds);
  const redraw = () => { if (isActiveLayer()) renderer.requestRender(); };
  const report = (error: Error) => (isStorageLost(error) ? onStorageLost : onWarning)(error);
  const demand = new TileDemand(tiles, {
    layer, meshers, cache: opfs, signal, unshown: args.unshown, onWarning: report,
    onUpload: redraw, hlod: { boxes, origin, modelBounds, redraw },
    onPartsMissing: missing => { if (isActiveLayer()) onPartsMissing?.(missing); },
    onFirstPlace: ({ boundsMin, boundsMax }) => { if (isActiveLayer()) onFirstPlace?.({ boundsMinYup: [...boundsMin], boundsMaxYup: [...boundsMax] }); },
  });
  bindProductBounds(store, demand, origin, signal, onStorageLost, framedTilesFirst(demand, tiles, opfs, signal, report));
  indexProbe?.(tiles, demand);
  layer.setOnCameraFrame((eye, _fov, height) => {
    if (!isActiveLayer()) return;
    const camera = renderer.getCamera();
    const p = camera.getPosition(), t = camera.getTarget();
    const up = camera.getUp(), shift = camera.getActiveLensShift();
    // The lens describes a picture around the view direction. A shifted one is not, so only the direction counts there.
    demand.update(eye, height, performance.now(), [t.x - p.x, t.y - p.y, t.z - p.z], shift.x || shift.y ? undefined : {
      up: [up.x, up.y, up.z], fovY: camera.getFOV(), aspect: camera.getAspect(),
      orthoHalfHeight: camera.getProjectionMode() === 'orthographic' ? camera.getOrthoSize() : undefined,
    });
  });
  renderer.requestRender();
}
