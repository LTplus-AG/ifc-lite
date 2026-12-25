/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcStoreBase } from '@ifc-lite/data';
import { createNamedSetReader, type IfcDataStore, type NamedSetReader } from '@ifc-lite/parser';

const ON_DEMAND_READER_MARKER = Symbol.for('ifc-lite.onDemandReader');

/** Whether `reader` is the parser's own on-demand reader, not a host's replacement for it. */
function isParserReader(reader: unknown): boolean {
  return typeof reader === 'function' && Reflect.get(reader, ON_DEMAND_READER_MARKER) === reader;
}

/** The parser's reader for sets of one name, for the kinds of set that `store` reads on demand itself. */
export function namedSetReaderFor(store: IfcStoreBase): NamedSetReader {
  const step = store as Partial<IfcDataStore>;
  // @raw-entity-enumeration-ok capability check that this is a parsed STEP store
  if (!step.source?.length || !step.entityIndex?.byId) return {};
  const reader = createNamedSetReader(step as IfcDataStore);
  return {
    propertySets: isParserReader(store.getProperties) ? reader.propertySets : undefined,
    quantitySets: isParserReader(store.getQuantities) ? reader.quantitySets : undefined,
  };
}
