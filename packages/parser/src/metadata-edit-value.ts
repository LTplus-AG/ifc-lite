/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getReference } from './attribute-helpers.js';
import { decodedStepArray } from './decoded-step-kind.js';
import { getAttributeTypeForSchema } from './ifc-schema.js';
import { getSchemaRegistryForVersion } from './generated/schema-registry-by-version.js';
import { isNumberSlot } from './real-attribute-slots.js';

/** Native edit values as the STEP reader observes them after serialization (#7195). */
export function positionalMetadataValue(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if ('real' in value) return typeof value.real === 'number' && Number.isFinite(value.real) ? value.real : null;
    if ('typed' in value && value.typed !== null && typeof value.typed === 'object'
      && 'type' in value.typed && 'value' in value.typed && typeof value.typed.type === 'string') {
      return decodedStepArray([value.typed.type.toUpperCase(), value.typed.value], true);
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

export function namedMetadataValue(value: string, type: string, name: string, schema: string | undefined): unknown {
  const version = schema === 'IFC2X3' ? 'IFC2X3' : schema?.startsWith('IFC4X3') ? 'IFC4X3' : 'IFC4';
  const declared = getAttributeTypeForSchema(type, name, schema);
  const registry = getSchemaRegistryForVersion(version);
  if (declared && Object.hasOwn(registry.enums, declared)) {
    const token = value.trim();
    if (token === '$' || token === '') return null;
    if (token === '*') return '*';
    return `.${token.replace(/^\.|\.$/g, '').toUpperCase()}.`;
  }
  if (isNumberSlot(version, type, name)) {
    const token = value.trim();
    if (token === '') return null;
    const number = Number(token);
    if (Number.isFinite(number)) return number;
  }
  // Native named STRING overrides preserve whitespace and explicit empty text.
  return value === '$' ? null : value;
}
