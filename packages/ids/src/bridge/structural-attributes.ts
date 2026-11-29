/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, getAttributeNamesForSchema, type IfcDataStore } from '@ifc-lite/parser';

const STRUCTURAL_ATTRIBUTE_NAMES = new Set([
  'GlobalId', 'OwnerHistory', 'ObjectPlacement', 'Representation', 'HasPropertySets', 'RepresentationMaps',
]);

/** Read set attributes omitted from the parser's display-oriented projection. */
export function extractStructuralAttributes(
  store: IfcDataStore,
  expressId: number
): Array<{ name: string; value: string | number | boolean }> {
  // @raw-entity-enumeration-ok Source bytes provide ordered attributes for this already-selected entity; this is a point read, not live membership.
  const ref = store.entityIndex.byId.get(expressId);
  if (!ref) return [];
  const entity = new EntityExtractor(store.source).extractEntity(ref);
  if (!entity) return [];
  const names = getAttributeNamesForSchema(entity.type, store.schemaVersion);
  const attributes: Array<{ name: string; value: string | number | boolean }> = [];
  for (let i = 0; i < entity.attributes.length; i++) {
    const name = names[i];
    if (!STRUCTURAL_ATTRIBUTE_NAMES.has(name)) continue;
    const value = attributeValue(entity.attributes[i]);
    if (value !== undefined) attributes.push({ name, value });
  }
  return attributes;
}

function attributeValue(raw: unknown): string | number | boolean | undefined {
  if (raw === null || raw === undefined || raw === '.U.' || raw === '.X.') return undefined;
  if (raw === '.T.') return true;
  if (raw === '.F.') return false;
  if (typeof raw === 'number' || typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    if (raw.startsWith('.') && raw.endsWith('.')) return raw.slice(1, -1);
    return raw;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 2 && typeof raw[0] === 'string' && /^IFC[A-Z0-9_]+$/i.test(raw[0])) {
      return attributeValue(raw[1]);
    }
    return raw.map((item) => attributeValue(item)).filter((item) => item !== undefined).join(',');
  }
  if (typeof raw === 'object') {
    if ('real' in raw && typeof raw.real === 'number') return raw.real;
    if ('literal' in raw && typeof raw.literal === 'string') return raw.literal;
    if ('typed' in raw && raw.typed && typeof raw.typed === 'object' && 'value' in raw.typed) {
      return attributeValue(raw.typed.value);
    }
  }
  return undefined;
}
