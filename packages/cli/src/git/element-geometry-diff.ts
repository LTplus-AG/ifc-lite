/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry/placement diff helpers for `ifc-lite git-diff`:
 * - STEP canonical placement/representation fallback hashing when WASM mesh
 *   hashing is unavailable.
 * - Human-readable displacement / reshape / volume summaries from AABBs.
 */

import type { DiffEntry, EntityAabb, EntityFingerprint } from '@ifc-lite/diff';
import type { ParsedStep } from '@ifc-lite/export';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import type { DiffRef } from '../commands/diff-engine.js';
import { canonicalSubgraphHash, parseStepRecordSlots, slotRefId } from './step-graph.js';

export interface GeometryDiffDetail {
  readonly status: 'added' | 'removed' | 'moved' | 'reshaped' | 'changed';
  readonly summary: string;
  readonly displacement?: readonly [number, number, number];
  readonly volumeFrom?: number;
  readonly volumeTo?: number;
}

/**
 * Fallback geometry/placement fingerprinting straight from the parsed STEP
 * records when the WASM mesh runtime is unavailable or disabled.
 *
 * Canonicalizes each entity's `ObjectPlacement` and `Representation` subgraphs
 * independently of STEP `#id` numbering, stopping at other entities' placement
 * anchors so renumbering or moving a parent storey does not create false diffs.
 */
export function attachStepGeometryFallback(
  fingerprints: readonly EntityFingerprint<DiffRef>[],
  parsed: ParsedStep,
  styledIndex: ReadonlyMap<number, readonly number[]>,
): void {
  const placementAnchors = new Map<number, string>();
  const entitySlots = new Map<number, { placementId: number | null; representationId: number | null }>();

  for (const fp of fingerprints) {
    const record = parsed.instances.get(fp.ref);
    if (!record) continue;
    const attrNames = getAttributeNamesAcrossSchemas(fp.ifcType);
    const slots = parseStepRecordSlots(record);
    const placementIdx = attrNames.indexOf('ObjectPlacement');
    const repIdx = attrNames.indexOf('Representation');
    const placementId = placementIdx >= 0 && placementIdx < slots.length ? slotRefId(slots[placementIdx]) : null;
    const representationId = repIdx >= 0 && repIdx < slots.length ? slotRefId(slots[repIdx]) : null;
    entitySlots.set(fp.ref, { placementId, representationId });
    placementAnchors.set(fp.ref, `entity:${fp.key}`);
    if (placementId !== null) placementAnchors.set(placementId, `placement:${fp.key}`);
  }

  for (const fp of fingerprints) {
    // Clear any partial WASM fields so STEP canonical hashes are never mixed with partial mesh state.
    fp.geometryHash = undefined;
    fp.aabb = undefined;
    fp.volume = undefined;
    const refs = entitySlots.get(fp.ref);
    if (!refs) continue;
    const roots: number[] = [];
    if (refs.placementId !== null && parsed.instances.has(refs.placementId)) roots.push(refs.placementId);
    if (refs.representationId !== null && parsed.instances.has(refs.representationId)) roots.push(refs.representationId);
    if (roots.length === 0) continue;
    fp.geometryHash = canonicalSubgraphHash(roots, parsed, placementAnchors, styledIndex);
  }
}

/** Convert a viewer Y-up AABB center (`aabb_zup_to_yup`: x, z, -y) back to IFC Z-up (x, y, z). */
function aabbCenterIfcZup(box: EntityAabb): readonly [number, number, number] {
  return [
    (box.min[0] + box.max[0]) / 2,
    -((box.min[2] + box.max[2]) / 2),
    (box.min[1] + box.max[1]) / 2,
  ];
}

function aabbSizeIfcZup(box: EntityAabb): readonly [number, number, number] {
  return [
    box.max[0] - box.min[0],
    box.max[2] - box.min[2],
    box.max[1] - box.min[1],
  ];
}

function roundMm(value: number): number {
  if (!Number.isFinite(value)) return value;
  const rounded = Math.round(value * 1e3) / 1e3;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Describe a geometry change on a modified `DiffEntry` using AABB/volume when available. */
export function describeGeometryDiff(entry: DiffEntry<DiffRef>): GeometryDiffDetail | undefined {
  if (!entry.changeKinds.includes('geometry')) return undefined;
  const baseGeom = entry.base?.geometryHash;
  const headGeom = entry.head?.geometryHash;
  if (baseGeom === undefined && headGeom !== undefined) {
    return { status: 'added', summary: 'geometry added' };
  }
  if (baseGeom !== undefined && headGeom === undefined) {
    return { status: 'removed', summary: 'geometry removed' };
  }

  const baseBox = entry.base?.aabb;
  const headBox = entry.head?.aabb;
  const volumeFrom = entry.base?.volume;
  const volumeTo = entry.head?.volume;
  if (baseBox && headBox) {
    const c1 = aabbCenterIfcZup(baseBox);
    const c2 = aabbCenterIfcZup(headBox);
    const s1 = aabbSizeIfcZup(baseBox);
    const s2 = aabbSizeIfcZup(headBox);
    const dx = roundMm(c2[0] - c1[0]);
    const dy = roundMm(c2[1] - c1[1]);
    const dz = roundMm(c2[2] - c1[2]);
    const sizeDelta = Math.max(
      Math.abs(s2[0] - s1[0]),
      Math.abs(s2[1] - s1[1]),
      Math.abs(s2[2] - s1[2]),
    );
    const moved = Math.hypot(dx, dy, dz) > 1e-3;
    const reshaped = sizeDelta > 1e-3 || (
      volumeFrom !== undefined && volumeTo !== undefined && Math.abs(volumeTo - volumeFrom) > 1e-4
    );
    const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(3)}`;
    if (moved && !reshaped) {
      return {
        status: 'moved',
        summary: `moved (dx=${fmt(dx)}m, dy=${fmt(dy)}m, dz=${fmt(dz)}m)`,
        displacement: [dx, dy, dz],
        volumeFrom,
        volumeTo,
      };
    }
    if (reshaped) {
      const volText = volumeFrom !== undefined && volumeTo !== undefined
        ? ` (volume ${volumeFrom.toFixed(3)} -> ${volumeTo.toFixed(3)} m3)`
        : '';
      return {
        status: 'reshaped',
        summary: `reshaped${volText}`,
        displacement: moved ? [dx, dy, dz] : undefined,
        volumeFrom,
        volumeTo,
      };
    }
  }
  return { status: 'changed', summary: 'placement or representation changed', volumeFrom, volumeTo };
}
