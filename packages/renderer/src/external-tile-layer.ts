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
import { bindSectionExclusions } from './section-exclusions.js';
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
  /** Optional stage split when native transparent geometry requires external opaques beforehand. */
  stage?: 'all' | 'opaque' | 'transparent';
  /** Optional reverse-Z NDC depth window `[minNdcZ, maxNdcZ)` for interleaving transparent tiles before/after native glass. */
  transparentDepthRange?: { minNdcZ?: number; maxNdcZ?: number };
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

export interface ExternalPickRectReadback {
  readonly rowStride: number;
  mapIds(): Promise<Uint32Array | null>;
  cleanup(): void;
}

export interface ExternalPickRectPrePass {
  readonly consumed: boolean;
  /** True only when `encode()` actually rasterized external depth into the shared target. */
  readonly wroteDepth?: boolean;
  /** Set when external tile state changed or was destroyed mid-readback so callers retry instead of merging a half-occluded frame. */
  readonly stale?: boolean;
  /** Optional CPU occlusion filter used by the `!plan` bounding-box pick route when native depth was not rasterized. */
  setOccluder?(fn: ((px: number, py: number, width: number, height: number, worldXYZ: { x: number; y: number; z: number }) => boolean) | null): void;
  encode(
    encoder: GPUCommandEncoder,
    depthView: GPUTextureView,
    width: number,
    height: number,
    rect: { x: number; y: number; width: number; height: number },
  ): ExternalPickRectReadback | null;
  cleanup(): void;
}

export interface ExternalTileLayer {
  /** Set to `true` when `encode()` honors `input.stage` (`'opaque'` vs `'transparent'`). */
  readonly supportsStageSplit?: boolean;
  /** Set to `true` when `encode()` honors `input.transparentDepthRange` (`[minNdcZ, maxNdcZ)`) on `'transparent'` stages. */
  readonly supportsTransparentDepthSplit?: boolean;
  encode(input: ExternalTileEncodeInput): { drawCalls: number; triangles: number; resolved?: boolean };
  pick(input: ExternalTilePickInput): Promise<PickResult | null>;
  /** Optional rectangle marquee pick returning globally unique federated IDs (`localId + idOffset`). */
  pickRect?(input: ExternalTilePickRectInput): Promise<Set<number>>;
  /** Optional shared-depth rectangle pick hook drawing external tiles into `Picker`'s depth target. */
  preparePickRectPass?(
    input: Omit<ExternalTilePickRectInput, 'x0' | 'y0' | 'x1' | 'y1' | 'width' | 'height'>,
  ): Promise<ExternalPickRectPrePass | null>;
  getResidentGpuBytes(): number;
  getTriangleCount(): number;
  /** World-space Y-up AABB of loaded tiles / HLOD boxes for percentage section-plane resolution. */
  getBounds?(): { min: [number, number, number]; max: [number, number, number] } | null;
  destroy(): void;
}

function toClipState(clip?: PickClipState, clearOmittedExclusions = false): ExternalTileClipState | undefined {
  if (!clip) return undefined;
  return {
    sectionPlane: clip.sectionPlane ?? null, extraPlanes: clip.extraPlanes ?? null, clipBox: clip.clipBox ?? null,
    sectionExcludedIds: clearOmittedExclusions ? (clip.sectionExcludedIds ?? null) : clip.sectionExcludedIds,
  };
}

export interface NativeTransparentDepthSource {
  bounds?: { min: readonly [number, number, number]; max: readonly [number, number, number] } | null;
  rteOrigin?: readonly [number, number, number];
  transform?: { m: Float32Array };
}

/** Reverse-Z NDC midpoint of native transparent drawables so rear external transparent tiles draw before native glass. */
export function computeNativeTransparentSplitDepth(
  frame: RelativeToEyeFrame,
  ...groups: ReadonlyArray<readonly NativeTransparentDepthSource[]>
): number | undefined {
  const eye = frame.getCameraWorld(), vp = frame.getViewProjection().m;
  let minZ = Infinity, maxZ = -Infinity, count = 0;
  for (const list of groups) {
    for (const item of list) {
      let wx: number, wy: number, wz: number;
      if (item.bounds) {
        wx = (item.bounds.min[0] + item.bounds.max[0]) * 0.5;
        wy = (item.bounds.min[1] + item.bounds.max[1]) * 0.5;
        wz = (item.bounds.min[2] + item.bounds.max[2]) * 0.5;
      } else if (item.rteOrigin) { [wx, wy, wz] = item.rteOrigin; }
      else if (item.transform) { wx = item.transform.m[12]!; wy = item.transform.m[13]!; wz = item.transform.m[14]!; }
      else continue;
      const cx = wx - eye[0], cy = wy - eye[1], cz = wz - eye[2];
      const wClip = vp[3]! * cx + vp[7]! * cy + vp[11]! * cz + vp[15]!;
      if (wClip <= 1e-6) continue;
      const ndcZ = (vp[2]! * cx + vp[6]! * cy + vp[10]! * cz + vp[14]!) / wClip;
      if (!Number.isFinite(ndcZ)) continue;
      if (ndcZ < minZ) minZ = ndcZ;
      if (ndcZ > maxZ) maxZ = ndcZ;
      count++;
    }
  }
  return count > 0 ? (minZ + maxZ) * 0.5 : undefined;
}

