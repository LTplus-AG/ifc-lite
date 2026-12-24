/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The storey lifts of a model's released ordinary shapes, for readers that know a shape by its record only (#14942).
 * Kept until the lifts, the records or the released shapes change: the raycast asks on every pointer move.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import type { ReleasedEntityBounds } from './released-geometry-metadata';
import { releasedGeometryMetadataVersion } from './released-geometry-metadata';
import { liftSinceStored, type AppliedLifts } from './moved-shapes';
import type { BackingDirectory } from './backing-directory';

export interface FlatLifts {
  /** How far the shape of record `index` stands above its record now, in metres. */
  at(index: number): number;
  /** Every such distance that occurs. */
  readonly values: ReadonlySet<number>;
}

interface Kept { applied: unknown; models: unknown; version: number; count: number; lifts: FlatLifts }
const kept = new WeakMap<readonly MeshData[], Kept>();

/** `members`: the model's store meshes in record order. */
export function flatLiftsOf(members: readonly MeshData[], state: AppliedLifts): FlatLifts {
  const version = releasedGeometryMetadataVersion(), { models, appliedEntityLevelOffsets: applied } = state;
  const last = kept.get(members);
  if (last && last.applied === applied && last.models === models && last.version === version && last.count === members.length) return last.lifts;
  const values = new Set<number>(), lifted = new Map<number, number>();
  members.forEach((mesh, index) => {
    const dy = isReleasedMesh(mesh) ? liftSinceStored(mesh, state) : 0;
    values.add(dy);
    if (dy !== 0) lifted.set(index, dy);
  });
  const lifts: FlatLifts = { values, at: (index) => lifted.get(index) ?? 0 };
  kept.set(members, { applied, models, version, count: members.length, lifts });
  return lifts;
}

/** The box of an entity's released shapes where they stand now. */
export function liftedBounds(
  directory: BackingDirectory | undefined, members: readonly MeshData[] | undefined, id: number, state: AppliedLifts,
): ReleasedEntityBounds | undefined {
  const box = directory?.summary(id)?.bounds;
  const own = box && members?.find((mesh) => mesh.expressId === id);
  const dy = own && isReleasedMesh(own) ? liftSinceStored(own, state) : 0;
  return box && dy !== 0 ? { min: [box.min[0], box.min[1] + dy, box.min[2]], max: [box.max[0], box.max[1] + dy, box.max[2]] } : box;
}
