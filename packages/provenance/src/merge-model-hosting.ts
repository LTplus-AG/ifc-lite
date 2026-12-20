/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityState, ModelState } from './merge-model.js';
import type { GeometryMeshPayload } from './node-hash.js';
import { aabbFromMesh, unionAabb, type Aabb } from './footprint.js';

/** Thrown when an op cannot be applied to the given state (missing target,
 *  duplicate id). During auto-merge of a predicate-approved pair this must
 *  never fire -- if it does, the merge was unsound and the battery counts it. */
export class OpApplicationError extends Error {
  readonly opId: string;
  constructor(opId: string, message: string) {
    super(`@ifc-lite/provenance: op "${opId}": ${message}`);
    this.name = 'OpApplicationError';
    this.opId = opId;
  }
}

/**
 * An op refused on SPATIAL grounds: it would have broken the host/opening
 * containment invariant. A subclass of {@link OpApplicationError} so every
 * existing caller (replay, `attemptBothOrders`, the battery) treats it as a
 * clean, typed "this op does not apply here" -- but distinguishable, because
 * a spatial rejection is the whole point of spatial-rule ablation: it is an op failing
 * because of state it does not write.
 */
export class SpatialRejectionError extends OpApplicationError {
  constructor(opId: string, message: string) {
    super(opId, message);
    this.name = 'SpatialRejectionError';
  }
}

/* ------------------------------------------------------------------ */
/* Hosting: containment, void re-cut                                     */
/* ------------------------------------------------------------------ */

/** Slack (metres) allowed on the host-containment test, so an opening that is
 *  exactly flush with a host face (the normal case for a window reveal) is
 *  contained rather than a floating-point coin flip. */
export const HOST_CONTAINMENT_TOLERANCE_M = 1e-9;

/** Floats of `positions`/`normals` that the mesh's own `indices` actually
 *  reference. Anything past this is a void marker appended by
 *  {@link recutHost} -- see {@link stripVoidMarkers}. */
function baseVertexFloatCount(mesh: GeometryMeshPayload): number {
  const indices = mesh.indices;
  // No indices means no index-referenced vertex, so there is no marker
  // boundary to infer: the whole vertex list is base geometry. (Taking the
  // maxIndex path here would return 0 and let stripVoidMarkers hand
  // aabbFromMesh an empty positions array, turning an unindexed mesh into a
  // bare throw rather than a typed OpApplicationError.)
  if (indices.length === 0) return mesh.positions.length;
  let maxIndex = -1;
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    if (v > maxIndex) maxIndex = v;
  }
  const floats = (maxIndex + 1) * 3;
  return Math.min(floats, mesh.positions.length);
}

/**
 * The uncut geometry of a (possibly re-cut) host mesh.
 *
 * A re-cut host records the voids it subtracted as extra, unindexed vertex
 * pairs appended to `positions`/`normals` (min corner, max corner of each
 * clipped void, in the mesh's local frame, ordered by opening node id). The
 * model does not tessellate the cut -- it records it -- which keeps the whole
 * thing inside the FROZEN `geometry-mesh` payload shape while still making a
 * different cut a different mesh hash. Everything past the last
 * index-referenced vertex is such a marker, so stripping is exact and
 * idempotent.
 */
export function stripVoidMarkers(mesh: GeometryMeshPayload): GeometryMeshPayload {
  const keep = baseVertexFloatCount(mesh);
  if (keep === mesh.positions.length) return mesh;
  return {
    ...mesh,
    positions: Array.from(mesh.positions).slice(0, keep),
    normals: Array.from(mesh.normals).slice(0, keep),
  };
}

/** World-space bounds of an entity's UNCUT geometry (void markers stripped),
 *  or undefined when the entity carries no geometry at all. */
