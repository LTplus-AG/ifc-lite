/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite export <file.ifc> --format ... [options]
 *
 * Re-exports the lightweight `exportCommand` entry point alongside the
 * synchronous `resolveColumnValue` helper shared with `schedule` and tests.
 */

import { findPropertyInSets, findQuantityInSets } from '@ifc-lite/query';
import type { CliColumnBim, CliEntityLike, CliPropertyItem, CliQuantityItem } from './cli-bim-types.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

export {
  columnValueToCsv,
  exportCommand,
  exportFilePath,
  parseWhereFilter,
} from './export-command.js';

/**
 * B5: Resolve a column value from an entity, searching entity attributes,
 * property sets, AND quantity sets (by bare quantity name or QsetName.QuantityName).
 * Returns the raw value (number, boolean, string, or null) to preserve types in JSON output.
 */
export function resolveColumnValue(entity: CliEntityLike, col: string, bim: CliColumnBim): unknown {
  // Native entity attributes
  if (col === 'Name' || col === 'name') return entity.name ?? null;
  if (col === 'Type' || col === 'type') return entity.type ?? null;
  if (col === 'GlobalId' || col === 'globalId') return entity.globalId ?? null;
  if (col === 'Description' || col === 'description') return entity.description ?? null;
  if (col === 'ObjectType' || col === 'objectType') return entity.objectType ?? null;

  // Dot-separated: PsetName.PropName or QsetName.QuantityName
  const dotIdx = col.indexOf('.');
  if (dotIdx > 0) {
    const setName = col.slice(0, dotIdx);
    const valueName = col.slice(dotIdx + 1);

    // Search property sets
    const props = bim.properties(entity.ref);
    const prop = findPropertyInSets<CliPropertyItem>(props, setName, valueName);
    if (prop?.value != null) return prop.value;

    // Search quantity sets
    const qsets = bim.quantities(entity.ref);
    const qty = findQuantityInSets<CliQuantityItem>(qsets, setName, valueName);
    if (qty && Reflect.get(qty, MISSING_MEASUREMENT_SYMBOL) !== true && qty.value != null) return qty.value;
    // Opening dimensions are native IFC attributes even when the authoring
    // tool supplied no Qto set. Preserve an explicit quantity when present.
    const opening = /^Qto_(Door|Window)BaseQuantities\.(Width|Height)$/.exec(col);
    if (opening && [`Ifc${opening[1]}`, `Ifc${opening[1]}StandardCase`].includes(entity.type ?? '')) {
      const attrs = bim.attributes(entity.ref);
      return attrs.find(a => a.name === `Overall${opening[2]}`)?.value ?? null;
    }
    return null;
  }

  // B5: Bare quantity name (e.g., "GrossSideArea") — search all quantity sets
  const qsets = bim.quantities(entity.ref);
  for (const qset of qsets) {
    for (const q of qset.quantities) {
      if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true) continue;
      if (q.name === col && q.value != null) return q.value;
    }
  }

  // Also search all property sets for bare property name
  const props = bim.properties(entity.ref);
  for (const pset of props) {
    for (const p of pset.properties) {
      if (p.name === col && p.value != null) return p.value;
    }
  }

  return null;
}
