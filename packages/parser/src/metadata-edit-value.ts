/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getAttributeXsdTypes } from '@ifc-lite/data';
import { getReference } from './attribute-helpers.js';
import { readPropertyDefinitionValue } from './property-definition-refs.js';
import { getAttributeTypeForSchema } from './ifc-schema.js';
import { getSchemaRegistryForVersion, type SchemaRegistry } from './generated/schema-registry-by-version.js';

/** Native edit values as the STEP reader observes them after serialization (#7195). */
export function positionalMetadataValue(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if ('real' in value) return typeof value.real === 'number' && Number.isFinite(value.real) ? value.real : null;
    if ('typed' in value && value.typed !== null && typeof value.typed === 'object'
      && 'type' in value.typed && 'value' in value.typed && typeof value.typed.type === 'string') {
      return [value.typed.type.toUpperCase(), value.typed.value];
    }
  }
  if (typeof value !== 'string') return value;
  const token = value.trim();
  if (token === '$') return null;
  if (token === '*') return '*';
  if (/^\.[A-Z0-9_]+\.$/i.test(token)) return token.toUpperCase();
  // Public '#id' references become numeric source references, including in
  // positional STRING slots: only named STRING edits force literal quoting.
  return /^#\d+$/.test(token) ? getReference(token) ?? value : value;
}

/** Whether `registry` declares `type` as a REAL, such as `IfcPositiveLengthMeasure`. */
function isRealType(type: string | undefined, registry: SchemaRegistry): boolean {
  const seen = new Set<string>();
  for (let cursor = type; cursor !== undefined && !seen.has(cursor); cursor = Object.hasOwn(registry.types, cursor) ? registry.types[cursor] : undefined) {
    if (cursor.trim().toUpperCase() === 'REAL') return true;
    seen.add(cursor);
  }
  return false;
}

export function namedMetadataValue(value: string, type: string, name: string, schema: string | undefined): unknown {
  const version = schema === 'IFC2X3' ? 'IFC2X3' : schema?.startsWith('IFC4X3') ? 'IFC4X3' : 'IFC4';
  const declared = getAttributeTypeForSchema(type, name, schema);
  if (name === 'HasPropertySets' && declared) {
    const token = value.trim();
    if (token.startsWith('(') && token.endsWith(')')) {
      const bytes = new TextEncoder().encode(token + ',');
      const definitions = readPropertyDefinitionValue(bytes, 0, bytes.length);
      if (definitions?.plain && definitions.next === bytes.length - 1) return definitions.ids;
    }
  }
  const registry = getSchemaRegistryForVersion(version);
  if (declared && Object.hasOwn(registry.enums, declared)) {
    const token = value.trim();
    if (token === '$' || token === '') return null;
    if (token === '*') return '*';
    return `.${token.replace(/^\.|\.$/g, '').toUpperCase()}.`;
  }
  const xsd = getAttributeXsdTypes(version, type, name);
  // The XSD table also lists `xs:integer` for some lengths, such as the Width of an L profile (#14996).
  if (xsd?.includes('xs:double') && (!xsd.includes('xs:integer') || isRealType(declared, registry))) {
    const token = value.trim();
    if (token === '') return null;
    const number = Number(token);
    if (Number.isFinite(number)) return number;
  }
  // Native named STRING overrides preserve whitespace and explicit empty text.
  return value === '$' ? null : value;
}
