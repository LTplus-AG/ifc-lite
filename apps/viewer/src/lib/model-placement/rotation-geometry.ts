/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Baking a whole-model yaw into a model's geometry.
 *
 * WHY THE VERTICES AND NOT A TRANSFORM. `ModelTranslations` deliberately never
 * touches vertex data — it moves double-precision origins and draw offsets and
 * leaves the buffers shared and immutable, which is exactly why a *translation*
 * can be previewed at pointer speed. A rotation cannot ride that: the batch,
 * released-bounds, BVH, spatial-index, selection-bounds, export, symbol,
 * drawing and scan paths each re-derive world space by ADDING an offset, so an
 * affine placement would have to be taught to every one of them separately, and
 * each is somewhere the rotation could be silently dropped. Re-baking the
 * geometry leaves one path — the vertices — so nothing downstream can disagree
 * with it. The caller pays for that with a re-bake and a GPU re-upload per
 * angle change, exactly as `realignFederation` already does.
 *
 * ABSOLUTE, NEVER INCREMENTAL. Every bake restores the pristine baseline first
 * and then applies the placement's absolute angle, so re-editing the angle
 * cannot compound and a zero angle restores the original bytes rather than
 * approximating them by rotating back.
 */

import type { EntityWorldAabb, MeshData } from '@ifc-lite/geometry';
import { movingMeshes, restore, type Geometry, type RotationBaseline } from './rotation-baseline.js';
import { isZeroRotation, type ModelRotation } from './rotation.js';
import { toRenderTranslation } from './translation.js';
import { replacePositions } from '../held-lift.js';
import { totalYupOffset } from '../geo/coordinate-frame.js';

/** Renderer-frame yaw: x' = px + dx·cos + dz·sin, z' = pz − dx·sin + dz·cos.
 * Lifted from `Scene.rotateMeshesForEntity` rather than re-derived, so the
 * whole-model and per-entity yaws cannot end up with opposite signs. */
interface Yaw { cos: number; sin: number; px: number; pz: number }

function rotatedBox(box: EntityWorldAabb, yaw: Yaw): EntityWorldAabb {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  // All eight corners, re-derived. Translating min/max is only valid for a pure
  // offset; under a rotation the extreme corners are not the same corners.
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        const dx = x - yaw.px, dz = z - yaw.pz;
        const corner: [number, number, number] = [
          yaw.px + dx * yaw.cos + dz * yaw.sin, y, yaw.pz - dx * yaw.sin + dz * yaw.cos];
        for (let axis = 0; axis < 3; axis += 1) {
          min[axis] = Math.min(min[axis], corner[axis]);
          max[axis] = Math.max(max[axis], corner[axis]);
        }
      }
    }
  }
  return { min, max };
}

/** `Rp · M` for a row-major Y-up 4×4: the linear block picks up the yaw and the
 * translation column is rotated as a point about the pivot. */
function rotatedLocalToWorld(matrix: number[], yaw: Yaw): number[] {
  const next = [...matrix];
  for (let column = 0; column < 3; column += 1) {
    const row0 = matrix[column], row2 = matrix[8 + column];
    next[column] = row0 * yaw.cos + row2 * yaw.sin;
    next[8 + column] = -row0 * yaw.sin + row2 * yaw.cos;
  }
  const dx = matrix[3] - yaw.px, dz = matrix[11] - yaw.pz;
  next[3] = yaw.px + dx * yaw.cos + dz * yaw.sin;
  next[11] = yaw.pz - dx * yaw.sin + dz * yaw.cos;
  return next;
}

/**
 * The same yaw with its pivot moved into the frame the WORLD BOXES live in.
 * `geometryAabb` and the instanced boxes are absolute: the RTC offset and the
 * origin shift are folded into them (see `EntityWorldAabb`), while positions,
 * origins and the pivot are render-frame. Turning an absolute box about a
 * render-frame pivot swings it about a point displaced by that offset, which
 * on a georeferenced model is kilometres from the vertices it describes.
 */
function worldBoxYaw(yaw: Yaw, offset: { x: number; z: number }): Yaw {
  return { ...yaw, px: yaw.px + offset.x, pz: yaw.pz + offset.z };
}

/** Grow render-frame `bounds` by an absolute world box, taken back out of the
 * absolute frame by `offset`. */
function growByWorldBox(bounds: { min: number[]; max: number[] }, box: EntityWorldAabb, offset: { x: number; y: number; z: number }): void {
  const o = [offset.x, offset.y, offset.z];
  for (let axis = 0; axis < 3; axis += 1) {
    const lo = box.min[axis] - o[axis], hi = box.max[axis] - o[axis];
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
  }
  for (let axis = 0; axis < 3; axis += 1) {
    bounds.min[axis] = Math.min(bounds.min[axis], box.min[axis] - o[axis]);
    bounds.max[axis] = Math.max(bounds.max[axis], box.max[axis] - o[axis]);
  }
}

