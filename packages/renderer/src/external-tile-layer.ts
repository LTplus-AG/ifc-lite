/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pluggable external tile renderer interface for `?perf.unbounded=1`.
 * Keeps the default `Renderer` / `Scene` / `Picker` paths untouched while
 * allowing an O(1)-VRAM streaming tile & HLOD layer to share the main canvas,
 * reverse-Z depth buffer, RTE camera frame, picking, and GPU byte accounting.
 */

import type { RelativeToEyeFrame, RelativeToEyeSnapshot } from './relative-to-eye.js';
import type { Camera } from './camera.js';
import { capturePointRteSnapshot } from './pick-rte-snapshot.js';
import type { PickResult } from './types.js';

export async function pickExternalTileLayer(
  layer: ExternalTileLayer,
  device: GPUDevice,
  canvas: HTMLCanvasElement,
  camera: Camera,
  x: number,
  y: number,
): Promise<PickResult | null> {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const snapshot = capturePointRteSnapshot(camera);
  if (!snapshot) { console.warn('[unbounded] pickExternalTileLayer: RTE snapshot unavailable'); return null; }
  return layer.pick({ device, x, y, width: rect.width, height: rect.height, snapshot });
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
}

export interface ExternalTilePickInput {
  device: GPUDevice;
  x: number;
  y: number;
  width: number;
  height: number;
  snapshot: RelativeToEyeSnapshot;
}

export interface ExternalTileLayer {
  encode(input: ExternalTileEncodeInput): { drawCalls: number; triangles: number };
  pick(input: ExternalTilePickInput): Promise<PickResult | null>;
  getResidentGpuBytes(): number;
  getTriangleCount(): number;
  destroy(): void;
}
