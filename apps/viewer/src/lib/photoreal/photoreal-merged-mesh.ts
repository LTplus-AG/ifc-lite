/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { photorealMaterialKey } from './photoreal-materials.js';
import type { PhotorealVisibility } from './photoreal-scene.js';

/**
 * IFC types never rendered in Render mode, whatever the viewer shows: they
 * are documentation or abstract volumes, not built matter. Rendered, spaces
 * and zones fill rooms with opaque boxes and block all light; grids and
 * annotations become floating lines; openings and virtual elements are
 * cutters. Upper-case STEP names, compared case-insensitively.
 */
const PHOTOREAL_EXCLUDED_TYPES: ReadonlySet<string> = new Set([
  'IFCSPACE', 'IFCSPATIALZONE', 'IFCZONE', 'IFCEXTERNALSPATIALELEMENT',
  'IFCGRID', 'IFCGRIDAXIS', 'IFCANNOTATION',
  'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVOIDINGFEATURE',
  'IFCVIRTUALELEMENT',
]);

export function isPhotorealExcludedType(type: string | undefined): boolean {
  return !!type && PHOTOREAL_EXCLUDED_TYPES.has(type.toUpperCase());
}

/** Filter a colour-merged batch by triangle owner, as the raster visibility mask does. */
export function* visibleMergedMesh(mesh: MeshData, visibility: PhotorealVisibility): Generator<void, MeshData | null> {
  const { entityIds, indices } = mesh;
  const { hiddenIds, isolatedIds, ownerType } = visibility;
  if (!entityIds?.length) return mesh;
  const meshTypeExcluded = isPhotorealExcludedType(mesh.ifcType);
  if (!hiddenIds?.size && !isolatedIds && !ownerType && !meshTypeExcluded) return mesh;

  // Shared batches carry per-vertex owners but only one representative IFC type.
  const owners = new Map<number, boolean>();
  const selected = (i: number) => {
    const id = entityIds[indices[i]] ?? mesh.expressId;
    const cached = owners.get(id);
    if (cached !== undefined) return cached;
    const type = ownerType?.(id);
    const excluded = type ? isPhotorealExcludedType(type) : id === mesh.expressId && meshTypeExcluded;
    const visible = !excluded && !hiddenIds?.has(id) && (!isolatedIds || isolatedIds.has(id));
    owners.set(id, visible);
    return visible;
  };

  let visible = 0;
  for (let i = 0; i < indices.length; i += 3) {
    if (selected(i)) visible += 3;
    if (i % 24_576 === 24_573) yield;
  }
  if (!visible) return null;
  if (visible === indices.length) return mesh;

  // Copy only referenced vertices so hidden geometry cannot affect the trace bounds.
  const remap = new Uint32Array(mesh.positions.length / 3);
  const positions = new Float32Array(Math.min(mesh.positions.length, visible * 3));
  const normals = new Float32Array(positions.length);
  const filtered = new Uint32Array(visible);
  const filteredOwners = new Uint32Array(positions.length / 3);
  let vertices = 0;
  let written = 0;
  for (let i = 0; i < indices.length; i += 3) {
    if (selected(i)) {
      for (let corner = i; corner < i + 3; corner++) {
        const v = indices[corner];
        if (!remap[v]) {
          const source = v * 3;
          const target = vertices * 3;
          for (let axis = 0; axis < 3; axis++) {
            positions[target + axis] = mesh.positions[source + axis];
            normals[target + axis] = mesh.normals[source + axis];
          }
          filteredOwners[vertices] = entityIds[v];
          remap[v] = ++vertices;
        }
        filtered[written++] = remap[v] - 1;
      }
    }
    if (i % 24_576 === 24_573) yield;
  }
  return { ...mesh, positions: positions.subarray(0, vertices * 3), normals: normals.subarray(0, vertices * 3), indices: filtered, entityIds: filteredOwners.subarray(0, vertices) };
}