/** Shared `Renderer.render()` bridge keeping `renderer.ts` under its module-size budget. */
export function encodeExternalTileLayer(
  layer: ExternalTileLayer, device: GPUDevice, encoder: GPUCommandEncoder,
  colorView: GPUTextureView, resolveTarget: GPUTextureView | undefined,
  pipeline: RenderPipeline, colorFormat: GPUTextureFormat, canvas: HTMLCanvasElement,
  camera: Camera, frame: RelativeToEyeFrame, clip: PickClipState, options: RenderOptions,
  stage: 'all' | 'opaque' | 'transparent' = 'all',
  transparentDepthRange?: { minNdcZ?: number; maxNdcZ?: number },
): { drawCalls: number; triangles: number; resolved?: boolean } {
  const res = layer.encode({
    device, encoder, colorView, resolveTarget,
    depthView: pipeline.getDepthTextureView(), colorFormat, depthFormat: pipeline.getDepthFormat(),
    sampleCount: pipeline.getSampleCount(), width: canvas.width, height: canvas.height, frame,
    fovYRadians: camera.getFOV(), ortho: camera.getProjectionMode() === 'orthographic', orthoHalfHeight: camera.getOrthoSize(),
    selectedExpressId: options.selectedId ?? null,
    // Mirror the native pass: omitted RenderOptions sets mean cleared (null), not retained.
    selectedIds: options.selectedIds ?? null, hiddenIds: options.hiddenIds ?? null, isolatedIds: options.isolatedIds ?? null,
    clip: toClipState(clip, true), stage, ...(transparentDepthRange ? { transparentDepthRange } : {}),
  });
  // Guarantee MSAA scene resolve even when an installed ExternalTileLayer draws nothing and opens no pass.
  if (resolveTarget && res.resolved !== true) {
    encoder.beginRenderPass({ colorAttachments: [{ view: colorView, resolveTarget, loadOp: 'load', storeOp: 'discard' }] }).end();
  }
  return res;
}

/**
 * Splice external opaque tiles (and any external transparent tiles farther than
 * native transparent geometry) between native opaque and native transparent draws.
 */
export function spliceExternalOpaqueBeforeTransparent(
  pass: GPURenderPassEncoder, layer: ExternalTileLayer, device: GPUDevice, encoder: GPUCommandEncoder,
  colorView: GPUTextureView, colorAttachments: readonly GPURenderPassColorAttachment[], boundPipeline: GPURenderPipeline,
  pipeline: RenderPipeline, colorFormat: GPUTextureFormat, canvas: HTMLCanvasElement,
  camera: Camera, frame: RelativeToEyeFrame, clip: PickClipState, options: RenderOptions,
  nativeTransparentSplitNdcZ?: number,
): { pass: GPURenderPassEncoder; drawCalls: number; spliced: boolean } {
  if (!layer.supportsStageSplit) return { pass, drawCalls: 0, spliced: false };
  pass.end();
  let drawCalls = encodeExternalTileLayer(
    layer, device, encoder, colorView, undefined, pipeline,
    colorFormat, canvas, camera, frame, clip, options, 'opaque',
  ).drawCalls;
  if (layer.supportsTransparentDepthSplit && nativeTransparentSplitNdcZ !== undefined) {
    drawCalls += encodeExternalTileLayer(
      layer, device, encoder, colorView, undefined, pipeline,
      colorFormat, canvas, camera, frame, clip, options, 'transparent', { maxNdcZ: nativeTransparentSplitNdcZ },
    ).drawCalls;
  }
  const hasStencil = pipeline.getDepthFormat().includes('stencil');
  const resumed = pipeline.visibility.resume(encoder, {
    colorAttachments: colorAttachments.map((att) => ({ ...att, loadOp: 'load' as const })),
    depthStencilAttachment: {
      view: pipeline.getDepthTextureView(), depthLoadOp: 'load', depthStoreOp: 'store',
      ...(hasStencil ? { stencilLoadOp: 'load' as const, stencilStoreOp: 'discard' as const } : {}),
    },
  });
  resumed.setPipeline(boundPipeline);
  resumed.setBindGroup(1, pipeline.getEnvironmentBindGroup());
  bindSectionExclusions(resumed, device, 2);
  return { pass: resumed, drawCalls, spliced: true };
}

