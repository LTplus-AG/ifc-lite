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

/** By IFC unit type (`LENGTHUNIT`). A type that is missing is not known, and must not be taken for SI. */
export type SlotUnits = Record<string, SlotUnit>;

const UNIT_TYPE_RE = /^[A-Z][A-Z_]{0,63}$/;
const MAX_UNITS = 256;
const MAX_SYMBOL_LENGTH = 64;

/** What of `raw` is a usable unit table; `undefined` when it is no table at all. Another participant wrote it. */
export function readSlotUnits(raw: unknown): SlotUnits | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const units: SlotUnits = {};
  let count = 0;
  for (const [type, value] of Object.entries(raw)) {
    if (count >= MAX_UNITS) break;
    if (!UNIT_TYPE_RE.test(type) || !value || typeof value !== 'object') continue;
    const { symbol, siScale, siOffset } = value as Record<string, unknown>;
    if (typeof symbol !== 'string' || symbol.trim() === '' || symbol.length > MAX_SYMBOL_LENGTH) continue;
    if (typeof siScale !== 'number' || !Number.isFinite(siScale) || siScale <= 0) continue;
    // Without its offset, 70 °F would read as 70 °R: such a unit is dropped whole.
    if (siOffset !== undefined && (typeof siOffset !== 'number' || !Number.isFinite(siOffset))) continue;
    units[type] = siOffset === undefined ? { symbol, siScale } : { symbol, siScale, siOffset };
    count += 1;
  }
  return units;
}
