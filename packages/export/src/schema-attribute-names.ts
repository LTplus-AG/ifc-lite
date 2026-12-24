/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getAttributeNamesForSchema } from '@ifc-lite/parser';

const namesByType = new Map<string, readonly string[]>();

/**
 * The attribute names of `type` in the schema of the file, in STEP order. Kept
 * per type and schema: the parser checks its whole registry on each lookup, and
 * the export asks once per record.
 */
export function schemaAttributeNames(type: string, schema: string | undefined): readonly string[] {
  const key = `${schema ?? ''}|${type.toUpperCase()}`;
  let names = namesByType.get(key);
  if (names === undefined) namesByType.set(key, names = getAttributeNamesForSchema(type, schema));
  return names;
}
