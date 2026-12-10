/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pluggable external tile renderer interface for unbounded streaming IFC models.
 *
 * Keeps the default `Renderer` / `Scene` / `Picker` paths untouched (and zero
 * unbounded shader/pipeline bytes in `@ifc-lite/renderer/core`) while allowing
 * an O(1)-VRAM streaming tile & HLOD layer (`@ifc-lite/renderer/unbounded`) to
 * share the main canvas, MSAA + reverse-Z depth buffer, RTE camera frame,
 * section planes / clip box, visibility filtering, picking, and GPU byte accounting.
 */

import type { Camera } from './camera.js';
import type { ClipBox, ExtraClipPlane } from './clip-types.js';
import type { RenderPipeline } from './pipeline.js';
import {
  capturePointRteSnapshot,
  isPointRteFrameAvailable,
  isPointRteSnapshotCurrent,
  pointRteInvalidationEpoch,
} from './pick-rte-snapshot.js';
import type { RelativeToEyeFrame, RelativeToEyeSnapshot } from './relative-to-eye.js';
import type { PickClipState, PickOptions, PickResult, RenderOptions } from './types.js';

/** Active section planes, exclusions, and axis-aligned clip box forwarded to both color and pick passes. */
export interface ExternalTileClipState {
  sectionPlane: { normal: readonly [number, number, number]; distance: number; flipped: boolean } | null;
  extraPlanes: readonly ExtraClipPlane[] | null;
  clipBox: ClipBox | null;
  /** Express IDs exempt from primary and extra section planes; clip boxes still apply. */
  sectionExcludedIds?: ReadonlySet<number> | null;
}

export interface ExternalTileEncodeInput {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  colorView: GPUTextureView;
  resolveTarget?: GPUTextureView;
  depthView: GPUTextureView;
  colorFormat: GPUTextureFormat;
  depthFormat: GPUTextureFormat;
  sampleCount: number;
  width: number;
  height: number;
  frame: RelativeToEyeFrame;
  fovYRadians: number;
  ortho: boolean;
  orthoHalfHeight: number;
  selectedExpressId: number | null;
  selectedIds?: ReadonlySet<number> | null;
  hiddenIds?: ReadonlySet<number> | null;
  isolatedIds?: ReadonlySet<number> | null;
  clip?: ExternalTileClipState;
}

export interface ExternalTilePickInput {
  device: GPUDevice;
  x: number;
  y: number;
  width: number;
  height: number;
  snapshot: RelativeToEyeSnapshot;
  clip?: ExternalTileClipState;
  hiddenIds?: ReadonlySet<number> | null;
  isolatedIds?: ReadonlySet<number> | null;
}

export interface ExternalTilePickRectInput {
  device: GPUDevice;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
  snapshot: RelativeToEyeSnapshot;
  clip?: ExternalTileClipState;
  hiddenIds?: ReadonlySet<number> | null;
  isolatedIds?: ReadonlySet<number> | null;
}

export interface ExternalTileLayer {
  encode(input: ExternalTileEncodeInput): { drawCalls: number; triangles: number; resolved?: boolean };
  pick(input: ExternalTilePickInput): Promise<PickResult | null>;
  /**
   * Optional rectangle marquee pick returning globally unique federated IDs
   * (`localId + idOffset`), matching `Renderer.pickRect` / `PickingManager.pickRect`.
   */
  pickRect?(input: ExternalTilePickRectInput): Promise<Set<number>>;
  getResidentGpuBytes(): number;
  getTriangleCount(): number;
  /** World-space Y-up AABB of loaded tiles / HLOD boxes for percentage section-plane resolution. */
  getBounds?(): { min: [number, number, number]; max: [number, number, number] } | null;
  destroy(): void;
}

function toClipState(clip?: PickClipState): ExternalTileClipState | undefined {
  if (!clip) return undefined;
  return {
    sectionPlane: clip.sectionPlane ?? null,
    extraPlanes: clip.extraPlanes ?? null,
    clipBox: clip.clipBox ?? null,
    sectionExcludedIds: clip.sectionExcludedIds ?? null,
  };
}

/** Shared `Renderer.render()` bridge keeping `renderer.ts` under its module-size budget. */
export function encodeExternalTileLayer(
  layer: ExternalTileLayer,
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  colorView: GPUTextureView,
  resolveTarget: GPUTextureView | undefined,
  pipeline: RenderPipeline,
  colorFormat: GPUTextureFormat,
  canvas: HTMLCanvasElement,
  camera: Camera,
  frame: RelativeToEyeFrame,
  clip: PickClipState,
  options: RenderOptions,
): { drawCalls: number; triangles: number; resolved?: boolean } {
  const res = layer.encode({
    device,
    encoder,
    colorView,
    resolveTarget,
    depthView: pipeline.getDepthTextureView(),
    colorFormat,
    depthFormat: pipeline.getDepthFormat(),
    sampleCount: pipeline.getSampleCount(),
    width: canvas.width,
    height: canvas.height,
    frame,
    fovYRadians: camera.getFOV(),
    ortho: camera.getProjectionMode() === 'orthographic',
    orthoHalfHeight: camera.getOrthoSize(),
    selectedExpressId: options.selectedId ?? null,
    // Mirror the native pass: omitted RenderOptions sets mean cleared (null), not retained.
    selectedIds: options.selectedIds ?? null,
    hiddenIds: options.hiddenIds ?? null,
    isolatedIds: options.isolatedIds ?? null,
    clip: toClipState(clip),
  });
  // Guarantee MSAA scene resolve even when an installed ExternalTileLayer draws nothing and opens no pass.
  if (resolveTarget && res.resolved !== true) {
    encoder.beginRenderPass({
      colorAttachments: [{ view: colorView, resolveTarget, loadOp: 'load', storeOp: 'discard' }],
    }).end();
  }
  return res;
}

