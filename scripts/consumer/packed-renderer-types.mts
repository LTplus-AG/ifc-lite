/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Renderer, WebGPUDevice, type ExternalTileLayer } from '@ifc-lite/renderer';
import { Renderer as CoreRenderer } from '@ifc-lite/renderer/core';
import { GpuTessellator, type GpuReadbackBuffers } from '@ifc-lite/renderer/gpu-tessellation';
import { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { Drawing2DGenerator, GPUSectionCutter } from '@ifc-lite/drawing-2d';

declare const canvas: HTMLCanvasElement;
const renderer = new Renderer(canvas);
const coreRenderer: CoreRenderer = renderer;
const webgpuDevice = new WebGPUDevice();
const device = webgpuDevice.getDevice();
const maybeDevice = coreRenderer.getGPUDevice();
const submit = device.queue.submit;
const tessellator = new GpuTessellator(device);
const tileLayer: ExternalTileLayer = new UnboundedTileLayer(device);
const generator = new Drawing2DGenerator();
const initPromise: Promise<void> = generator.initialize(device);
const cutter = new GPUSectionCutter(device);
void [maybeDevice, submit, tessellator, tileLayer, initPromise, cutter];

export type PackedRendererChecks = {
  readback: GpuReadbackBuffers;
  layer: ExternalTileLayer;
};
