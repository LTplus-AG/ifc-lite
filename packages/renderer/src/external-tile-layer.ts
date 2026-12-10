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
import { capturePointRteSnapshot } from './pick-rte-snapshot.js';
import type { RelativeToEyeFrame, RelativeToEyeSnapshot } from './relative-to-eye.js';
import type { PickClipState, PickOptions, PickResult, RenderOptions } from './types.js';

/** Active section planes and axis-aligned clip box forwarded to both color and pick passes. */
export interface ExternalTileClipState {
  sectionPlane: { normal: readonly [number, number, number]; distance: number; flipped: boolean } | null;
  extraPlanes: readonly ExtraClipPlane[] | null;
  clipBox: ClipBox | null;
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
  selectedIds?: ReadonlySet<number>;
  hiddenIds?: ReadonlySet<number>;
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
  hiddenIds?: ReadonlySet<number>;
  isolatedIds?: ReadonlySet<number> | null;
}

export interface ExternalTileLayer {
  encode(input: ExternalTileEncodeInput): { drawCalls: number; triangles: number };
  pick(input: ExternalTilePickInput): Promise<PickResult | null>;
  getResidentGpuBytes(): number;
  getTriangleCount(): number;
  destroy(): void;
}

function toClipState(clip?: PickClipState): ExternalTileClipState | undefined {
  if (!clip) return undefined;
  return {
    sectionPlane: clip.sectionPlane ?? null,
    extraPlanes: clip.extraPlanes ?? null,
    clipBox: clip.clipBox ?? null,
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
): { drawCalls: number; triangles: number } {
  return layer.encode({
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
    selectedIds: options.selectedIds,
    hiddenIds: options.hiddenIds,
    isolatedIds: options.isolatedIds,
    clip: toClipState(clip),
  });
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
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const snapshot = capturePointRteSnapshot(camera);
  if (!snapshot) {
    console.warn('[unbounded] pickExternalTileLayer: RTE snapshot unavailable');
    return null;
  }
  return layer.pick({
    device,
    x,
    y,
    width: rect.width,
    height: rect.height,
    snapshot,
    clip: toClipState(clip),
    hiddenIds: options?.hiddenIds,
    isolatedIds: options?.isolatedIds,
  });
}
