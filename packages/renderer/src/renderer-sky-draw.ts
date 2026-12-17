/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Camera } from './camera.js';
import type { ResolvedEnvironment } from './environment.js';
import { viewBasis } from './math.js';
import type { RenderPipeline } from './pipeline.js';
import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';
import { skyShaderSource } from './shaders/sky.wgsl.js';
import { SkyPass } from './sky-pass.js';

interface SkyPassState {
  getSkyPass(): SkyPass | null;
  setSkyPass(pass: SkyPass | null): void;
}

export interface SkyPassInput {
  device: GPUDevice;
  pass: GPURenderPassEncoder;
  pipeline: RenderPipeline;
  camera: Camera;
  canvasWidth: number;
  canvasHeight: number;
  sceneFormat: GPUTextureFormat;
  environment: ResolvedEnvironment;
  state: SkyPassState;
}

/** Lazily construct and draw the procedural sky background pass when enabled. */
export function drawSkyPass(input: SkyPassInput): void {
  const {
    device,
    pass,
    pipeline,
    camera,
    canvasWidth,
    canvasHeight,
    sceneFormat,
    environment,
    state,
  } = input;

  if (!environment.skyEnabled) return;
  let skyPass = state.getSkyPass();
  if (!skyPass) {
    skyPass = new SkyPass(device, {
      colorFormat: sceneFormat,
      objectIdFormat: 'rgba8unorm',
      depthFormat: pipeline.getDepthFormat(),
      sampleCount: pipeline.getSampleCount(),
    }, rasterSceneShader(skyShaderSource, sceneFormat));
    state.setSkyPass(skyPass);
  }
  const camBasis = viewBasis(camera.getPosition(), camera.getTarget(), camera.getUp());
  skyPass.draw(pass, {
    forward: [camBasis.forward.x, camBasis.forward.y, camBasis.forward.z],
    right: [camBasis.right.x, camBasis.right.y, camBasis.right.z],
    up: [camBasis.up.x, camBasis.up.y, camBasis.up.z],
    fovY: camera.getFOV(),
    aspect: canvasHeight > 0 ? canvasWidth / canvasHeight : 1,
    lensShift: camera.getActiveLensShift(),
  }, environment);
}
