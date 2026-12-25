/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IFC type and unit a quantity was written with (#14866).
 *
 * A quantity in the document is a bare number, and older viewers read it as one, so what it measures is kept beside
 * it: one flat, root-level key per quantity, like `TOP.CHILD_HISTORY` and for the same reasons. An entry also holds
 * the number it was written for. Number and entry are two writes, and of two people who set one quantity at once each
 * write is settled on its own; an entry that was written for another number says nothing about the one that is there.
 * The same check covers a quantity an older viewer has changed or deleted without touching the entry.
 */

import type * as Y from 'yjs';
import { TOP } from './schema.js';
import { readUnit, type SlotUnit } from './slot-units.js';

/** What a quantity measures. */
export interface QuantityDeclaration {
  /** The IFC class, `IfcQuantityLength`. `null`: an entry is there, but it cannot be read. */
  type: string | null;
  /** The quantity's own unit, absent when it is in the unit of its file. `null`: it has one that cannot be read. */
  unit?: SlotUnit | null;
}

const TYPE_RE = /^IfcQuantity[A-Za-z]{1,40}$/;

export function quantityTypesMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(TOP.QUANTITY_TYPES);
}

const keyOf = (path: string, set: string, name: string): string => JSON.stringify([path, set, name]);

/** Note what the quantity measures. Call it in the transaction that writes `value`. */
export function declareQuantity(doc: Y.Doc, path: string, set: string, name: string, value: number, declaration: QuantityDeclaration): void {
  quantityTypesMap(doc).set(keyOf(path, set, name), { value, ...declaration });
}

export function forgetQuantity(doc: Y.Doc, path: string, set: string, name: string): void {
  const entries = quantityTypesMap(doc), key = keyOf(path, set, name);
  if (entries.has(key)) entries.delete(key);
}

/**
 * Forget the quantities of an entity that goes. Only those it still has are looked up: going through every entry would
 * take seconds per thousand deleted elements in a large room. A quantity that an older viewer deleted leaves its entry
 * behind for good; it says nothing as long as no quantity with that name and number is there.
 */
export function forgetQuantitiesOf(doc: Y.Doc, path: string, quantities: unknown): void {
  (quantities as Y.Map<Y.Map<unknown>> | undefined)?.forEach((set, name) => { for (const each of set.keys()) forgetQuantity(doc, path, name, each); });
}

/** What a quantity measures, given the number it has now; `undefined` when nothing is said about that number. */
export function declaredQuantity(doc: Y.Doc, path: string, set: string, name: string, value: number): QuantityDeclaration | undefined {
  const entry = quantityTypesMap(doc).get(keyOf(path, set, name));
  return entry && typeof entry === 'object' && (entry as { value?: unknown }).value === value ? readDeclaration(entry) : undefined;
}

function readDeclaration(entry: object): QuantityDeclaration {
  const { type, unit } = entry as { type?: unknown; unit?: unknown };
  return {
    type: typeof type === 'string' && TYPE_RE.test(type) ? type : null,
    ...(unit === undefined ? {} : { unit: readUnit(unit) }),
  };
}

export interface DeclaredQuantity { path: string; set: string; name: string; value: number; declaration: QuantityDeclaration }

/**
 * Every entry of the document. Each holds only for a quantity that still has its `value`. A key that is not written the
 * way `declareQuantity` writes it is passed by, or one quantity could have two entries that disagree.
 */
export function listDeclaredQuantities(doc: Y.Doc): DeclaredQuantity[] {
  const found: DeclaredQuantity[] = [];
  for (const [key, entry] of quantityTypesMap(doc)) {
    if (!entry || typeof entry !== 'object' || typeof (entry as { value?: unknown }).value !== 'number') continue;
    let place: unknown;
    try { place = JSON.parse(key); }
    catch { continue; }
    if (!Array.isArray(place) || place.length !== 3 || !place.every((part) => typeof part === 'string')) continue;
    const [path, set, name] = place as [string, string, string];
    if (keyOf(path, set, name) !== key) continue;
    found.push({ path, set, name, value: (entry as { value: number }).value, declaration: readDeclaration(entry) });
  }
  return found;
}
