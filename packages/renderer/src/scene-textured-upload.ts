/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU upload and shared-texture refcount management for textured IFC meshes
 * (#961, #1781, #4232). Extracted from `scene.ts` with explicit typed context
 * (zero `as unknown as` host casts).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { ModelTranslations } from './model-translation.js';
import type { RenderPipeline } from './pipeline.js';
import type { RgbaTexturePool } from './rgba-texture-pool.js';
import { worldAabbFromPieces } from './scene-geometry.js';
import { captureTexturedSource, type TexturedMesh, type TexturedSource } from './textured-drawable.js';
import { interleaveTexturedVertices } from './textured-vertices.js';

export interface SharedTextureEntry {
  texture: GPUTexture;
  refs: number;
}

export interface TexturedUploadContext {
  rgbaTexturePool: RgbaTexturePool;
  sharedTextures: Map<number, SharedTextureEntry>;
  modelTranslations: ModelTranslations;
  texturedMeshes: TexturedMesh[];
  texturedSources: WeakMap<TexturedMesh, TexturedSource>;
  onGeometryChanged: () => void;
}

/** True when `meshData` has UVs and either embedded RGBA pixels or a resolved ImageBitmap. */
export function hasRenderableTexture(meshData: MeshData): boolean {
  return Boolean(meshData.uvs)
    && Boolean(meshData.texture || (meshData.textureRef && meshData.textureBitmap));
}

/**
 * Release a textured mesh's GPU texture: shared (#1781) entries decrement the
 * registry refcount and destroy on last reference; decoded RGBA textures return
 * to the pixel pool.
 */
export function releaseTexturedMeshTexture(
  ctx: Pick<TexturedUploadContext, 'rgbaTexturePool' | 'sharedTextures'>,
  tm: Pick<TexturedMesh, 'texture' | 'sharedTextureKey'>,
): void {
  if (tm.sharedTextureKey === undefined) {
    if (!ctx.rgbaTexturePool.release(tm.texture)) tm.texture.destroy();
    return;
  }
  const entry = ctx.sharedTextures.get(tm.sharedTextureKey);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    ctx.sharedTextures.delete(tm.sharedTextureKey);
    entry.texture.destroy();
  }
}

/** Upload interleaved vertices, indices, texture/sampler, and bindGroup for one textured mesh. */
export function uploadTexturedMesh(
  ctx: TexturedUploadContext,
  meshData: MeshData,
  device: GPUDevice,
  pipeline: RenderPipeline,
): boolean {
  const tex = meshData.texture;
  const ref = meshData.textureRef;
  const bitmap = meshData.textureBitmap;
  const interleaved = interleaveTexturedVertices(meshData);
  if (!interleaved || !(tex || (ref && bitmap))) return false;

  let vertexBuffer: GPUBuffer | undefined;
  let indexBuffer: GPUBuffer | undefined;
  let uniformBuffer: GPUBuffer | undefined;
  let texture: GPUTexture | undefined;
  let sharedTextureKey: number | undefined;
  try {
    vertexBuffer = device.createBuffer({
      size: interleaved.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vertexBuffer, 0, interleaved);

    indexBuffer = device.createBuffer({
      size: meshData.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(indexBuffer, 0, meshData.indices);

    if (tex) {
      texture = ctx.rgbaTexturePool.acquire(tex, device);
    } else {
      const refKey = ref!.textureId;
      const bmp = bitmap!;
      let entry = ctx.sharedTextures.get(refKey);
      if (!entry) {
        const gpuTex = device.createTexture({
          size: { width: bmp.width, height: bmp.height },
          format: 'rgba8unorm',
          usage:
            GPUTextureUsage.TEXTURE_BINDING
            | GPUTextureUsage.COPY_DST
            | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        texture = gpuTex;
        device.queue.copyExternalImageToTexture(
          { source: bmp },
          { texture: gpuTex },
          { width: bmp.width, height: bmp.height },
        );
        entry = { texture: gpuTex, refs: 0 };
        ctx.sharedTextures.set(refKey, entry);
      }
      entry.refs++;
      texture = entry.texture;
      sharedTextureKey = refKey;
    }

    const repeatS = tex ? tex.repeatS : ref!.repeatS;
    const repeatT = tex ? tex.repeatT : ref!.repeatT;
    const wrap = (repeat: boolean): GPUAddressMode => (repeat ? 'repeat' : 'clamp-to-edge');
    const sampler = device.createSampler({
      addressModeU: wrap(repeatS),
      addressModeV: wrap(repeatT),
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });

    uniformBuffer = device.createBuffer({
      size: pipeline.getUniformBufferSize(),
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroup = pipeline.createTexturedBindGroup(uniformBuffer, texture.createView(), sampler);

    const box = worldAabbFromPieces([meshData]);
    const drawable: TexturedMesh = ctx.modelTranslations.registerDrawable({
      expressId: meshData.expressId,
      modelIndex: meshData.modelIndex,
      bounds: box ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } : undefined,
      vertexBuffer,
      indexBuffer,
      indexCount: meshData.indices.length,
      uniformBuffer,
      texture,
      sampler,
      bindGroup,
      color: meshData.color,
      ...(meshData.material ? { finish: meshData.material } : {}),
      origin: meshData.origin
        ? [meshData.origin[0], meshData.origin[1], meshData.origin[2]]
        : [0, 0, 0],
      ...(sharedTextureKey !== undefined ? { sharedTextureKey } : {}),
    }, meshData.modelIndex ?? 0);
    ctx.texturedMeshes.push(drawable);
    ctx.onGeometryChanged();
    ctx.texturedSources.set(drawable, captureTexturedSource(meshData));
    return true;
  } catch (error) {
    vertexBuffer?.destroy();
    indexBuffer?.destroy();
    uniformBuffer?.destroy();
    if (texture) releaseTexturedMeshTexture(ctx, { texture, sharedTextureKey });
    throw error;
  }
}
