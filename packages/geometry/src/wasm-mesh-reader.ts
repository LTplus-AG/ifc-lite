/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single canonical per-handle WASM `MeshDataJs` reader shared between the
 * single-threaded batch converter (`geometry-coordinate.ts`) and the geometry
 * worker (`geometry.worker.ts`), plus atomic batch staging so a mid-batch throw
 * never leaves partial meshes, transfers, or byte counts in a retryable session.
 */

import { freeWasmInstanceQuietly } from './wasm-instance-free.js';
import { attachCanonicalMeshMetadata } from './canonical-mesh-metadata.js';
import type { EntityGeometryFingerprint } from './geometry-fingerprints.js';
import { readSpecularMaterial } from './mesh-specular.js';
import type { MeshData } from './types.js';
import { ownedWasmBuffer } from './wasm-owned-buffer.js';
import { attachMeshTexture } from './worker-mesh-texture.js';

/** Structural shape of a WASM `MeshDataJs` handle (absorbs older WASM builds). */
export interface WasmMeshHandle {
  readonly expressId: number;
  readonly ifcType: string;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly color: ArrayLike<number>;
  readonly shadingColor?: ArrayLike<number>;
  readonly origin?: ArrayLike<number>;
  readonly localBounds?: ArrayLike<number>;
  readonly localToWorld?: ArrayLike<number>;
  readonly geometryClass?: number;
  readonly appearanceStyleId?: number;
  readonly geometryItemId?: number;
  readonly materialId?: number;
  readonly metallic?: number;
  readonly roughness?: number;
  readonly hasTexture?: boolean;
  readonly uvs?: Float32Array;
  readonly textureRgba?: Uint8Array;
  readonly textureWidth?: number;
  readonly textureHeight?: number;
  readonly textureRepeatS?: boolean;
  readonly textureRepeatT?: boolean;
  readonly textureId?: number;
  readonly textureUrl?: string;
  free(): void;
}

export interface ReadWasmMeshOptions {
  /** Pre-extracted whole-entity fingerprint for `mesh.expressId`, if hashing is enabled. */
  fingerprint?: EntityGeometryFingerprint;
  /**
   * Worker texture transfers. packFlatBatch queues geometry once it knows
   * which meshes travel whole. meshBytes still counts both kinds of data.
   */
  transfers?: ArrayBuffer[];
}

export interface ReadWasmMeshResult {
  meshData: MeshData;
  meshBytes: number;
}

/**
 * Extract all fields of a single WASM `MeshDataJs` handle into a plain `MeshData`.
 *
 * Every copy-to-JS WASM getter is read at most once so we never cross the WASM
 * boundary twice for the same typed array. Caller owns `mesh.free()`.
 */