/** Merge native and external rectangle pick buffers rendered against a shared reverse-Z depth target. */
export function mergePickRectSamples(
  nativeView: Uint32Array, nativeStridePx: number, extView: Uint32Array | null, extStridePx: number,
  rectW: number, rectH: number, resolveNative: (sample: number) => number | null,
): Set<number> {
  const ids = new Set<number>();
  for (let y = 0; y < rectH; y++) {
    const nRow = y * nativeStridePx;
    const eRow = y * extStridePx;
    for (let x = 0; x < rectW; x++) {
      const nSample = nativeView[nRow + x]! >>> 0;
      if (nSample !== 0) {
        const expressId = resolveNative(nSample);
        if (expressId !== null) ids.add(expressId);
      } else if (extView) {
        const eSample = extView[eRow + x]! >>> 0;
        if (eSample !== 0) ids.add(eSample);
      }
    }
  }
  return ids;
}

function finiteDepthMetric(
  point: { x: number; y: number; z: number } | undefined, eye: { x: number; y: number; z: number },
  viewDir?: { x: number; y: number; z: number } | null,
): number | null {
  if (!point) return null;
  const dx = point.x - eye.x, dy = point.y - eye.y, dz = point.z - eye.z;
  const d = viewDir ? dx * viewDir.x + dy * viewDir.y + dz * viewDir.z : dx * dx + dy * dy + dz * dz;
  return Number.isFinite(d) ? d : null;
}

/** Return whichever pick hit lies nearer along the camera view direction (or radially if no direction is supplied). */
export function chooseCloserPick(
  extHit: PickResult | null, nativeHit: PickResult | null,
  cameraPos: { x: number; y: number; z: number }, viewDir?: { x: number; y: number; z: number } | null,
): PickResult | null {
  if (!extHit) return nativeHit;
  if (!nativeHit) return extHit;
  const dExt = finiteDepthMetric(extHit.worldXYZ, cameraPos, viewDir);
  const dNat = finiteDepthMetric(nativeHit.worldXYZ, cameraPos, viewDir);
  if (dExt !== null && dNat !== null) return dNat < dExt ? nativeHit : extHit;
  // External hits only override a native hit when both carry comparable finite depths (#13178).
  return nativeHit;
}

/** Shared `Renderer.pick()` bridge capturing the RTE camera snapshot, active clip state, and pick visibility options. */
export async function pickExternalTileLayer(
  layer: ExternalTileLayer, device: GPUDevice, canvas: HTMLCanvasElement, camera: Camera,
  x: number, y: number, clip?: PickClipState, options?: PickOptions, isLayerActive?: () => boolean,
): Promise<PickResult | null> {
  if (options?.isStreaming || (isLayerActive && !isLayerActive()) || !isPointRteFrameAvailable(camera)) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const invalidationEpoch = pointRteInvalidationEpoch(camera);
  const snapshot = capturePointRteSnapshot(camera);
  if (!snapshot) return null;
  const hit = await layer.pick({
    device, x, y, width: rect.width, height: rect.height, snapshot, clip: toClipState(clip),
    // Leave omitted pick overrides `undefined` so the layer retains its persistent visibility state (#13178).
    hiddenIds: options?.hiddenIds, isolatedIds: options?.isolatedIds,
  });
  if (!hit || (isLayerActive && !isLayerActive())) return null;
  if (pointRteInvalidationEpoch(camera) !== invalidationEpoch || !isPointRteSnapshotCurrent(camera, snapshot)) {
    return null;
  }
  return hit;
}

