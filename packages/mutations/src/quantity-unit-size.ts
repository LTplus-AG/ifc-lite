/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The size of a quantity's unit in a history record. A file may call 0.3 m a
 * `FOOT`, and the readers show `ft` for it. In another file `ft` is 0.3048 m, or
 * that file's own foot. So a record keeps the size beside the symbol, and a
 * replay refuses a symbol that would give the value another size (#14755).
 */

import { QuantityType, type Quantity } from '@ifc-lite/data';

/** A unit as a record states it. */
export interface RecordedUnit {
  /** `null` if the unit cannot be read, `undefined` if the kind of the quantity does not use it. */
  symbol: string | null | undefined;
  /** SI factor of the unit; absent if the record does not know it. */
  siScale?: number;
  /** An edit named the unit, by the symbol of the file's own one. */
  named?: boolean;
}

const PREFIXES: Readonly<Record<string, number>> = {
  '': 1, a: 1e-18, f: 1e-15, p: 1e-12, n: 1e-9, µ: 1e-6, m: 1e-3, c: 1e-2, d: 1e-1,
  da: 1e1, h: 1e2, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
};
/** Symbol of the SI unit, its size, and the power a prefix gets. */
const SI: Readonly<Partial<Record<QuantityType, readonly [symbol: string, size: number, power: number]>>> = {
  [QuantityType.Length]: ['m', 1, 1], [QuantityType.Area]: ['m²', 1, 2], [QuantityType.Volume]: ['m³', 1, 3],
  [QuantityType.Weight]: ['g', 1e-3, 1], [QuantityType.Time]: ['s', 1, 1],
};
/** Other units with a fixed size, by the symbol the readers show. One that is missing here is refused, never guessed. */
const OTHERS: Readonly<Partial<Record<QuantityType, Readonly<Record<string, number>>>>> = {
  [QuantityType.Length]: { in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344, 'US SURVEY FOOT': 1200 / 3937 },
  [QuantityType.Area]: { 'SQUARE INCH': 0.00064516, 'SQUARE FOOT': 0.09290304, 'SQUARE YARD': 0.83612736, acre: 4046.8564224 },
  [QuantityType.Volume]: { 'CUBIC INCH': 0.000016387064, 'CUBIC FOOT': 0.028316846592, 'CUBIC YARD': 0.764554857984, L: 0.001 },
  [QuantityType.Weight]: { lb: 0.45359237, oz: 0.028349523125, t: 1000 },
  [QuantityType.Time]: { min: 60, h: 3600, d: 86400 },
};

function fixedSize(symbol: string, type: QuantityType): number | undefined {
  const others = OTHERS[type];
  // A name of several words is shown as the file spells it.
  for (const key of [symbol, symbol.toUpperCase().replace(/[ _.-]+/g, ' ').trim()]) if (others && Object.hasOwn(others, key)) return others[key];
  const si = SI[type];
  if (!si || !symbol.endsWith(si[0])) return undefined;
  const prefix = symbol.slice(0, -si[0].length);
  return Object.hasOwn(PREFIXES, prefix) ? si[1] * PREFIXES[prefix] ** si[2] : undefined;
}

/** Files round a factor to about seven digits; the US survey foot is 2e-6 off the foot and is not one. */
export const sameUnitSize = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-7 * Math.max(Math.abs(a), Math.abs(b));

/** The size to record with `symbol`, if that is the unit the file states for `own` and this kind uses it. */
export function ownUnitSize(own: Quantity | undefined, type: Quantity['type'] | undefined, symbol: string | null | undefined): number | undefined {
  return own !== undefined && own.type === type && typeof symbol === 'string' && own.explicitUnit === symbol ? own.explicitUnitSiScale : undefined;
}

/**
 * Whether `unit` can be written by its symbol for `own` without another size.
 * Where the file states a unit of that symbol, the symbol means that one;
 * elsewhere it means the unit everyone knows by it. Without a source nothing
 * can be compared yet, and the symbol is taken as it is.
 */
export function symbolKeepsSize(own: Quantity | undefined, type: QuantityType, { symbol, siScale }: RecordedUnit, hasSource: boolean): boolean {
  if (typeof symbol !== 'string' || siScale === undefined || !hasSource) return true;
  const size = own?.type === type && own.explicitUnit === symbol ? own.explicitUnitSiScale : fixedSize(symbol, type);
  return size !== undefined && sameUnitSize(size, siScale);
}
