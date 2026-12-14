/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-frame uniform packing and environment/shadow sub-passes extracted from
 * `Renderer.renderFrame()` (`packIndividualMeshUniforms`, `encodeSunShadowPass`,
 * and `drawSkyPass`). Kept point-cloud-free for `@ifc-lite/renderer/core`.
 */

import type { Camera } from './camera.js';
import { packClipBox } from './clip-box.js';
import { resolveEnvironment, type ResolvedEnvironment } from './environment.js';
import { POOL_VIEW_SHADOW, type GpuInstancePool } from './gpu-instance-pool.js';
import { viewBasis } from './math.js';
import { packMeshMaterial } from './mesh-material.js';
import {
  MESH_FLAG_RTE_DRAWABLE,
  MESH_UNIFORM_OFFSET,
  packRteCameraOrigin,
  packRteFragmentSpace,
  packSectionPlaneLanes,
} from './mesh-rte-uniforms.js';
import type { RenderPipeline } from './pipeline.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';
import { skyShaderSource } from './shaders/sky.wgsl.js';
import {
  cameraFrustumFocusCorners,
  fitSunLightMatrix,
  resolveShadowNormalBiasMetres,
  shadowReceiverDepthBias,
  shadowTexelWorld,
} from './shadow-light-matrix.js';
import { collectShadowOccluders, type ShadowOccluderSources } from './shadow-occluders.js';
import { ShadowPass, resolveShadowMapResolution } from './shadow-pass.js';
import { SkyPass } from './sky-pass.js';
import type { BatchedMesh, ExtraClipPlane, Mesh, RenderOptions, Vec3 } from './types.js';

export interface SectionPlaneFrameState {
  normal: [number, number, number];
  distance: number;
  enabled: boolean;
}

export interface PackIndividualMeshUniformsInput {
  device: GPUDevice;
  meshes: readonly Mesh[];
  viewProj: Float32Array;
  relativeToEyeFrame: RelativeToEyeFrame;
  meshBuf: Float32Array<ArrayBuffer>;
  meshFlags: Uint32Array;
  overrideU32: Uint32Array;
  selectedId: number | null | undefined;
  selectedIds: ReadonlySet<number> | undefined;
  selectedModelIndex: number | undefined;
  alphaForMesh: (expressId: number, fallback: number) => number;
  sectionPlaneData: SectionPlaneFrameState | null | undefined;
  sectionFlipped: boolean;
  clipBox: RenderOptions['clipBox'];
  extraClipPlanes: readonly ExtraClipPlane[];
}

export interface SunShadowPassState {
  getShadowPass(): ShadowPass | null;
  setShadowPass(pass: ShadowPass | null): void;
  getShadowsWired(): boolean;
  setShadowsWired(wired: boolean): void;
  readonly shadowScratch: Float32Array;
}

export interface SunShadowPassInput {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
  pipeline: RenderPipeline;
  camera: Camera;
  canvasWidth: number;
  canvasHeight: number;
  options: RenderOptions;
  bounds: { min: Vec3; max: Vec3 } | null;
  relativeToEyeFrame: RelativeToEyeFrame;
  sectionPlaneData: SectionPlaneFrameState | null | undefined;
  sectionExcludedIds: ReadonlySet<number>;
  extraClipPlanes: readonly ExtraClipPlane[];
  instancePool: GpuInstancePool | null;
  getOccluderBatches: () => BatchedMesh[];
  directTemplates: ShadowOccluderSources['instanced'];
  textured: ShadowOccluderSources['textured'];
  meshes: ShadowOccluderSources['meshes'];
  state: SunShadowPassState;
}