export function readWasmMeshData(
  mesh: WasmMeshHandle,
  options: ReadWasmMeshOptions = {},
): ReadWasmMeshResult {
  const expressId = mesh.expressId;
  const positions = mesh.positions;
  const normals = mesh.normals;
  const indices = mesh.indices;
  const color = mesh.color;

  const shadingArray = mesh.shadingColor;
  const shadingColor: [number, number, number, number] | undefined =
    shadingArray && shadingArray.length === 4
      ? [shadingArray[0], shadingArray[1], shadingArray[2], shadingArray[3]]
      : undefined;

  const originArr = mesh.origin;
  const origin: [number, number, number] | undefined =
    originArr && originArr.length === 3 && (originArr[0] || originArr[1] || originArr[2])
      ? [originArr[0], originArr[1], originArr[2]]
      : undefined;

  const appearanceStyleId = mesh.appearanceStyleId;
  const sourceGeometryItemId = mesh.geometryItemId;
  const sourceMaterialId = mesh.materialId;

  const localBoundsArr = mesh.localBounds;
  const localBounds =
    localBoundsArr && localBoundsArr.length === 6
      ? {
          min: [localBoundsArr[0], localBoundsArr[1], localBoundsArr[2]] as [number, number, number],
          max: [localBoundsArr[3], localBoundsArr[4], localBoundsArr[5]] as [number, number, number],
        }
      : undefined;

  const localToWorldArr = mesh.localToWorld;
  const localToWorld = localToWorldArr && localToWorldArr.length === 16
    ? [
        localToWorldArr[0], localToWorldArr[1], localToWorldArr[2], localToWorldArr[3],
        localToWorldArr[4], localToWorldArr[5], localToWorldArr[6], localToWorldArr[7],
        localToWorldArr[8], localToWorldArr[9], localToWorldArr[10], localToWorldArr[11],
        localToWorldArr[12], localToWorldArr[13], localToWorldArr[14], localToWorldArr[15],
      ]
    : undefined;

  const material = readSpecularMaterial(mesh);
  // Direct property assignment avoids 8 throwaway spread objects per mesh while preserving key order.
  const meshData: MeshData = {
    expressId,
    ifcType: mesh.ifcType,
    positions,
    normals,
    indices,
    color: [color[0], color[1], color[2], color[3]],
  };
  if (shadingColor) meshData.shadingColor = shadingColor;
  if (origin) meshData.origin = origin;
  if (localBounds) meshData.localBounds = localBounds;
  if (localToWorld) meshData.localToWorld = localToWorld;
  meshData.geometryClass = mesh.geometryClass ?? 0;
  if (appearanceStyleId !== undefined) meshData.appearanceStyleId = appearanceStyleId;
  if (sourceGeometryItemId !== undefined) meshData.geometryItemId = sourceGeometryItemId;
  if (sourceMaterialId !== undefined) meshData.materialId = sourceMaterialId;
  if (material) meshData.material = material;

  let meshBytes = positions.byteLength + normals.byteLength + indices.byteLength;
  if (options.transfers) {
    // Validate ownership while a failure still discards the staged batch.
    // Packed meshes only transfer the batch streams, never these buffers.
    ownedWasmBuffer(positions);
    ownedWasmBuffer(normals);
    ownedWasmBuffer(indices);
  }
  meshBytes += attachMeshTexture(mesh, meshData, options.transfers);

  attachCanonicalMeshMetadata(meshData, options.fingerprint);
  return { meshData, meshBytes };
}

/** Collection shape for staged worker extraction (`takeMesh` move-once semantics). */
export interface TakeableMeshCollection {
  readonly length: number;
  takeMesh(index: number): WasmMeshHandle | undefined;
}

export interface StagedMeshBatch {
  meshes: MeshData[];
  /** UVs and texture pixels only. Geometry stays on the meshes until packing. */
  transfers: ArrayBuffer[];
  meshBytes: number;
  flatMeshedIds: Set<number>;
}

/**
 * Drain `collection` into batch-local staged arrays so a mid-batch throw never
 * mutates caller session state (prevents duplicate meshes/bytes when the worker
 * binary-splits and retries a failed slice). Every taken mesh handle is freed
 * deterministically in `finally`.
 */
export function stageMeshCollection(
  collection: TakeableMeshCollection,
  fingerprints: Map<number, EntityGeometryFingerprint>,
  onMesh?: (meshData: MeshData, index: number) => void,
): StagedMeshBatch {
  const meshes: MeshData[] = [];
  const transfers: ArrayBuffer[] = [];
  const hasFingerprints = fingerprints.size > 0;
  const flatMeshedIds = new Set<number>();
  const readOpts: ReadWasmMeshOptions = { fingerprint: undefined, transfers };
  let meshBytes = 0;

  const count = collection.length;
  for (let i = 0; i < count; i++) {
    const mesh = collection.takeMesh(i);
    if (!mesh) continue;
    let read = false;
    try {
      readOpts.fingerprint = hasFingerprints ? fingerprints.get(mesh.expressId) : undefined;
      const { meshData, meshBytes: addedBytes } = readWasmMeshData(mesh, readOpts);
      onMesh?.(meshData, i);
      if (hasFingerprints) flatMeshedIds.add(meshData.expressId);
      meshes.push(meshData);
      meshBytes += addedBytes;
      read = true;
    } finally {
      if (read) mesh.free();
      else freeWasmInstanceQuietly(mesh);
    }
  }

  return { meshes, transfers, meshBytes, flatMeshedIds };
}
