/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { namedEditsAfterClassChange, type MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveMetadataRecord, resolveEffectiveEntityRecord, type IfcDataStore } from '@ifc-lite/parser';

/**
 * Whether attribute `name` shows only the free text of the class choice, such as the `ObjectType` of a wall made an
 * `IfcRoof` with `Mansard` (#15380), and then what the element itself has there: null when unset. The text is no edit,
 * so undo must not write it as one. It would stay in the file when the class change is undone too.
 */
export function classLabelPrior(
  view: MutablePropertyView, store: IfcDataStore | null | undefined, id: number, name: string,
): { own: string | null } | null {
  const target = view.getEntityTypeMutation?.(id);
  if (!target?.predefinedType || name === 'PredefinedType') return null;
  const named = view.getAttributeMutationsForEntity(id), schema = store?.schemaVersion;
  const has = (rows: ReadonlyArray<{ name: string }>): boolean => rows.some(row => row.name === name);
  if (has(named) || !has(namedEditsAfterClassChange(named, target, schema))) return null;
  const created = view.getNewEntity(id);
  const record = created ? resolveEffectiveEntityRecord(created, { named: [], positional: [] }, schema)
    : store ? effectiveMetadataRecord(store, id) : null;
  const own = record?.attributes[record.names.indexOf(name)];
  return { own: typeof own === 'string' && !(created && own === '$') ? own : null };
}