/**
 * Horizontal stored-coordinate magnitude past which a bake moves a mesh's
 * horizontal centre out of its f32 `positions` and into its f64 `origin`. The
 * same 1 km as the Rust `LARGE_COORD_THRESHOLD_METERS` past which the IFC
 * load applies an RTC shift; below it one f32 step is at most about 0.06 mm.
 */
const FAR_POSITION_M = 1000;

/** Horizontal bounds centre of `positions`, or null when every finite x and z
 * stays within {@link FAR_POSITION_M} and the stored values are fine as they are. */
function farHorizontalCentre(positions: Float32Array): [number, number] | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return null;
  if (Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minZ), Math.abs(maxZ)) <= FAR_POSITION_M) return null;
  return [(minX + maxX) / 2, (minZ + maxZ) / 2];
}

function rotateMesh(mesh: MeshData, yaw: Yaw, boxYaw: Yaw, bounds: { min: number[]; max: number[] }): void {
  const origin = mesh.origin;
  const positions = mesh.positions;
  // Rewriting a vertex rounds it to f32 at its own magnitude. Far from the
  // render-frame zero that step is centimetres (about 3 cm at 500 km), and each
  // turned corner rounds a different way, so the element comes back distorted
  // and a thin one can collapse. A mesh whose stored x or z is that large (no `origin`, as
  // IFCX and other absolute-coordinate loads arrive, or an origin that does
  // not carry the distance) first has its horizontal centre moved into the f64
  // origin; the vertices then turn as small vectors. `restore` deletes an
  // origin the pristine mesh did not have, so a zero angle still writes back
  // the original bytes.
  const centre = farHorizontalCentre(positions);
  const framed = origin !== undefined || centre !== null;
  const cx = centre ? centre[0] : 0, cz = centre ? centre[1] : 0;
  // With a per-element local frame the ORIGIN carries the pivot and the vertices
  // rotate about zero as plain vectors. Folding the pivot into the local frame
  // instead (what the per-entity path does) would write pivot-sized values into
  // f32 vertex coordinates — fine for one element, ruinous for a whole model at
  // georeferenced distance, which is the case this feature exists for.
  let ox = 0, oz = 0;
  const oy = origin ? origin[1] : 0;
  if (framed) {
    const dx = (origin ? origin[0] : 0) + cx - yaw.px, dz = (origin ? origin[2] : 0) + cz - yaw.pz;
    ox = yaw.px + dx * yaw.cos + dz * yaw.sin;
    oz = yaw.pz - dx * yaw.sin + dz * yaw.cos;
    mesh.origin = [ox, oy, oz];
  }
  // Without a frame the positions are absolute world coords, so they rotate
  // about the pivot themselves; with one, about the frame's (re-centred) zero.
  const px = framed ? cx : yaw.px, pz = framed ? cz : yaw.pz;
  const qx = framed ? 0 : yaw.px, qz = framed ? 0 : yaw.pz;
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i] - px, dz = positions[i + 2] - pz;
    positions[i] = qx + dx * yaw.cos + dz * yaw.sin;
    positions[i + 2] = qz - dx * yaw.sin + dz * yaw.cos;
    // Measure the WORLD box from the stored f32, so it bounds the geometry as
    // it now exists rather than the arithmetic that produced it.
    const wx = positions[i] + ox, wy = positions[i + 1] + oy, wz = positions[i + 2] + oz;
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) continue;
    bounds.min[0] = Math.min(bounds.min[0], wx); bounds.max[0] = Math.max(bounds.max[0], wx);
    bounds.min[1] = Math.min(bounds.min[1], wy); bounds.max[1] = Math.max(bounds.max[1], wy);
    bounds.min[2] = Math.min(bounds.min[2], wz); bounds.max[2] = Math.max(bounds.max[2], wz);
  }
  const normals = mesh.normals;
  // An unrotated normal set lights the model from the wrong side.
  if (normals) {
    for (let i = 0; i < normals.length; i += 3) {
      const nx = normals[i], nz = normals[i + 2];
      normals[i] = nx * yaw.cos + nz * yaw.sin;
      normals[i + 2] = -nx * yaw.sin + nz * yaw.cos;
    }
  }
  if (mesh.geometryAabb) mesh.geometryAabb = rotatedBox(mesh.geometryAabb, boxYaw);
  if (mesh.localToWorld && mesh.localToWorld.length >= 12) {
    mesh.localToWorld = rotatedLocalToWorld(mesh.localToWorld, yaw);
  }
}

