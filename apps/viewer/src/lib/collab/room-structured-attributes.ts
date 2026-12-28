/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAttributeValue } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { refusedReferenceListText } from './attribute-edit-wire.js';
import { decodeRoomSlotValue, isCurveTrimAttribute } from './entity-reference-wire.js';
import { attributeNamesForStore } from './schema-attribute-names.js';

interface StructuredEntity {
  attributes?: Readonly<Record<string, unknown>>;
}

/** Restore CRDT attributes onto an IFCX store's otherwise-empty positional entity rows. */
export function hydrateStructuredEntityAttributes(
  store: IfcDataStore,
  pathToId: ReadonlyMap<string, number>,
  structuredForPath: (path: string) => StructuredEntity | undefined,
): string[] {
  const baseGetEntity = store.getEntity.bind(store);
  const baseGetEntitiesByType = store.getEntitiesByType.bind(store);
  const referenceType = (id: number) => baseGetEntity(id)?.type ?? 'Unknown';
  const hydrated = new Map<number, IfcAttributeValue[]>();
  const diagnostics: string[] = [];
  for (const [path, expressId] of pathToId) {
    const base = baseGetEntity(expressId);
    const structured = structuredForPath(path);
    if (!base || !structured?.attributes) continue;
    const names = attributeNamesForStore(store, base.type);
    // A STEP-backed room payload may already have positional values attached
    // by `attachRoomStepSource` (including GlobalId and relationship slots).
    // CRDT structure is intentionally sparse, so hydrate it as an overlay;
    // starting from all-null silently erased every omitted parsed value.
    const values: IfcAttributeValue[] = Array.from(
      { length: Math.max(names.length, base.attributes.length) },
      (_, index) => index < base.attributes.length ? base.attributes[index] : null,
    );
    for (const [key, value] of Object.entries(structured.attributes)) {
      if (!key.startsWith('bsi::ifc::prop::')) continue;
      const name = key.slice('bsi::ifc::prop::'.length);
      const index = names.indexOf(name);
      if (index < 0) continue;
      // The named writer reports the refusal on save. Keep the parsed IFC value here.
      if (refusedReferenceListText(store, base.type, index, value) !== undefined) continue;
      const trimReferenceType = isCurveTrimAttribute(base.type, name) ? referenceType : undefined;
      const decoded = decodeRoomSlotValue(store, base.type, index, value, trimReferenceType);
      if (!decoded.ok) {
        diagnostics.push(`${path}.${name}: ${decoded.reason}`);
        continue;
      }
      values[index] = decoded.value;
    }
    hydrated.set(expressId, values);
  }
  store.getEntity = (expressId) => {
    const base = baseGetEntity(expressId);
    const attributes = hydrated.get(expressId);
    return base && attributes ? { ...base, attributes } : base;
  };
  store.getEntitiesByType = (typeName) => baseGetEntitiesByType(typeName).map((base) => {
    const attributes = hydrated.get(base.expressId);
    return attributes ? { ...base, attributes } : base;
  });
  return diagnostics;
}
