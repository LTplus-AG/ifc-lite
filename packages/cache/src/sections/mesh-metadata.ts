/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * v25 per-mesh optional metadata trailer (#7350).
 *
 * The fresh WASM load captures three optional per-piece values that every
 * earlier record layout silently dropped, so a cache hit served the same
 * meshes without them:
 *   - `localBounds`: pre-placement object-space AABB (#1474), f32 at the source.
 *   - `localToWorld`: resolved IfcLocalPlacement chain, row-major 4x4 f64 (#1474).
 *   - `shadingColor`: authored RGB DiffuseColour when distinct from SurfaceColour, f32.
 *   - `appearanceStyleId` (v30): model-local winning styled item, u32.
 *
 * Layout: one presence-flags byte, then each present payload in flag order.
 * Absent stays absent: nothing is derived from `origin`, chunk AABBs or
 * `color`. Bounds and shading colour are f32 because the WASM getters return
 * f32 (`zero_copy/mesh.rs`), so the round trip is exact for every value the
 * pipeline produces; the placement matrix keeps its f64 precision.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { BufferReader, BufferWriter } from '../utils/buffer-utils.js';

const SHADING_COLOR = 1;
const LOCAL_BOUNDS = 2;
const LOCAL_TO_WORLD = 4;
const APPEARANCE_STYLE = 8;
const V25_FLAGS = SHADING_COLOR | LOCAL_BOUNDS | LOCAL_TO_WORLD;

/** Bytes of the v25 trailer when the mesh carries none of the fields. */
export const MESH_METADATA_ABSENT_BYTES = 1;

function flagsOf(mesh: MeshData): number {
  return (mesh.shadingColor?.length === 4 ? SHADING_COLOR : 0) |
    (mesh.localBounds?.min?.length === 3 && mesh.localBounds.max?.length === 3 ? LOCAL_BOUNDS : 0) |
    (mesh.localToWorld?.length === 16 ? LOCAL_TO_WORLD : 0) |
    (mesh.appearanceStyleId ? APPEARANCE_STYLE : 0);
}

export function meshMetadataByteLength(mesh: MeshData): number {
  const flags = flagsOf(mesh);
  return 1 +
    (flags & SHADING_COLOR ? 16 : 0) +
    (flags & LOCAL_BOUNDS ? 24 : 0) +
    (flags & LOCAL_TO_WORLD ? 128 : 0) +
    (flags & APPEARANCE_STYLE ? 4 : 0);
}

export function writeMeshMetadata(writer: BufferWriter, mesh: MeshData): void {
  const flags = flagsOf(mesh);
  writer.writeUint8(flags);
  if (flags & SHADING_COLOR) for (const value of mesh.shadingColor!) writer.writeFloat32(value);
  if (flags & LOCAL_BOUNDS) {
    for (const value of mesh.localBounds!.min) writer.writeFloat32(value);
    for (const value of mesh.localBounds!.max) writer.writeFloat32(value);
  }
  if (flags & LOCAL_TO_WORLD) for (const value of mesh.localToWorld!) writer.writeFloat64(value);
  if (flags & APPEARANCE_STYLE) writer.writeUint32(mesh.appearanceStyleId!);
}

function readVec3(reader: BufferReader): [number, number, number] {
  return [reader.readFloat32(), reader.readFloat32(), reader.readFloat32()];
}

function assertFiniteValues(values: readonly number[], field: string, expressId: number): void {
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) {
      throw new Error(`Invalid cache: mesh ${expressId} has non-finite ${field}[${i}]`);
    }
  }
}

export function readMeshMetadata(reader: BufferReader, mesh: MeshData, version: number): void {
  const flags = reader.readUint8();
  const knownFlags = version >= 30 ? V25_FLAGS | APPEARANCE_STYLE : V25_FLAGS;
  if (flags & ~knownFlags) {
    throw new Error(`Invalid cache: mesh ${mesh.expressId} has unknown metadata flags 0x${flags.toString(16)}; rebuild this cache.`);
  }
  if (flags & SHADING_COLOR) {
    const shadingColor: [number, number, number, number] = [reader.readFloat32(), reader.readFloat32(), reader.readFloat32(), reader.readFloat32()];
    assertFiniteValues(shadingColor, 'shadingColor', mesh.expressId);
    mesh.shadingColor = shadingColor;
  }
  if (flags & LOCAL_BOUNDS) {
    const min = readVec3(reader);
    const max = readVec3(reader);
    assertFiniteValues(min, 'localBounds.min', mesh.expressId);
    assertFiniteValues(max, 'localBounds.max', mesh.expressId);
    mesh.localBounds = { min, max };
  }
  if (flags & LOCAL_TO_WORLD) {
    const matrix = new Array<number>(16);
    for (let i = 0; i < 16; i++) matrix[i] = reader.readFloat64();
    assertFiniteValues(matrix, 'localToWorld', mesh.expressId);
    mesh.localToWorld = matrix;
  }
  if (flags & APPEARANCE_STYLE) mesh.appearanceStyleId = reader.readUint32();
}