function colorBucketKey(c: readonly [number, number, number, number]): string {
  return photorealMaterialKey({ color: c });
}

/**
 * Filter a colour-merged batch by visibility and split out any triangles whose
 * owning entity has an active lens/colour override (#12386).
 */
export function* visibleMergedMeshes(mesh: MeshData, visibility: PhotorealVisibility): Generator<void, MeshData[]> {
  const { entityIds, indices } = mesh;
  const overrides = visibility.colorOverrides;
  if (!entityIds?.length || !overrides?.size) {
    const filtered = yield* visibleMergedMesh(mesh, visibility);
    return filtered ? [filtered] : [];
  }

  const { hiddenIds, isolatedIds, ownerType } = visibility;
  const meshTypeExcluded = isPhotorealExcludedType(mesh.ifcType);
  const owners = new Map<number, boolean>();
  const isVisibleOwner = (id: number): boolean => {
    const cached = owners.get(id);
    if (cached !== undefined) return cached;
    const type = ownerType?.(id);
    const excluded = type ? isPhotorealExcludedType(type) : id === mesh.expressId && meshTypeExcluded;
    const visible = !excluded && !hiddenIds?.has(id) && (!isolatedIds || isolatedIds.has(id));
    owners.set(id, visible);
    return visible;
  };

  let anyOverride = false;
  for (let i = 0; i < indices.length; i += 3) {
    const id = entityIds[indices[i]] ?? mesh.expressId;
    if (isVisibleOwner(id) && overrides.has(id)) { anyOverride = true; break; }
    if (i % 24_576 === 24_573) yield;
  }
  if (!anyOverride) {
    const filtered = yield* visibleMergedMesh(mesh, visibility);
    return filtered ? [filtered] : [];
  }

  const buckets = new Map<string, { color: [number, number, number, number]; tris: number[] }>();
  const defaultKey = colorBucketKey(mesh.color);
  for (let i = 0; i < indices.length; i += 3) {
    const id = entityIds[indices[i]] ?? mesh.expressId;
    if (isVisibleOwner(id)) {
      const ov = overrides.get(id);
      const key = ov ? colorBucketKey(ov) : defaultKey;
      let bucket = buckets.get(key);
      if (!bucket) {
        const c = ov ?? mesh.color;
        bucket = { color: [c[0], c[1], c[2], c[3]], tris: [] };
        buckets.set(key, bucket);
      }
      bucket.tris.push(indices[i], indices[i + 1], indices[i + 2]);
    }
    if (i % 24_576 === 24_573) yield;
  }

  const out: MeshData[] = [];
  const remap = new Map<number, number>();
  for (const { color, tris } of buckets.values()) {
    remap.clear();
    const positions = new Float32Array(Math.min(mesh.positions.length, tris.length * 3));
    const normals = new Float32Array(positions.length);
    const filtered = new Uint32Array(tris.length);
    const filteredOwners = new Uint32Array(positions.length / 3);
    let vertices = 0;
    for (let k = 0; k < tris.length; k++) {
      const v = tris[k];
      let local = remap.get(v);
      if (local === undefined) {
        const source = v * 3;
        const target = vertices * 3;
        positions[target] = mesh.positions[source];
        positions[target + 1] = mesh.positions[source + 1];
        positions[target + 2] = mesh.positions[source + 2];
        normals[target] = mesh.normals[source];
        normals[target + 1] = mesh.normals[source + 1];
        normals[target + 2] = mesh.normals[source + 2];
        filteredOwners[vertices] = entityIds[v];
        local = vertices++;
        remap.set(v, local);
      }
      filtered[k] = local;
      if (k % 8192 === 8191) yield;
    }
    out.push({
      ...mesh,
      color,
      entityIds: filteredOwners.subarray(0, vertices),
      positions: positions.subarray(0, vertices * 3),
      normals: normals.subarray(0, vertices * 3),
      indices: filtered,
    });
    yield;
  }
  return out;
}
