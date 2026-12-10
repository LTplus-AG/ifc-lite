/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single canonical per-handle WASM `MeshDataJs` reader shared between the
 * single-threaded batch converter (`geometry-coordinate.ts`) and the geometry
 * worker (`geometry.worker.ts`), plus atomic batch staging so a mid-batch throw
 * never leaves partial meshes, transfers, or byte counts in a retryable session.
 */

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
   * When supplied (worker path), owned geometry + texture ArrayBuffers are appended
   * here for zero-copy `postMessage` transfer and the returned `meshBytes` includes
   * geometry + texture byte counts.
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
  const localToWorld =
    localToWorldArr && localToWorldArr.length === 16 ? Array.from(localToWorldArr) : undefined;

  const material = readSpecularMaterial(mesh);
  const meshData: MeshData = {
    expressId,
    ifcType: mesh.ifcType,
    positions,
    normals,
    indices,
    color: [color[0], color[1], color[2], color[3]],
    ...(shadingColor ? { shadingColor } : {}),
    ...(origin ? { origin } : {}),
    ...(localBounds ? { localBounds } : {}),
    ...(localToWorld ? { localToWorld } : {}),
    geometryClass: mesh.geometryClass ?? 0,
    ...(sourceGeometryItemId !== undefined ? { geometryItemId: sourceGeometryItemId } : {}),
    ...(sourceMaterialId !== undefined ? { materialId: sourceMaterialId } : {}),
    ...(material ? { material } : {}),
  };

  let meshBytes = positions.byteLength + normals.byteLength + indices.byteLength;
  if (options.transfers) {
    options.transfers.push(
      ownedWasmBuffer(positions),
      ownedWasmBuffer(normals),
      ownedWasmBuffer(indices),
    );
    if (mesh.hasTexture || mesh.textureUrl) {
      meshBytes += attachMeshTexture(mesh, meshData, options.transfers);
    }
  } else if (mesh.hasTexture && mesh.uvs && mesh.textureRgba) {
    meshData.uvs = mesh.uvs;
    meshData.texture = {
      rgba: mesh.textureRgba,
      width: mesh.textureWidth ?? 0,
      height: mesh.textureHeight ?? 0,
      repeatS: Boolean(mesh.textureRepeatS),
      repeatT: Boolean(mesh.textureRepeatT),
    };
  } else if (mesh.textureUrl && mesh.uvs && mesh.textureId !== undefined) {
    meshData.uvs = mesh.uvs;
    meshData.textureRef = {
      textureId: mesh.textureId,
      url: mesh.textureUrl,
      repeatS: Boolean(mesh.textureRepeatS),
      repeatT: Boolean(mesh.textureRepeatT),
    };
  }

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
  const flatMeshedIds = new Set<number>();
  let meshBytes = 0;

  for (let i = 0; i < collection.length; i++) {
    const mesh = collection.takeMesh(i);
    if (!mesh) continue;
    try {
      const fingerprint = fingerprints.get(mesh.expressId);
      const { meshData, meshBytes: addedBytes } = readWasmMeshData(mesh, {
        fingerprint,
        transfers,
      });
      onMesh?.(meshData, i);
      flatMeshedIds.add(meshData.expressId);
      meshes.push(meshData);
      meshBytes += addedBytes;
    } finally {
      mesh.free();
    }
  }

  return { meshes, transfers, meshBytes, flatMeshedIds };
}
