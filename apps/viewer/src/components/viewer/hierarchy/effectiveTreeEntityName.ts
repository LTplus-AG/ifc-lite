/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { authoredText } from '@/utils/authoredText';

/** Live entity `Name` across parsed columns and mutation overlay (positional slot 2). */
export function effectiveTreeEntityName(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  expressId: number,
  fallback?: string,
): string {
  if (!view) {
    const parsed = store.entities.getName(expressId);
    return parsed.length > 0 ? parsed : (fallback ?? `#${expressId}`);
  }
  const created = view.getNewEntity(expressId);
  const editedName = view.getAttributeMutationsForEntity(expressId)
    .find((mutation) => mutation.name === 'Name')?.value;
  const positionalName = view.getPositionalMutationsForEntity(expressId)?.get(2);
  const raw = positionalName !== undefined ? positionalName
    : editedName !== undefined ? editedName : created?.attributes[2];
  // Parsed names are already decoded. Only a bare overlay token clears Name.
  if (raw === '$') return fallback ?? `#${expressId}`;
  const effectiveName = raw === undefined && !created ? store.entities.getName(expressId) : authoredText(raw);
  return typeof effectiveName === 'string' && effectiveName.length > 0
    ? effectiveName : (fallback ?? `#${expressId}`);
}