export function baseAabbOfEntity(entity: EntityState): Aabb | undefined {
  const boxes: Aabb[] = [];
  for (const mesh of entity.meshes.values()) boxes.push(aabbFromMesh(stripVoidMarkers(mesh)));
  return boxes.length > 0 ? unionAabb(boxes) : undefined;
}

function aabbContains(outer: Aabb, inner: Aabb, tolerance = HOST_CONTAINMENT_TOLERANCE_M): boolean {
  for (let i = 0; i < 3; i++) {
    if (inner.min[i] < outer.min[i] - tolerance) return false;
    if (inner.max[i] > outer.max[i] + tolerance) return false;
  }
  return true;
}

/** `box` clipped to `clip`. Under `containment: 'enforced'` the two always
 *  overlap (the invariant guarantees it) and the result is `box` itself; under
 *  `containment: 'off'` an opening may sit partly or wholly outside its host,
 *  so an axis can clip empty -- collapsed to a degenerate (zero-width) extent
 *  rather than an inverted box, which keeps the marker a deterministic
 *  function of the two inputs. */
function clipAabb(box: Aabb, clip: Aabb): Aabb {
  const min: [number, number, number] = [0, 0, 0];
  const max: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    min[i] = Math.max(box.min[i], clip.min[i]);
    max[i] = Math.min(box.max[i], clip.max[i]);
    if (max[i] < min[i]) max[i] = min[i];
  }
  return { min, max };
}

/** Every entity hosted in `hostEntityId`, sorted by node id (determinism:
 *  the re-cut record's order must not depend on Map insertion order). */
export function hostedOpenings(state: ModelState, hostEntityId: string): [string, EntityState][] {
  const found: [string, EntityState][] = [];
  for (const [id, entity] of state.entities) {
    if (entity.hostId === hostEntityId) found.push([id, entity]);
  }
  found.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return found;
}

/**
 * Re-cut a host: rewrite every one of its meshes as `uncut geometry` + the
 * void markers for `openings` (each opening's bounds clipped to the host's,
 * expressed in that mesh's local frame). Idempotent -- the previous cut is
 * stripped first -- and a pure function of (host geometry, opening geometry),
 * which is exactly why the ORDER in which a host edit and an opening edit are
 * applied is observable.
 */
export function recutHost(host: EntityState, openings: readonly [string, EntityState][]): void {
  const stripped = new Map<string, GeometryMeshPayload>();
  for (const [id, mesh] of host.meshes) stripped.set(id, stripVoidMarkers(mesh));
  if (stripped.size === 0) return;
  const hostBox = unionAabb([...stripped.values()].map(aabbFromMesh));

  const markers: number[] = [];
  for (const [, opening] of openings) {
    const box = baseAabbOfEntity(opening);
    if (!box) continue;
    const cut = clipAabb(box, hostBox);
    markers.push(cut.min[0], cut.min[1], cut.min[2], cut.max[0], cut.max[1], cut.max[2]);
  }

  for (const [meshId, base] of stripped) {
    if (markers.length === 0) {
      host.meshes.set(meshId, base);
      continue;
    }
    const origin = base.origin;
    const local = markers.map((value, i) => value - origin[i % 3]);
    host.meshes.set(meshId, {
      ...base,
      positions: [...Array.from(base.positions), ...local],
      normals: [...Array.from(base.normals), ...local.map(() => 0)],
    });
  }
}

/** True when any of `entity`'s meshes carries a void marker appended by
 *  {@link recutHost} (i.e. a stored cut). */
function hasStoredCut(entity: EntityState): boolean {
  for (const mesh of entity.meshes.values()) {
    if (baseVertexFloatCount(mesh) !== mesh.positions.length) return true;
  }
  return false;
}

/**
 * Re-materialize EVERY host's cut from the current state -- the `'derived'`
 * cut semantics (`CutSemantics`). Called after each op, so the stored
 * bytes are always `cut(host_now, openings_now)` and never a stale record.
 *
 * Equivalent to deriving the cut at read time (the shipping pipeline's
 * behaviour: uncut `Body` in the file, subtraction at load), and equivalent to
 * eager re-cutting, since all three make the cut a pure function of the
 * current logical state. Idempotent -- {@link recutHost} strips the previous
 * cut first -- so applying it after every op is safe and order-independent.
 */
