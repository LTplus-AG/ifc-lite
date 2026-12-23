/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { authoredText } from '@/utils/spatialHierarchy';

/** Live entity `Name` across parsed columns and mutation overlay (positional slot 2). */
export function effectiveTreeEntityName(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  expressId: number,
  fallback = `#${expressId}`,
): string {
  const authoredName = view?.getNewEntity(expressId)?.attributes[2] ?? store.entities.getName(expressId);
  const editedName = view?.getAttributeMutationsForEntity(expressId)
    .find((mutation) => mutation.name === 'Name')?.value;
  const positionalName = view?.getPositionalMutationsForEntity(expressId)?.get(2);
  const effectiveName = authoredText(positionalName !== undefined ? positionalName
    : editedName !== undefined ? editedName : authoredName);
  return typeof effectiveName === 'string' && effectiveName.length > 0
    ? effectiveName : fallback;
}
