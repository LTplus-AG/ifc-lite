/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The TargetCRS side of the georeferencing phase: which CRS a map conversion the file already has converts to. */

import type { EffectiveEntityIndex } from './effective-index.js';
import type { GeorefLookupContext } from './step-georeferencing.js';

/** The effective TargetCRS reference of a map conversion, or undefined when it names none. */
export function targetCrsOf(effective: EffectiveEntityIndex, ctx: GeorefLookupContext, conversionId: number): number | undefined {
  // @raw-entity-enumeration-ok point read of one effective conversion's source record; queued edits win in effectiveAttributeRef
  const ref = ctx.dataStore.entityIndex.byId.get(conversionId);
  const source = ref ? ctx.entityExtractor?.extractEntity(ref)?.attributes?.[1] : undefined;
  return effective.effectiveAttributeRef(conversionId, 'TargetCRS', typeof source === 'number' ? source : undefined);
}
