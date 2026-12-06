/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The seam that keeps point-cloud rendering and BIM ↔ scan deviation out of
 * `@ifc-lite/renderer/core`. The `Renderer`, its `Picker` and its post-pass
 * chain construct their point-cloud collaborators through the installed
 * factories instead of importing their classes, so a bundle that never imports
 * the package root never contains the point pipelines, their shaders, the
 * per-asset spatial index, the point picker, eye-dome lighting or the
 * deviation compute pipeline. The root entry (`index.ts`) installs them on
 * import, so `import { Renderer } from '@ifc-lite/renderer'` keeps every
 * point-cloud API it always had.
 */

import type { PointCloudRenderOptions, PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import type { DeviationComputer } from './deviation/deviation-computer.js';
import { rendererDeviceLostError } from './device-recovery.js';
import type { WebGPUDevice } from './device.js';
import type { EdlPass } from './edl-pass.js';
import type { PointPicker } from './point-picker.js';

export interface PointCloudSupport {
  createPointCloudRenderer(
    device: GPUDevice,
    colorFormat: GPUTextureFormat,
    depthFormat: GPUTextureFormat,
    sampleCount: number,
    startHandleId: number,
  ): PointCloudRenderer;
  createDeviationComputer(): DeviationComputer;
  /** GPU id-buffer picking of point splats (`Picker`, only with point nodes). */
  createPointPicker(device: WebGPUDevice): PointPicker;
  /** Eye-dome lighting (`PostPassChain`, only while point clouds are loaded). */
  createEdlPass(device: WebGPUDevice, sampleCount: number): EdlPass;
}

let installed: PointCloudSupport | null = null;

/** Called once by the root entry; later calls replace the factories. */
export function installPointCloudSupport(support: PointCloudSupport): void {
  installed = support;
}

export function pointCloudSupport(): PointCloudSupport | null {
  return installed;
}

/** Thrown by the point-cloud and deviation APIs of a core-only Renderer. */
export function pointCloudsUnavailableError(): Error {
  return new Error(
    'Point clouds and scan deviation are not included in @ifc-lite/renderer/core. '
    + "Import Renderer from '@ifc-lite/renderer' to use them.",
  );
}

/**
 * Materialise a `PointCloudRenderer` for a `Renderer` whose `init()` ran
 * before `@ifc-lite/renderer` was dynamically imported, applying any render
 * options configured before point-cloud support arrived.
 */
export function createLazyPointCloudRenderer(
  device: WebGPUDevice,
  pipeline: { getSampleCount(): number } | null,
  hdrFormat: GPUTextureFormat | null,
  deviceLost: boolean,
  nextHandleId: number,
  pendingOptions: PointCloudRenderOptions | null,
): PointCloudRenderer {
  const support = pointCloudSupport();
  if (!support) throw pointCloudsUnavailableError();
  if (deviceLost) throw rendererDeviceLostError();
  if (!pipeline || !device.isInitialized()) {
    throw new Error('Renderer not initialized. Call init() first.');
  }
  const pcr = support.createPointCloudRenderer(
    device.getDevice(),
    hdrFormat ?? device.getFormat(),
    'depth24plus-stencil8',
    pipeline.getSampleCount(),
    nextHandleId,
  );
  if (pendingOptions) pcr.setOptions(pendingOptions);
  return pcr;
}

/**
 * Materialise and initialize a `DeviationComputer` for a `Renderer` whose
 * constructor/init ran before `@ifc-lite/renderer` was dynamically imported.
 */
export function createLazyDeviationComputer(
  device: WebGPUDevice,
  pipeline: unknown,
  deviceLost: boolean,
): DeviationComputer {
  const support = pointCloudSupport();
  if (!support) throw pointCloudsUnavailableError();
  if (deviceLost) throw rendererDeviceLostError();
  const computer = support.createDeviationComputer();
  if (pipeline && device.isInitialized()) {
    computer.init(device.getDevice());
  }
  return computer;
}

/**
 * Merge partial point-cloud options matching `PointCloudRenderer.setOptions`:
 * ignore explicit `undefined` fields and defensively copy mutable inputs so
 * later caller mutations cannot leak into deferred or recovered renderers.
 */
export function mergePendingPointCloudOptions(
  prev: PointCloudRenderOptions | null,
  opts: PointCloudRenderOptions,
): PointCloudRenderOptions {
  const merged: PointCloudRenderOptions = prev ? { ...prev } : {};
  if (opts.colorMode !== undefined) merged.colorMode = opts.colorMode;
  if (opts.fixedColor !== undefined) {
    merged.fixedColor = [opts.fixedColor[0], opts.fixedColor[1], opts.fixedColor[2], opts.fixedColor[3]];
  }
  if (opts.pointSize !== undefined) merged.pointSize = opts.pointSize;
  if (opts.sizeMode !== undefined) merged.sizeMode = opts.sizeMode;
  if (opts.worldRadius !== undefined) merged.worldRadius = opts.worldRadius;
  if (opts.roundShape !== undefined) merged.roundShape = opts.roundShape;
  if (opts.classMask !== undefined) {
    merged.classMask = typeof opts.classMask === 'number'
      ? opts.classMask
      : Array.from(opts.classMask);
  }
  if (opts.previewStride !== undefined) merged.previewStride = opts.previewStride;
  if (opts.deviationRange !== undefined) {
    merged.deviationRange = {
      centerOffset: opts.deviationRange.centerOffset,
      halfRange: opts.deviationRange.halfRange,
    };
  }
  return merged;
}
