/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import type { MapConversion } from '@ifc-lite/parser';
import type { GeorefMutationData } from './mutationSlice.types.js';

export type MapConversionField = keyof MapConversion;
export type MapConversionOrigin = 'explicit' | 'implicit' | 'none';

export interface GeorefFieldOriginNote {
  readonly prev: MapConversionOrigin;
  readonly next: MapConversionOrigin;
}

/**
 * Per-mutation origin transition for `mapConversion` writes, keyed by the live
 * `Mutation` object so undo/redo and Changes-panel revert distinguish a value
 * explicitly supplied by the user (`'explicit'`) from an auto-completed default
 * or undo residue (`'implicit'`), without modifying `@ifc-lite/mutations`.
 */
const fieldOriginNotes = new WeakMap<Mutation, GeorefFieldOriginNote>();

export function recordGeorefFieldOrigin(mutation: Mutation, note: GeorefFieldOriginNote): void {
  fieldOriginNotes.set(mutation, note);
}

export function getGeorefFieldOrigin(mutation: Mutation): GeorefFieldOriginNote | undefined {
  return fieldOriginNotes.get(mutation);
}

export function readMapConversionOrigin(
  modelMuts: GeorefMutationData | undefined,
  field: MapConversionField,
): MapConversionOrigin {
  if (modelMuts?.explicitMapConversion?.includes(field)) return 'explicit';
  if (modelMuts?.implicitMapConversion?.includes(field)) return 'implicit';
  return 'none';
}

/** Update `explicitMapConversion` / `implicitMapConversion`, deleting empty lists so `georefMutations` stays empty after undo. */
export function applyMapConversionOrigin(
  modelMuts: GeorefMutationData,
  field: MapConversionField,
  origin: MapConversionOrigin,
): void {
  const explicit = (modelMuts.explicitMapConversion ?? []).filter((f) => f !== field);
  const implicit = (modelMuts.implicitMapConversion ?? []).filter((f) => f !== field);
  if (origin === 'explicit') explicit.push(field);
  else if (origin === 'implicit') implicit.push(field);
  if (explicit.length > 0) modelMuts.explicitMapConversion = explicit;
  else delete modelMuts.explicitMapConversion;
  if (implicit.length > 0) modelMuts.implicitMapConversion = implicit;
  else delete modelMuts.implicitMapConversion;
}

// A source value may be shown in history without having been pending. On property-set
// georeferences, writing that value back on undo would leave half a new conversion.
const clearOnUndo = new WeakSet<Mutation>();

export function clearGeorefFieldOnUndo(mutation: Mutation): void {
  clearOnUndo.add(mutation);
}

export function previousGeorefValue(mutation: Mutation) {
  return clearOnUndo.has(mutation) ? undefined : mutation.oldValue;
}
