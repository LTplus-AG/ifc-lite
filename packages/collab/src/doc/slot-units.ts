/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The units a shared model's file declares, kept with its slot (#14923). The room's quantities are bare numbers in
 * the file's own units, so without these a joiner cannot tell 3000 mm from 3000 m.
 */

/** One unit: its symbol, and how a value in it becomes SI (`value * siScale + siOffset`). */
export interface SlotUnit {
  symbol: string;
  siScale: number;
  siOffset?: number;
}

/**
 * By IFC unit type (`LENGTHUNIT`). A type that is missing is not declared by the file and must not be shown as SI. `null`:
 * the file declares it, but in a way that cannot be read, so nothing may be written in it either.
 */
export type SlotUnits = Record<string, SlotUnit | null>;

const UNIT_TYPE_RE = /^[A-Z][A-Z_]{0,63}$/;
const MAX_UNITS = 256;
const MAX_SYMBOL_LENGTH = 64;

/** `raw` as a unit, or `null` when it is not a usable one. */
export function readUnit(raw: unknown): SlotUnit | null {
  if (!raw || typeof raw !== 'object') return null;
  const { symbol, siScale, siOffset } = raw as Record<string, unknown>;
  if (typeof symbol !== 'string' || symbol.trim() === '' || symbol.length > MAX_SYMBOL_LENGTH) return null;
  if (typeof siScale !== 'number' || !Number.isFinite(siScale) || siScale <= 0) return null;
  // Without its offset, 70 °F would read as 70 °R: such a unit is not used at all.
  if (siOffset !== undefined && (typeof siOffset !== 'number' || !Number.isFinite(siOffset))) return null;
  return siOffset === undefined ? { symbol, siScale } : { symbol, siScale, siOffset };
}

/** What of `raw` is a usable unit table; `undefined` when it is no table at all. Another participant wrote it. */
export function readSlotUnits(raw: unknown): SlotUnits | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const named = Object.entries(raw).filter(([type]) => UNIT_TYPE_RE.test(type)).slice(0, MAX_UNITS);
  return Object.fromEntries(named.map(([type, value]) => [type, readUnit(value)]));
}
