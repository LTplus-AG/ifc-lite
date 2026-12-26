/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcStoreBase } from '@ifc-lite/data';
import { createNamedSetReader, type IfcDataStore, type NamedSetReader } from '@ifc-lite/parser';

/** The parser's reader for sets of one name, or undefined for a store that is not a parsed STEP file or reads its sets another way. */
export function namedSetReaderFor(store: IfcStoreBase): NamedSetReader | undefined {
  // @raw-entity-enumeration-ok capability check that this is a parsed STEP store
  return (store as Partial<IfcDataStore>).entityIndex?.byId ? createNamedSetReader(store as IfcDataStore) : undefined;
}
