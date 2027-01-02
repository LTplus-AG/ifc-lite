/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One selected element's attributes, property sets and quantity sets as the
 * session sees them: the parsed node's values with this session's edits
 * applied through the model's mutation view. Shared by the multi-selection
 * summary (`selectionSummary.ts`) and the assistant's selection evidence, so
 * the two cannot disagree about what an element carries.
 *
 * Reads cached `EntityNode` getters per element, never a whole-model
 * re-extraction; callers bound how many elements they read.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { IfcQuery } from '@ifc-lite/query';
import { namedEditsAfterClassChange, type MutablePropertyView } from '@ifc-lite/mutations';
import { effectivePropertySets, effectiveQuantitySets } from './effectiveSets';
import { readOccurrenceQuantityResult } from './readOccurrenceQuantityResult';
import type { PropertySet, QuantitySet } from './encodingUtils';

export interface EffectiveElementData {
  /** Attribute name to value; an edited attribute replaces the parsed one. */
  attributes: Map<string, string | number | boolean>;
  psets: PropertySet[];
  qsets: QuantitySet[];
  quantityStatus: 'available' | 'unavailable';
  quantityReason: string | null;
}

export function effectiveElementData(
  expressId: number,
  query: IfcQuery | null,
  view: MutablePropertyView | null | undefined,
  /** Set false what the caller has no use for: it is not read, and comes back empty and available. */
  read: { attributes: boolean; psets: boolean; qsets: boolean } = { attributes: true, psets: true, qsets: true },
  schema?: IfcDataStore['schemaVersion'],
): EffectiveElementData {
  const node = query?.entity(expressId) ?? null;
  const attributes = new Map<string, string | number | boolean>();
  if (read.attributes) {
    for (const attr of node?.allAttributes() ?? []) attributes.set(attr.name, attr.value);
    if (view) for (const attr of namedEditsAfterClassChange(view.getAttributeMutationsForEntity(expressId), view.getEntityTypeMutation?.(expressId), schema)) attributes.set(attr.name, attr.value);
  }
  const quantities = readOccurrenceQuantityResult(() => (read.qsets ? effectiveQuantitySets(view, expressId,
    (baseId) => query?.entity(baseId).quantities() ?? []) : []));
  return {
    attributes,
    psets: read.psets ? effectivePropertySets(view, expressId, () => node?.properties() ?? []) : [],
    qsets: quantities.quantities, quantityStatus: quantities.status, quantityReason: quantities.reason,
  };
}
