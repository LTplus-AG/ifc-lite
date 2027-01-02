// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * JSON mesh payloads arrive as `number[]`. `MeshData` declares typed arrays,
 * so every JSON route that hands out meshes converts those fields here, in
 * place, mesh by mesh. Parquet decoding already produces typed arrays and
 * does not use this helper.
 *
 * A missing or non-list field is left as it arrived: replacing it with an
 * empty typed array would hide a bad payload as a mesh with no geometry.
 */

const FLOAT32_FIELDS = ['positions', 'normals'] as const;
const UINT32_FIELDS = ['indices'] as const;

function isTypedArray(value: unknown): boolean {
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}

function reviveField(
  mesh: Record<string, unknown>,
  field: string,
  Ctor: Float32ArrayConstructor | Uint32ArrayConstructor,
): void {
  const value = mesh[field];
  if (value === undefined || value === null) return;
  if (isTypedArray(value)) return;
  if (!Array.isArray(value)) return;
  mesh[field] = Ctor.from(value);
}

function reviveMesh(mesh: unknown): void {
  if (mesh === null || typeof mesh !== 'object') return;
  const record = mesh as Record<string, unknown>;
  for (const field of FLOAT32_FIELDS) reviveField(record, field, Float32Array);
  for (const field of UINT32_FIELDS) reviveField(record, field, Uint32Array);
}

/** Convert typed-array mesh fields on a JSON object that carries `meshes`. */
export function reviveJsonMeshTypedArrays(wire: unknown): void {
  if (wire === null || typeof wire !== 'object') return;
  const meshes = (wire as { meshes?: unknown }).meshes;
  if (!Array.isArray(meshes)) return;
  for (const mesh of meshes) reviveMesh(mesh);
}
