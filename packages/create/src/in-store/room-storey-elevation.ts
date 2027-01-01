/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { elementLengthUnitScale, hasSeveralProjects } from './element-length-unit.js';

/** Match `resolveEffectiveEntityRecord`'s `literalReadValues` unwrapping for `{ literal: string }`. */
function unwrapLiteral(value: unknown): unknown {
  return value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string'
    ? value.literal
    : value;
}

/** Renderer-frame floor height for a live storey, including authored Elevation. 0 where the file states none, or
 *  states it in a unit that cannot be read. */
export function effectiveStoreyElevation(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  storeyId: number,
): number {
  const created = view?.readNewEntity?.(storeyId) ?? view?.getNewEntity(storeyId);
  const retype = view?.getEntityTypeMutation(storeyId)?.newType;
  const named = view?.getAttributeMutationsForEntity(storeyId) ?? [];
  const positional = view?.getPositionalMutationsForEntity(storeyId);
  // Hover raycasts ask for this floor repeatedly. The parsed hierarchy is
  // already in metres, so avoid extracting an unchanged source record.
  if (!created && !retype && !positional?.has(9)
    && !named.some(({ name }) => name === 'Elevation')) {
    const parsed = store.spatialHierarchy?.storeyElevations.get(storeyId);
    // The hierarchy holds the storeys of the file's first project (#14634).
    if (parsed !== undefined || !hasSeveralProjects(store)) return parsed ?? 0;
  }
  // @raw-entity-enumeration-ok point lookup for the already-selected effective storey's source record
  const ref = created ? undefined : store.entityIndex.byId.get(storeyId)
    ?? store.deferredEntityIndex?.get(storeyId);
  const source = ref && store.source.byteLength > 0
    ? new EntityExtractor(store.source).extractEntity(ref)
    : null;
  const entity = created ?? source;
  if (entity) {
    // IfcBuildingStorey is the only class across IFC2X3, IFC4, and IFC4X3 that
    // declares an `Elevation` attribute, and always at positional slot 9.
    // Match `resolveEffectiveEntityRecord` / `retypedAttributes` without pulling
    // all three full schema registries into viewer cold boot:
    // - No retype, same-class retype, or an unknown source/target class keeps
    //   `entity.attributes[9]` verbatim (keyword-only swap fallback).
    // - Cross-class retype between known schema classes resets slot 9 to null
    //   (no other known schema class has an `Elevation` attribute to carry over).
    const srcUpper = entity.type.toUpperCase();
    const effUpper = (retype ?? entity.type).toUpperCase();
    const effectiveIsStorey = effUpper === 'IFCBUILDINGSTOREY';
    const knownInSchema = (srcUpper in IFC_ENTITY_NAMES) && (effUpper in IFC_ENTITY_NAMES);
    let value: unknown = (!retype || srcUpper === effUpper || !knownInSchema)
      ? entity.attributes[9]
      : null;
    if (effectiveIsStorey) {
      for (const { name, value: next } of named) {
        if (name === 'Elevation') value = next;
      }
    }
    if (positional?.has(9)) value = positional.get(9);
    const unwrapped = unwrapLiteral(value);
    const tupleValue = Array.isArray(unwrapped) ? unwrapLiteral(unwrapped[1]) : undefined;
    const raw = typeof unwrapped === 'number' ? unwrapped
      : typeof unwrapped === 'string' && unwrapped.trim() ? Number(unwrapped)
      : unwrapped && typeof unwrapped === 'object' && 'real' in unwrapped && typeof unwrapped.real === 'number'
        ? unwrapped.real
      : typeof tupleValue === 'number' ? tupleValue
      : typeof tupleValue === 'string' && tupleValue.trim() ? Number(tupleValue)
      : undefined;
    if (raw !== undefined && Number.isFinite(raw)) {
      const scale = elementLengthUnitScale(store, storeyId, store.lengthUnitScale ?? 1);
      // A height in a unit that cannot be read is no height (#14634): never take it for metres.
      if (scale !== null) return raw * scale;
    }
  }
  // The parsed hierarchy also includes ObjectPlacement-Z when Elevation is null.
  return store.spatialHierarchy?.storeyElevations.get(storeyId) ?? 0;
}