function finiteDistanceSq(
  point: { x: number; y: number; z: number } | undefined,
  eye: { x: number; y: number; z: number },
): number | null {
  if (!point) return null;
  const dx = point.x - eye.x, dy = point.y - eye.y, dz = point.z - eye.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  return Number.isFinite(d2) ? d2 : null;
}

/** Return whichever pick hit lies nearer to the camera eye position. */
export function chooseCloserPick(
  extHit: PickResult | null,
  nativeHit: PickResult | null,
  cameraPos: { x: number; y: number; z: number },
): PickResult | null {
  if (!extHit) return nativeHit;
  if (!nativeHit) return extHit;
  const dExt = finiteDistanceSq(extHit.worldXYZ, cameraPos);
  const dNat = finiteDistanceSq(nativeHit.worldXYZ, cameraPos);
  if (dExt !== null && dNat !== null) return dNat < dExt ? nativeHit : extHit;
  if (dNat !== null) return nativeHit;
  return extHit;
}

/** Shared `Renderer.pick()` bridge capturing the RTE camera snapshot, active clip state, and pick visibility options. */
export async function pickExternalTileLayer(
  layer: ExternalTileLayer,
  device: GPUDevice,
  canvas: HTMLCanvasElement,
  camera: Camera,
  x: number,
  y: number,
  clip?: PickClipState,
  options?: PickOptions,
): Promise<PickResult | null> {
  if (options?.isStreaming || !isPointRteFrameAvailable(camera)) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const invalidationEpoch = pointRteInvalidationEpoch(camera);
  const snapshot = capturePointRteSnapshot(camera);
  if (!snapshot) return null;
  const hit = await layer.pick({
    device,
    x,
    y,
    width: rect.width,
    height: rect.height,
    snapshot,
    clip: toClipState(clip),
    hiddenIds: options?.hiddenIds ?? null,
    isolatedIds: options?.isolatedIds ?? null,
  });
  if (!hit) return null;
  if (pointRteInvalidationEpoch(camera) !== invalidationEpoch || !isPointRteSnapshotCurrent(camera, snapshot)) {
    return null;
  }
  return hit;
}

/** Run external tile pick and native pick against the same camera frame and return whichever hit is nearer. */
export async function pickWithExternalTileLayer(
  layer: ExternalTileLayer,
  device: GPUDevice,
  canvas: HTMLCanvasElement,
  camera: Camera,
  x: number,
  y: number,
  clip: PickClipState,
  options: PickOptions | undefined,
  pickNative: () => Promise<PickResult | null>,
): Promise<PickResult | null> {
  if (options?.isStreaming) return null;
  const pos = camera.getPosition();
  const eye = { x: pos.x, y: pos.y, z: pos.z };
  const [extHit, nativeHit] = await Promise.all([
    pickExternalTileLayer(layer, device, canvas, camera, x, y, clip, options),
    pickNative(),
  ]);
  return chooseCloserPick(extHit, nativeHit, eye);
}

/**
 * Run external tile rectangle pick and native rectangle pick against the same camera frame
 * and union their disjoint federated global-ID sets (matching `Renderer.pickRect`'s global-ID
 * contract where each loaded model owns a non-overlapping `idOffset` range).
 */
export async function pickRectWithExternalTileLayer(
  layer: ExternalTileLayer,
  device: GPUDevice,
  canvas: HTMLCanvasElement,
  camera: Camera,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  clip: PickClipState,
  options: PickOptions | undefined,
  pickNativeRect: () => Promise<Set<number>>,
): Promise<Set<number>> {
  if (options?.isStreaming) return new Set();
  const runExtRect = async (): Promise<Set<number>> => {
    if (!layer.pickRect || !isPointRteFrameAvailable(camera)) return new Set();
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return new Set();
    const invalidationEpoch = pointRteInvalidationEpoch(camera);
    const snapshot = capturePointRteSnapshot(camera);
    if (!snapshot) return new Set();
    const ids = await layer.pickRect({
      device,
      x0,
      y0,
      x1,
      y1,
      width: rect.width,
      height: rect.height,
      snapshot,
      clip: toClipState(clip),
      hiddenIds: options?.hiddenIds ?? null,
      isolatedIds: options?.isolatedIds ?? null,
    });
    if (pointRteInvalidationEpoch(camera) !== invalidationEpoch || !isPointRteSnapshotCurrent(camera, snapshot)) {
      return new Set();
    }
    return ids;
  };
  const [extIds, nativeIds] = await Promise.all([runExtRect(), pickNativeRect()]);
  if (extIds.size === 0) return nativeIds;
  const merged = new Set(nativeIds);
  for (const id of extIds) merged.add(id);
  return merged;
}