export function deriveAllCuts(state: ModelState): void {
  const openingsByHost = new Map<string, [string, EntityState][]>();
  for (const [id, entity] of state.entities) {
    if (entity.hostId === undefined) continue;
    let list = openingsByHost.get(entity.hostId);
    if (!list) {
      list = [];
      openingsByHost.set(entity.hostId, list);
    }
    list.push([id, entity]);
  }
  for (const list of openingsByHost.values()) {
    list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
  for (const [id, entity] of state.entities) {
    if (entity.hostId !== undefined) continue;
    const openings = openingsByHost.get(id);
    // Nothing to cut and nothing stale to strip: leave the mesh objects
    // untouched so identity-comparisons upstream stay meaningful.
    if (!openings && !hasStoredCut(entity)) continue;
    recutHost(entity, openings ?? []);
  }
}

/** Throw unless every opening hosted in `hostEntityId` is inside the host's
 *  (uncut) bounds. The host's read set: an edit to ANY of these openings can
 *  flip this verdict, which is what makes host and opening edits fail to
 *  commute.
 *
 *  Geometry-less openings are unconstrained, exactly as in
 *  {@link assertInsideHost} -- and, for the same reason, as in
 *  {@link recutHost}, which skips them because they subtract nothing. The
 *  boxes are therefore resolved BEFORE the host's geometry is demanded: a host
 *  that carries only geometry-less openings has nothing to contain, and must
 *  not be rejected here when the opening-side entry point would accept it. */
export function assertOpeningsContained(
  opId: string,
  hostEntityId: string,
  host: EntityState,
  openings: readonly [string, EntityState][],
): void {
  const boxed: [string, Aabb][] = [];
  for (const [openingId, opening] of openings) {
    const box = baseAabbOfEntity(opening);
    if (box) boxed.push([openingId, box]);
  }
  if (boxed.length === 0) return;
  const hostBox = baseAabbOfEntity(host);
  if (!hostBox) {
    throw new SpatialRejectionError(opId, `host "${hostEntityId}" has no geometry but hosts ${boxed.length} opening(s) with geometry`);
  }
  for (const [openingId, box] of boxed) {
    if (!aabbContains(hostBox, box)) {
      throw new SpatialRejectionError(
        opId,
        `opening "${openingId}" would fall outside its host "${hostEntityId}" (hosted openings must stay inside the host)`,
      );
    }
  }
}

/** Throw unless `opening` is inside its host's (uncut) bounds. The opening's
 *  read set: an edit to the HOST can flip this verdict. */
export function assertInsideHost(state: ModelState, opId: string, openingId: string, opening: EntityState): void {
  const hostId = opening.hostId;
  if (hostId === undefined) return;
  const host = state.entities.get(hostId);
  if (!host) {
    throw new SpatialRejectionError(opId, `opening "${openingId}" references host "${hostId}", which does not exist`);
  }
  const box = baseAabbOfEntity(opening);
  if (!box) return;
  const hostBox = baseAabbOfEntity(host);
  if (!hostBox) {
    throw new SpatialRejectionError(opId, `host "${hostId}" of opening "${openingId}" has no geometry`);
  }
  if (!aabbContains(hostBox, box)) {
    throw new SpatialRejectionError(
      opId,
      `opening "${openingId}" would fall outside its host "${hostId}" (hosted openings must stay inside the host)`,
    );
  }
}

export function findMeshOwner(state: ModelState, meshNodeId: string): [string, EntityState] | undefined {
  for (const [id, entity] of state.entities) {
    if (entity.meshes.has(meshNodeId)) return [id, entity];
  }
  return undefined;
}
