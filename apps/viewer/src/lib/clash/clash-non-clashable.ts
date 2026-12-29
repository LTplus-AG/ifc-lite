/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getInheritanceChainAcrossSchemas, isIfcTypeLikeEntity } from '@ifc-lite/parser';

const NON_CLASHABLE_TAGS: ReadonlySet<string> = new Set([
  'IfcVirtualElement', 'IfcGrid', 'IfcGridAxis', 'IfcAnnotation',
  'IfcMaterial', 'IfcMaterialConstituent', 'IfcMaterialLayer',
]);
const nonClashableCache = new Map<string, boolean>();

/** Whether elements of this IFC class are left out of a clash run. */
export function isNonClashableTag(tag: string): boolean {
  const cached = nonClashableCache.get(tag);
  if (cached !== undefined) return cached;
  let skip = NON_CLASHABLE_TAGS.has(tag) || isIfcTypeLikeEntity(tag.toUpperCase());
  if (!skip) {
    const chain = getInheritanceChainAcrossSchemas(tag);
    skip = chain.includes('IfcFeatureElementSubtraction')
      || chain.includes('IfcSpatialElement')
      || chain.includes('IfcSpatialStructureElement');
  }
  nonClashableCache.set(tag, skip);
  return skip;
}