export interface SkyPassState {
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

/**
 * Pack per-mesh uniform buffers into the caller's scratch buffer and return any
 * meshes whose drawable origin falls outside the camera's RTE eye envelope.
 */
export function packIndividualMeshUniforms(input: PackIndividualMeshUniformsInput): Set<Mesh> {
  const {
    device,
    meshes,
    viewProj,
    relativeToEyeFrame,
    meshBuf,
    meshFlags,
    overrideU32,
    selectedId,
    selectedIds,
    selectedModelIndex,
    alphaForMesh,
    sectionPlaneData,
    sectionFlipped,
    clipBox,
    extraClipPlanes,
  } = input;

  // Meshes this camera's RTE frame cannot represent (#6128) must be skipped, not allowed to fail every frame.
  const outsideEyeEnvelope = new Set<Mesh>();
  for (const mesh of meshes) {
    if (!mesh.uniformBuffer) continue;
    meshBuf.set(viewProj, 0);
    relativeToEyeFrame.packUniforms(meshBuf, MESH_UNIFORM_OFFSET.rteViewProj);
    packRteCameraOrigin(relativeToEyeFrame, meshBuf);
    meshBuf.set(mesh.transform.m, 16);

    const expressIdMatch = mesh.expressId === selectedId;
    const modelIndexMatch = selectedModelIndex === undefined || mesh.modelIndex === selectedModelIndex;
    const isSelected = (selectedId !== undefined && selectedId !== null && expressIdMatch && modelIndexMatch)
      || (selectedIds !== undefined && selectedIds.has(mesh.expressId));

    meshBuf[32] = mesh.color[0];
    meshBuf[33] = mesh.color[1];
    meshBuf[34] = mesh.color[2];
    // Selected meshes always keep their own alpha so highlights stay opaque.
    meshBuf[35] = isSelected ? mesh.color[3] : alphaForMesh(mesh.expressId, mesh.color[3]);
    packMeshMaterial(meshBuf, mesh.color[3], mesh.finish ?? mesh.material);

    packSectionPlaneLanes(sectionPlaneData, meshBuf);
    const clipBit = packClipBox(clipBox, meshBuf, 48);

    // flags.y packs: bit 0 = sectionEnabled, bit 1 = flipped, bit 2 = clipBoxEnabled
    meshFlags[0] = isSelected ? 1 : 0;
    meshFlags[1] =
      (sectionPlaneData?.enabled ? 1 : 0) |
      (sectionFlipped ? 2 : 0) |
      clipBit;
    meshFlags[2] = 0; // unused since #5746
    meshFlags[3] = 0;

    packRteFragmentSpace(relativeToEyeFrame, sectionPlaneData, clipBox, meshBuf, extraClipPlanes);
    const meshOrigin = mesh.rteOrigin
      ?? [mesh.transform.m[12], mesh.transform.m[13], mesh.transform.m[14]] as [number, number, number];
    if (!relativeToEyeFrame.tryPackDrawableOrigin(meshOrigin, meshBuf, MESH_UNIFORM_OFFSET.drawableDelta)) {
      outsideEyeEnvelope.add(mesh);
      continue;
    }
    meshFlags[0] |= MESH_FLAG_RTE_DRAWABLE;

    overrideU32[0] = mesh.expressId;
    device.queue.writeBuffer(mesh.uniformBuffer, 0, meshBuf);
  }
  return outsideEyeEnvelope;
}

/**
 * Encode the sun shadow-map depth pre-pass when enabled, or release the
 * allocated shadow depth target and reset shadow uniforms when toggled off.
 */
export function encodeSunShadowPass(input: SunShadowPassInput): boolean {
  const {
    device,
    encoder,
    pipeline,
    camera,
    canvasWidth,
    canvasHeight,
    options,
    bounds,
    relativeToEyeFrame,
    sectionPlaneData,
    sectionExcludedIds,
    extraClipPlanes,
    instancePool,
    getOccluderBatches,
    directTemplates,
    textured,
    meshes,
    state,
  } = input;

  const shadowOpts = options.sunShadows;
  let shadowsThisFrame = false;
  if (shadowOpts?.enabled && bounds) {
    const resolution = resolveShadowMapResolution(
      shadowOpts.resolution,
      device.limits.maxTextureDimension2D,
    );
    let shadowPass = state.getShadowPass();
    if (!shadowPass) {
      // Assign immediately so an occluder-prep failure still releases the texture on toggle-off (#3053).
      shadowPass = new ShadowPass(device, resolution);
      state.setShadowPass(shadowPass);
    } else {
      shadowPass.setResolution(resolution);
    }

    const shadowEye = relativeToEyeFrame.getCameraWorld();
    const sourceBoundsMin: [number, number, number] = [bounds.min.x, bounds.min.y, bounds.min.z];
    const sourceBoundsMax: [number, number, number] = [bounds.max.x, bounds.max.y, bounds.max.z];
    const boundsMin: [number, number, number] = [
      bounds.min.x - shadowEye[0], bounds.min.y - shadowEye[1], bounds.min.z - shadowEye[2],
    ];
    const boundsMax: [number, number, number] = [
      bounds.max.x - shadowEye[0], bounds.max.y - shadowEye[1], bounds.max.z - shadowEye[2],
    ];

    const camEye = camera.getPosition();
    const camBasisFit = viewBasis(camEye, camera.getTarget(), camera.getUp());
    const focusCorners: readonly Vec3[] | undefined = cameraFrustumFocusCorners({
      eye: camEye,
      forward: camBasisFit.forward,
      right: camBasisFit.right,
      up: camBasisFit.up,
      fovY: camera.getFOV(),
      aspect: canvasHeight > 0 ? canvasWidth / canvasHeight : 1,
      ortho: camera.getProjectionMode() === 'orthographic',
      orthoHalfHeight: camera.getOrthoSize(),
      lensShift: camera.getActiveLensShift(),
      boundsMin: sourceBoundsMin,
      boundsMax: sourceBoundsMax,
    })?.map((corner) => ({
      x: corner.x - shadowEye[0],
      y: corner.y - shadowEye[1],
      z: corner.z - shadowEye[2],
    }));
    const sun = resolveEnvironment(options.environment).sunDirection;
    const fit = fitSunLightMatrix({ sunDirection: sun, boundsMin, boundsMax, focusCorners, resolution });
    const occluders = collectShadowOccluders(
      {
        batches: getOccluderBatches(),
        instanced: directTemplates,
        textured,
        meshes,
      },
      { hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds ?? undefined },
    );
    instancePool?.cull(encoder, { eye: shadowEye, planes: null, thresholdPx: 0 }, undefined, POOL_VIEW_SHADOW);
    shadowPass.render(encoder, fit.lightViewProj, occluders, {
      sectionExcludedIds,
      section: sectionPlaneData?.enabled
        ? {
            normal: sectionPlaneData.normal,
            distance: sectionPlaneData.distance,
            flipped: options.sectionPlane?.flipped === true,
          }
        : null,
      box: options.clipBox?.enabled
        ? { min: options.clipBox.min, max: options.clipBox.max }
        : null,
      extraPlanes: extraClipPlanes,
    }, { cameraWorld: shadowEye, instancePool });

    const texelWorld = shadowTexelWorld(fit, resolution);
    const sunAngleDeg = shadowOpts.sunAngleDeg ?? 0.53;
    const pcfRadius = Math.min(Math.max(sunAngleDeg * 3.0, 0.75), 8.0);
    const normalBias = resolveShadowNormalBiasMetres(texelWorld, pcfRadius);
    const s = state.shadowScratch;
    s.set(fit.lightViewProj.m, 0);
    s[16] = 1 / resolution;
    s[17] = 1;
    s[18] = normalBias;
    s[19] = pcfRadius;
    s[20] = shadowReceiverDepthBias(texelWorld, fit.depthRange);
    s[21] = fit.texelCentre[0];
    s[22] = fit.texelCentre[1];
    s[23] = 0;
    pipeline.updateShadowUniform(s);
    pipeline.setShadowDepthView(shadowPass.getDepthTextureView());
    state.setShadowsWired(true);
    shadowsThisFrame = true;
  }

  if (!shadowsThisFrame && (state.getShadowsWired() || state.getShadowPass())) {
    state.shadowScratch[17] = 0;
    pipeline.updateShadowUniform(state.shadowScratch);
    pipeline.setShadowDepthView(null);
    state.setShadowsWired(false);
    state.getShadowPass()?.destroy();
    state.setShadowPass(null);
  }
  return shadowsThisFrame;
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