/** Run external tile pick and native pick against the same camera frame and return whichever hit is nearer. */
export async function pickWithExternalTileLayer(
  layer: ExternalTileLayer, device: GPUDevice, canvas: HTMLCanvasElement, camera: Camera,
  x: number, y: number, clip: PickClipState, options: PickOptions | undefined,
  pickNative: () => Promise<PickResult | null>, isLayerActive?: () => boolean,
): Promise<PickResult | null> {
  if (options?.isStreaming) return null;
  const pos = camera.getPosition();
  const eye = { x: pos.x, y: pos.y, z: pos.z };
  const target = camera.getTarget();
  const vx = target.x - pos.x, vy = target.y - pos.y, vz = target.z - pos.z;
  const vLen = Math.hypot(vx, vy, vz);
  const viewDir = vLen > 1e-9 ? { x: vx / vLen, y: vy / vLen, z: vz / vLen } : null;
  const invalidationEpoch = pointRteInvalidationEpoch(camera);
  const snapshot = isPointRteFrameAvailable(camera) ? capturePointRteSnapshot(camera) : null;
  const [extHit, nativeHit] = await Promise.all([
    pickExternalTileLayer(layer, device, canvas, camera, x, y, clip, options, isLayerActive),
    pickNative(),
  ]);
  if (snapshot && (pointRteInvalidationEpoch(camera) !== invalidationEpoch || !isPointRteSnapshotCurrent(camera, snapshot))) {
    return null;
  }
  const effectiveExt = !isLayerActive || isLayerActive() ? extHit : null;
  return chooseCloserPick(effectiveExt, nativeHit, eye, viewDir);
}

/**
 * Run external tile rectangle pick and native rectangle pick against the same camera frame
 * and union their disjoint federated global-ID sets (matching `Renderer.pickRect`'s global-ID
 * contract where each loaded model owns a non-overlapping `idOffset` range).
 */
export async function pickRectWithExternalTileLayer(
  layer: ExternalTileLayer, device: GPUDevice, canvas: HTMLCanvasElement, camera: Camera,
  x0: number, y0: number, x1: number, y1: number, clip: PickClipState, options: PickOptions | undefined,
  pickNativeRect: (prePass?: ExternalPickRectPrePass) => Promise<Set<number>>, isLayerActive?: () => boolean,
): Promise<Set<number>> {
  if (options?.isStreaming) return new Set();
  const active = () => !isLayerActive || isLayerActive();
  const hasFallbackRect = Boolean(layer.pickRect && isPointRteFrameAvailable(camera));
  const fbEpoch = hasFallbackRect ? pointRteInvalidationEpoch(camera) : undefined;
  const fbSnap = hasFallbackRect ? capturePointRteSnapshot(camera) : null;
  let nativeIds: Set<number> = new Set();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!active()) return pickNativeRect();
    let prePass: ExternalPickRectPrePass | null = null;
    let invalidationEpoch: number | undefined;
    let snapshot: RelativeToEyeSnapshot | undefined;
    if (layer.preparePickRectPass && isPointRteFrameAvailable(camera)) {
      invalidationEpoch = pointRteInvalidationEpoch(camera);
      snapshot = capturePointRteSnapshot(camera);
      if (snapshot) {
        prePass = await layer.preparePickRectPass({
          device, snapshot, clip: toClipState(clip),
          hiddenIds: options?.hiddenIds, isolatedIds: options?.isolatedIds,
        });
        if (!active()) { prePass?.cleanup(); return pickNativeRect(); }
      }
    }
    try {
      nativeIds = await pickNativeRect(prePass ?? undefined);
    } finally {
      prePass?.cleanup();
    }
    if (!active()) return prePass?.consumed ? pickNativeRect() : nativeIds;
    if (prePass?.stale) { if (attempt === 0) continue; return new Set(); }
    if (prePass?.consumed) {
      if (snapshot && (pointRteInvalidationEpoch(camera) !== invalidationEpoch || !isPointRteSnapshotCurrent(camera, snapshot))) {
        return new Set();
      }
      return nativeIds;
    }
    break;
  }
  if (!active() || !layer.pickRect || !fbSnap || fbEpoch === undefined) return nativeIds;
  if (pointRteInvalidationEpoch(camera) !== fbEpoch || !isPointRteSnapshotCurrent(camera, fbSnap)) return new Set();
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return nativeIds;
  const extIds = await layer.pickRect({
    device, x0, y0, x1, y1, width: rect.width, height: rect.height,
    snapshot: fbSnap, clip: toClipState(clip),
    hiddenIds: options?.hiddenIds, isolatedIds: options?.isolatedIds,
  });
  if (pointRteInvalidationEpoch(camera) !== fbEpoch || !isPointRteSnapshotCurrent(camera, fbSnap)) return new Set();
  if (!active() || extIds.size === 0) return nativeIds;
  const merged = new Set(nativeIds);
  for (const id of extIds) merged.add(id);
  return merged;
}