/** Remember how `geometry` stands, for {@link applyModelRotation} to be undone. A turn writes into new arrays only, so undoing it needs no memory for vertices (#14787). */
export function standing(geometry: Geometry, baseline: RotationBaseline): () => void {
  const { coordinateInfo, instancedGeometryAabbs } = geometry, { bakedInstanced } = baseline;
  const meshes = movingMeshes(geometry).map((mesh) => {
    const { positions, normals, origin, localToWorld, geometryAabb } = mesh;
    return { mesh, positions, normals, origin, localToWorld, geometryAabb };
  });
  return () => {
    for (const { mesh, positions, normals, origin, localToWorld, geometryAabb } of meshes) {
      if (mesh.positions !== positions) replacePositions(mesh, positions);
      if (mesh.normals !== normals) mesh.normals = normals;
      if (origin) mesh.origin = origin; else delete mesh.origin;
      if (localToWorld) mesh.localToWorld = localToWorld; else delete mesh.localToWorld;
      if (geometryAabb) mesh.geometryAabb = geometryAabb; else delete mesh.geometryAabb;
    }
    geometry.coordinateInfo = coordinateInfo;
    geometry.instancedGeometryAabbs = instancedGeometryAabbs;
    baseline.bakedInstanced = bakedInstanced;
  };
}

/** A model's heading in the renderer's frame, as `Scene.getModelRotation` gives it. */
export interface ModelHeading { angle: number; px: number; pz: number }

/**
 * Turn `mesh`, whose arrays are the caller's own, by the heading the scene draws its model's repeated shapes at
 * (`Scene.getModelRotation`). For shapes read back from storage, which hold them as the file places them (#14908).
 */
export function turnOwnMesh(mesh: MeshData, heading: ModelHeading | null | undefined): MeshData {
  if (!heading) return mesh;
  const yaw: Yaw = { cos: Math.cos(heading.angle), sin: Math.sin(heading.angle), px: heading.px, pz: heading.pz };
  rotateMesh(mesh, yaw, yaw, { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
  return mesh;
}

/**
 * Put `geometry` in the state the placement's rotation describes: pristine
 * baseline first, then the absolute angle about the pivot.
 *
 * `rotation.pivot` is a workspace point in the model's UN-TRANSLATED frame —
 * the order of operations is rotate-about-pivot, then the placement
 * translation, which the renderer applies on top of these vertices.
 *
 * Returns true when the geometry now differs from how it arrived.
 */
export function applyModelRotation(
  geometry: Geometry, baseline: RotationBaseline, rotation: ModelRotation,
): boolean {
  restore(geometry, baseline);
  if (isZeroRotation(rotation)) {
    baseline.bakedInstanced = geometry.instancedGeometryAabbs;
    return true;
  }
  const pivot = toRenderTranslation(rotation.pivot);
  const yaw: Yaw = { cos: Math.cos(rotation.angle), sin: Math.sin(rotation.angle), px: pivot[0], pz: pivot[2] };
  const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const offset = totalYupOffset(geometry.coordinateInfo);
  const boxYaw = worldBoxYaw(yaw, offset);
  for (const mesh of movingMeshes(geometry)) {
    rotateMesh(mesh, yaw, boxYaw, bounds);
    // A mesh whose buffers a bounded-mode release freed has no vertices left to
    // measure, but its entity box still says where it is.
    if (mesh.positions.length === 0 && mesh.geometryAabb) growByWorldBox(bounds, mesh.geometryAabb, offset);
  }
  const instanced = geometry.instancedGeometryAabbs;
  if (instanced && instanced.size > 0) {
    // The instanced-only channel has no vertices on this side to measure, so
    // its boxes are corner-transformed instead.
    const next = new Map<number, EntityWorldAabb>();
    for (const [expressId, box] of instanced) {
      const rotated = rotatedBox(box, boxYaw);
      next.set(expressId, rotated);
      // These entities are drawn, so the model extent has to contain them.
      growByWorldBox(bounds, rotated, offset);
    }
    geometry.instancedGeometryAabbs = next;
  }
  baseline.bakedInstanced = geometry.instancedGeometryAabbs;
  if (Number.isFinite(bounds.min[0])) {
    geometry.coordinateInfo = { ...geometry.coordinateInfo, shiftedBounds: {
      min: { x: bounds.min[0], y: bounds.min[1], z: bounds.min[2] },
      max: { x: bounds.max[0], y: bounds.max[1], z: bounds.max[2] } } };
  }
  // `originalBounds` is deliberately left alone: it describes the source file's
  // own frame, and a workspace rotation is a viewer placement, not a re-bake of
  // the source coordinates.
  return true;
}

/** Bounding-box centre of a model's geometry in workspace engineering metres —
 * the default pivot, and the same default the per-entity `rotateEntity` uses.
 * Null when the model has no measurable bounds to centre on. */
export function modelBoundsCentre(geometry: Geometry): [number, number, number] | null {
  const box = geometry.coordinateInfo.shiftedBounds;
  if (!box) return null;
  const centre = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
  if (![centre.x, centre.y, centre.z].every((value) => Number.isFinite(value))) return null;
  // Renderer Y-up back to engineering Z-up; `fromRenderTranslation`'s inverse
  // pairing is what keeps this the same frame the panel's numbers are in.
  return [centre.x, -centre.z, centre.y];
}
