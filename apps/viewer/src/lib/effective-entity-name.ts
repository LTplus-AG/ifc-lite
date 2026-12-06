/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight reader for an entity's effective IFC `Name` attribute over the
 * parsed store plus its live mutation overlay, without pulling the charts,
 * lists, or document binding stack into boot.
 */

import {
  getAttributeNamesForSchema,
  getRawNamedAttributes,
  normalizeIfcTypeName,
  resolveEffectiveEntityRecord,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

function unwrapTypedScalar(raw: unknown): unknown {
  return Array.isArray(raw) && raw.length === 2 && typeof raw[0] === 'string' && raw[0].toUpperCase().startsWith('IFC')
    ? raw[1]
    : raw;
}

function normalizeScalarText(raw: unknown): string {
  const value = unwrapTypedScalar(raw);
  if (value === null || value === undefined || Array.isArray(value) || typeof value === 'object') return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return String(value);
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed === '.U.' || trimmed === '.X.') return '';
  return trimmed.startsWith('.') && trimmed.endsWith('.') ? trimmed.slice(1, -1) : trimmed;
}

function effectiveRawAttribute(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null | undefined,
  expressId: number,
  attributeName: string,
): unknown {
  let raw: unknown;
  const created = mutationView?.getNewEntity(expressId);
  if (created) {
    const record = resolveEffectiveEntityRecord(created, {
      retype: mutationView?.getEntityTypeMutation(expressId)?.newType,
      named: (mutationView?.getAttributeMutationsForEntity(expressId) ?? []).map(({ name, value }) => [name, value] as const),
      positional: mutationView?.getPositionalMutationsForEntity(expressId) ?? [],
    }, store.schemaVersion);
    const index = record.names.indexOf(attributeName);
    if (index >= 0) raw = record.attributes[index];
  } else {
    const registeredVersion = store.schemaVersion === 'IFC5' ? undefined : store.schemaVersion;
    const entity = store.getEntity?.(expressId);
    if (entity) {
      for (const entry of getRawNamedAttributes(entity, registeredVersion)) {
        if (entry.name === attributeName) raw = entry.raw;
      }
    }
    if (attributeName === 'Name') {
      const tableName = store.entities.getName(expressId);
      if (tableName !== undefined && tableName !== '') raw = tableName;
    }
    for (const mutation of mutationView?.getAttributeMutationsForEntity(expressId) ?? []) {
      if (mutation.name === attributeName) raw = mutation.value;
    }
    const positional = mutationView?.getPositionalMutationsForEntity(expressId);
    if (positional && positional.size > 0) {
      const editedType = mutationView?.getEntityTypeMutation(expressId)?.newType;
      const typeName = editedType ? normalizeIfcTypeName(editedType) : store.entities.getTypeName(expressId);
      const names = getAttributeNamesForSchema(typeName, store.schemaVersion);
      for (const [index, value] of positional) {
        if (names[index] === attributeName) raw = value;
      }
    }
  }
  return raw;
}

/** Resolve an entity's effective `Name` (store + overlay), or `null` when absent. */
export function effectiveEntityName(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null | undefined,
  expressId: number,
): string | null {
  const normalized = normalizeScalarText(effectiveRawAttribute(store, mutationView, expressId, 'Name'));
  return normalized || null;
}

/** Resolve an entity's effective numeric attribute (store + overlay), or `null` when absent/non-numeric. */
export function effectiveNumericAttribute(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null | undefined,
  expressId: number,
  attributeName: string,
): number | null {
  const value = unwrapTypedScalar(effectiveRawAttribute(store, mutationView, expressId, attributeName));
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
