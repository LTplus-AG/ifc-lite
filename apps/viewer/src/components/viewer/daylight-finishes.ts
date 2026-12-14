/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { yieldToTimer } from '@ifc-lite/data';
import { resolveEntityPredefinedType } from '@ifc-lite/rules';
import { createPhotorealPresetLookup } from '@/lib/photoreal/photoreal-viewer-lookups.js';
import { viewerEntityStore } from './walk/walkEntityType.js';

/** Sorted pairs of full federation ID and surface class, shared with daylight.wgsl. */
export async function daylightFinishes(ids: Iterable<number>, signal: AbortSignal) {
  const lookup = createPhotorealPresetLookup();
  const entries: number[] = [];
  let start = performance.now();
  for (const id of Array.from(ids).sort((a,b) => a-b)) {
    if (performance.now() - start > 6) {
      await yieldToTimer();
      signal.throwIfAborted();
      start = performance.now();
    }
    const owner = viewerEntityStore(id);
    if (!owner) continue;
    const { dataStore, expressId } = owner;
    const type = dataStore.entities.getTypeName(expressId);
    const roof = type === 'IfcRoof' || (type === 'IfcSlab' &&
      (dataStore.entities.getPredefinedType?.(expressId) || resolveEntityPredefinedType(dataStore, expressId)) === 'ROOF');
    const preset = lookup({ expressId: id });
    let finish = 0;
    if (preset === 'timber') finish = 3;
    else if (preset === 'brick') finish = 4;
    else if (preset === 'concrete') finish = 5;
    else if (!preset && roof) finish = 1;
    else if (!preset && type === 'IfcSite') finish = 2;
    if (finish) entries.push(id, finish);
  }
  return Uint32Array.from(entries);
}
