/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU upload and shared-texture refcount management for textured IFC meshes
 * (#961, #1781, #4232).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { ModelTranslations } from './model-translation.js';
import type { RenderPipeline } from './pipeline.js';
import type { RgbaTexturePool } from './rgba-texture-pool.js';
import { worldAabbFromPieces } from './scene-geometry.js';
import { captureTexturedSource, type TexturedMesh, type TexturedSource } from './textured-drawable.js';
import { interleaveTexturedVertices } from './textured-vertices.js';

interface SharedTextureEntry {
  texture: GPUTexture;
  refs: number;
}

export interface TexturedUploadHost {
  rgbaTexturePool: RgbaTexturePool;
  sharedTextures: Map<number, SharedTextureEntry>;
  modelTranslations: ModelTranslations;
  texturedMeshes: TexturedMesh[];
  texturedSources: WeakMap<TexturedMesh, TexturedSource>;
  onUploadStarted: (device: GPUDevice) => void;
  onGeometryChanged: () => void;
}

/** A mesh with UVs needs embedded RGBA pixels or a resolved IFCZIP image. */
export function hasRenderableTexture(meshData: MeshData): boolean {
  return Boolean(meshData.uvs)
    && Boolean(meshData.texture || (meshData.textureRef && meshData.textureBitmap));
}

/**
 * Release a textured mesh's GPU texture: shared (#1781) entries decrement the
 * registry refcount and destroy on last reference; decoded RGBA textures return
 * to the pixel pool. Unregistered partial uploads are destroyed.
 */
export function releaseTexturedMeshTexture(
  host: Pick<TexturedUploadHost, 'rgbaTexturePool' | 'sharedTextures'>,
  tm: Pick<TexturedMesh, 'texture' | 'sharedTextureKey'>,
): void {
  if (tm.sharedTextureKey === undefined) {
    if (!host.rgbaTexturePool.release(tm.texture)) tm.texture.destroy();
    return;
  }
  const entry = host.sharedTextures.get(tm.sharedTextureKey);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    host.sharedTextures.delete(tm.sharedTextureKey);
    entry.texture.destroy();
  }
}

/** Upload interleaved vertices, indices, texture/sampler, and bindGroup for one textured mesh. */
export function uploadTexturedMesh(
  host: TexturedUploadHost,
  meshData: MeshData,
  device: GPUDevice,
  pipeline: RenderPipeline,
): void {
  const tex = meshData.texture;
  const ref = meshData.textureRef;
  const bitmap = meshData.textureBitmap;
  const interleaved = interleaveTexturedVertices(meshData);
  if (!interleaved || !(tex || (ref && bitmap))) return;
  host.onUploadStarted(device);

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
      // Share decoded pixels across surfaces and streaming fragments (#4232).
      texture = host.rgbaTexturePool.acquire(tex, device);
    } else {
      // IFCZIP face sets sharing an image reuse one GPU upload (#1781).
      const refKey = ref!.textureId;
      const bmp = bitmap!;
      let entry = host.sharedTextures.get(refKey);
      if (!entry) {
        const gpuTex = device.createTexture({
          size: { width: bmp.width, height: bmp.height },
          format: 'rgba8unorm',
          // Required by copyExternalImageToTexture.
          usage:
            GPUTextureUsage.TEXTURE_BINDING
            | GPUTextureUsage.COPY_DST
            | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        texture = gpuTex; // Owned locally until upload and registry insertion succeed.
        device.queue.copyExternalImageToTexture(
          { source: bmp },
          { texture: gpuTex },
          { width: bmp.width, height: bmp.height },
        );
        entry = { texture: gpuTex, refs: 0 };
        host.sharedTextures.set(refKey, entry);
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
    const drawable: TexturedMesh = host.modelTranslations.registerDrawable({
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
      ...(meshData.material ? { finish: meshData.material } : {}), // IFC-authored (#5984)
      // An orphan type mesh has absolute positions and therefore no origin (#1973).
      origin: meshData.origin
        ? [meshData.origin[0], meshData.origin[1], meshData.origin[2]]
        : [0, 0, 0],
      ...(sharedTextureKey !== undefined ? { sharedTextureKey } : {}),
    }, meshData.modelIndex ?? 0);
    host.texturedMeshes.push(drawable);
    host.onGeometryChanged();
    host.texturedSources.set(drawable, captureTexturedSource(meshData));
  } catch (error) {
    vertexBuffer?.destroy();
    indexBuffer?.destroy();
    uniformBuffer?.destroy();
    if (texture) releaseTexturedMeshTexture(host, { texture, sharedTextureKey });
    throw error;
  }
}
