/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { FeatureMesh, PrimitiveGroup } from './features.js';

export interface SurfaceMembership {
  propertyTable: number;
  featureId: number;
  class: string;
  attributes: Record<string, unknown>;
  /** Ranges in the grouped feature, preserving every source surface. */
  groups: PrimitiveGroup[];
}
/** Group only on a source-declared identity property; no spatial deduplication or cross-content geometry fusion. */
export function groupMetadataFeatures(features: FeatureMesh[], identityProperty: string | undefined): FeatureMesh[] {
  if (!identityProperty) return features;
  const groups = new Map<string, FeatureMesh[]>();
  const loose: FeatureMesh[] = [];
  for (const feature of features) {
    const value = Object.hasOwn(feature.attributes, identityProperty) ? feature.attributes[identityProperty] : undefined;
    if (!feature.surfaces?.length || (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value)))) { loose.push(feature); continue; }
    // JSON tuple preserves prototype-looking identifiers and distinguishes numeric/string identities.
    const key = JSON.stringify([feature.surfaces[0].class, value]);
    const group = groups.get(key);
    if (group) group.push(feature); else groups.set(key, [feature]);
  }
  for (const members of groups.values()) {
    const first = members[0]; const value = first.attributes[identityProperty] as string | number;
    const sourceObjectIdentity = { property: identityProperty, class: first.surfaces?.[0]?.class, value };
    if (members.length === 1) { loose.push({ ...first, sourceObjectId: String(value), sourceObjectIdentity }); continue; }
    const positions = new Float64Array(members.reduce((n, m) => n + m.positions.length, 0));
    const indices = new Uint32Array(members.reduce((n, m) => n + m.indices.length, 0));
    const normals = members.every(m => m.normals) ? new Float32Array(positions.length) : undefined;
    const ranges: PrimitiveGroup[] = []; const surfaces: SurfaceMembership[] = [];
    let vertexOffset = 0; let indexOffset = 0;
    for (const member of members) {
      positions.set(member.positions, vertexOffset * 3);
      if (normals && member.normals) normals.set(member.normals, vertexOffset * 3);
      for (let i = 0; i < member.indices.length; i++) indices[indexOffset + i] = member.indices[i] + vertexOffset;
      const shift = (group: PrimitiveGroup): PrimitiveGroup => ({ ...group, start: group.start + indexOffset });
      ranges.push(...member.groups.map(shift));
      for (const surface of member.surfaces ?? []) surfaces.push({ ...surface, groups: surface.groups.map(shift) });
      vertexOffset += member.positions.length / 3; indexOffset += member.indices.length;
    }
    // Only common properties belong to the building; differing surface semantics remain on memberships.
    const attributes = Object.fromEntries(Object.entries(first.attributes).filter(([key, value]) => members.every(member => Object.hasOwn(member.attributes, key) && JSON.stringify(member.attributes[key]) === JSON.stringify(value))));
    loose.push({ ...first, featureId: null, sourceObjectId: String(value), sourceObjectIdentity, positions, normals, indices, groups: ranges, surfaces, attributes });
  }
  return loose;
}
