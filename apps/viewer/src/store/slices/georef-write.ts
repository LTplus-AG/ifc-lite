/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractGeoreferencingOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { declaresOnlyCrsInSets, georefCompletion, type GeorefCompletion } from '@/lib/geo/complete-position.js';
import { followMapUnit, stateMapUnit } from '@/lib/geo/map-unit-change.js';
import { applyMapConversionOrigin, readMapConversionOrigin, type MapConversionField, type MapConversionOrigin } from './georef-explicit-notes.js';
import type { GeorefMutationData, MutationSlice } from './mutationSlice.types.js';

type Written = GeorefCompletion & { oldValue?: string | number; origin?: MapConversionOrigin | 'preserve' };

/** Complete the edit before recording it, so undo and redo include the unit, position and Scale together (#14602). */
export function prepareGeorefWrite(
  store: IfcDataStore | null | undefined,
  view: { isDeleted(id: number): boolean } | undefined,
  previous: GeorefMutationData,
  entity: Written['entity'],
  fields: Parameters<MutationSlice['setGeorefFields']>[2],
  keepPlace: boolean,
) {
  const file = store ? extractGeoreferencingOnDemand(store) : null;
  // On initial join the room snapshot is already in the store, before any live edits arrive.
  // Keep its placement and calculated Scale together, just as the live mirror does.
  const before = { ...previous };
  if (file?.mapConversion && 'implicitScale' in file && file.implicitScale === true && before.mapConversion?.scale === undefined) {
    before.mapConversion = { ...file.mapConversion, ...before.mapConversion };
    applyMapConversionOrigin(before, 'scale', 'implicit');
  }
  const pending = { ...before };
  const written: Written[] = [];
  const prior = (item: GeorefCompletion) =>
    (before[item.entity] as Record<string, string | number | undefined> | undefined)?.[item.field];
  function write(item: Written) {
    pending[item.entity] = { ...pending[item.entity], [item.field]: item.value };
    written.push(item);
  }
  for (const field of fields) {
    write({ entity, ...field, origin: field.explicit === false ? 'preserve' : 'explicit' });
  }
  function fill(items: readonly GeorefCompletion[]) {
    for (const item of items) {
      const explicit = item.entity === 'mapConversion'
        && readMapConversionOrigin(before, item.field as MapConversionField) === 'explicit'
        // A Scale of 1 also reads as "unset" (#595), so one computed from a typed Scale must stay known as computed.
        && !(item.field === 'scale' && Math.abs(Number(item.value) - 1) <= 1e-9);
      write({ ...item, oldValue: prior(item), origin: item.fromFile ? 'preserve' : (explicit ? 'explicit' : 'implicit') });
    }
  }
  // Convert first. Otherwise a carried position could replace the newly converted values.
  if (entity === 'projectedCRS' && fields.some(({ field }) => field === 'mapUnit')) {
    fill(followMapUnit(store, before, pending, {
      keepPlace, scaleFilled: readMapConversionOrigin(before, 'scale') === 'implicit',
    }));
  } else if (entity === 'mapConversion') {
    fill(stateMapUnit(store, before, pending, fields.map(({ field }) => field)));
  }
  fill(georefCompletion(store, pending, view));

  const fromSets = file?.source === 'ePSetMapConversion' || file?.source === 'siteLocation' || declaresOnlyCrsInSets(store, file);
  return {
    written, nextModelMuts: pending,
    // An unresolved unit's display label is not the file's unit. Undo must leave the original STEP reference alone.
    clearOnUndo: (item: Written) => prior(item) === undefined && (fromSets
      || (item.entity === 'projectedCRS' && item.field === 'mapUnit' && file?.projectedCRS?.mapUnitResolved === false)),
  };
}
