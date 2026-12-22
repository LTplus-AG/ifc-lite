/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a georeference edit in history does not say itself. Keyed by the mutation object, which the stacks move as is,
 * so a note survives undo and redo and is gone with the edit.
 */
import type { Mutation } from '@ifc-lite/mutations';

interface GeorefEditNote {
  /** The viewer worked the value out; the user did not enter it. */
  filled: boolean;
  /**
   * Undo leaves the field not pending, whatever `oldValue` shows. Set for a field that was not pending in a file that
   * holds no IfcMapConversion (property sets, a site location): putting the file's value back there would leave a
   * partial new georeference, which the export refuses.
   */
  undoClears: boolean;
}

const notes = new WeakMap<Mutation, GeorefEditNote>();

export function noteGeorefEdit(mutation: Mutation, note: GeorefEditNote): void {
  notes.set(mutation, note);
}

export function undoClearsGeorefField(mutation: Mutation): boolean {
  return notes.get(mutation)?.undoClears === true;
}

/** Whether the pending `value` of this field is one the viewer filled in. A value of unknown origin counts as the user's. */
export function isFilledGeorefValue(stack: readonly Mutation[] | undefined, attributeName: string, value: unknown): boolean {
  for (let i = (stack?.length ?? 0) - 1; stack && i >= 0; i--) {
    if (stack[i].attributeName === attributeName) return stack[i].newValue === value && notes.get(stack[i])?.filled === true;
  }
  return false;
}
