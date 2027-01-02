/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The value types of ifcx-param and its literals with a unit, as numbers in SI (spec/types-numerics.md). */

import { paramRecord } from './inputs-hash.js';

/** Exponents of the SI base units and the radian, without zeros. */
export type Dimension = Readonly<Record<string, number>>;

const PASCAL: Dimension = { kg: 1, m: -1, s: -2 };
const JOULE: Dimension = { kg: 1, m: 2, s: -2 };
const WATT: Dimension = { kg: 1, m: 2, s: -3 };
const VOLT: Dimension = { ...WATT, A: -1 };

export const QUANTITIES = {
  length: { m: 1 }, angle: { rad: 1 }, area: { m: 2 }, volume: { m: 3 }, mass: { kg: 1 }, power: WATT,
  temperatureDifference: { K: 1 }, pressure: PASCAL, time: { s: 1 }, voltage: VOLT, current: { A: 1 },
  volumetricFlow: { m: 3, s: -1 }, dimensionless: {},
} as const satisfies Record<string, Dimension>;

export type QuantityKind = keyof typeof QUANTITIES;

export const isQuantity = (type: unknown): type is QuantityKind => typeof type === 'string' && Object.hasOwn(QUANTITIES, type);

export const sameDimension = (a: Dimension, b: Dimension): boolean =>
  Object.keys(a).length === Object.keys(b).length
  && Object.entries(a).every(([base, exponent]) => Object.hasOwn(b, base) && b[base] === exponent);

/** The dimension of a product, or of a quotient with `sign` -1. */
export function combine(a: Dimension, b: Dimension, sign: 1 | -1): Dimension {
  const bases = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return Object.fromEntries(
    bases
      .map(base => [base, (Object.hasOwn(a, base) ? a[base] : 0) + sign * (Object.hasOwn(b, base) ? b[base] : 0)] as const)
      .filter(([, exponent]) => exponent),
  );
}

/** Factor to SI as a fraction, and dimension. */
type Unit = readonly [numerator: bigint, denominator: bigint, dimension: Dimension];

const UNITS: ReadonlyMap<string, Unit> = new Map<string, Unit>([
  ['m', [1n, 1n, { m: 1 }]], ['cm', [1n, 100n, { m: 1 }]], ['mm', [1n, 1000n, { m: 1 }]],
  ['in', [254n, 10_000n, { m: 1 }]], ['ft', [3048n, 10_000n, { m: 1 }]],
  ['m2', [1n, 1n, { m: 2 }]], ['cm2', [1n, 10_000n, { m: 2 }]], ['mm2', [1n, 1_000_000n, { m: 2 }]],
  ['m3', [1n, 1n, { m: 3 }]], ['cm3', [1n, 1_000_000n, { m: 3 }]], ['mm3', [1n, 1_000_000_000n, { m: 3 }]], ['l', [1n, 1000n, { m: 3 }]],
  ['kg', [1n, 1n, { kg: 1 }]], ['g', [1n, 1000n, { kg: 1 }]], ['t', [1000n, 1n, { kg: 1 }]],
  ['s', [1n, 1n, { s: 1 }]], ['min', [60n, 1n, { s: 1 }]], ['h', [3600n, 1n, { s: 1 }]], ['Hz', [1n, 1n, { s: -1 }]],
  ['A', [1n, 1n, { A: 1 }]], ['K', [1n, 1n, { K: 1 }]], ['mol', [1n, 1n, { mol: 1 }]], ['cd', [1n, 1n, { cd: 1 }]],
  ['N', [1n, 1n, { kg: 1, m: 1, s: -2 }]], ['kN', [1000n, 1n, { kg: 1, m: 1, s: -2 }]],
  ['Pa', [1n, 1n, PASCAL]], ['kPa', [1000n, 1n, PASCAL]], ['mbar', [100n, 1n, PASCAL]], ['bar', [100_000n, 1n, PASCAL]],
  ['J', [1n, 1n, JOULE]], ['kJ', [1000n, 1n, JOULE]], ['Wh', [3600n, 1n, JOULE]], ['kWh', [3_600_000n, 1n, JOULE]],
  ['W', [1n, 1n, WATT]], ['kW', [1000n, 1n, WATT]], ['V', [1n, 1n, VOLT]], ['rad', [1n, 1n, { rad: 1 }]],
]);
/** Exact 40-digit rational approximation of π / 180 so degree conversion rounds once without pre-narrowing. */
const DEGREE_NUM = 1745329251994329576923690768488612713443n;
const DEGREE_DEN = 10n ** 41n;
/** Units joined by `.`, then at most one `/` and a unit or a product in brackets, such as `W/(m2.K)`. */
const COMPOUND = /^([A-Za-z0-9.]+)(?:\/(?:([A-Za-z0-9]+)|\(([A-Za-z0-9.]+)\)))?$/;
const DECIMAL = /^(-?)([0-9]+)(?:\.([0-9]+))?$/;
/** `limitDigits` of the ifcx-param resource profile. */
const MAX_DIGITS = 400;
const MAX_UNIT_LENGTH = 64;
const MAX_UNIT_FACTORS = 16;

function unitOf(name: string): Unit | undefined {
  if (name === '1') return [1n, 1n, {}];
  if (name.length > MAX_UNIT_LENGTH) return undefined;
  const [, above, one, product] = COMPOUND.exec(name) ?? [];
  if (above === undefined) return undefined;
  const below = one ?? product;
  let factors = 0;
  let result: Unit = [1n, 1n, {}];
  for (const [names, sign] of [[above, 1], [below, -1]] as const) {
    for (const part of names?.split('.') ?? []) {
      if (++factors > MAX_UNIT_FACTORS) return undefined;
      const unit = UNITS.get(part);
      if (!unit) return undefined;
      const [n, d] = sign > 0 ? unit : [unit[1], unit[0]];
      result = [result[0] * n, result[1] * d, combine(result[2], unit[2], sign)];
    }
  }
  return result;
}

/** The double next to a fraction. The text of the quotient is exact, or has enough digits and a last one that says it goes on. */
function toDouble(numerator: bigint, denominator: bigint): number {
  const zeros = Math.max(0, MAX_DIGITS + denominator.toString().length - numerator.toString().length);
  const scaled = numerator * 10n ** BigInt(zeros);
  const more = scaled % denominator !== 0n;
  return Number(`${scaled / denominator}${more ? '1' : ''}e${-zeros - (more ? 1 : 0)}`);
}

/** The SI number of a literal such as `{ q: '600', u: 'mm' }`, rounded once, or `undefined` when it is none or has another dimension. */
export function quantityLiteral(literal: unknown, expected?: QuantityKind): number | undefined {
  const { q, u } = paramRecord(literal) ?? {};
  const [, minus, whole, fraction = ''] = (typeof q === 'string' && DECIMAL.exec(q)) || [];
  if (whole === undefined || whole.length + fraction.length > MAX_DIGITS || typeof u !== 'string') return undefined;
  let value: number;
  let dimension: Dimension;
  if (u === 'deg') {
    value = toDouble(BigInt(whole + fraction) * DEGREE_NUM, 10n ** BigInt(fraction.length) * DEGREE_DEN);
    dimension = QUANTITIES.angle;
  } else {
    const unit = unitOf(u);
    if (!unit) return undefined;
    dimension = unit[2];
    value = toDouble(BigInt(whole + fraction) * unit[0], 10n ** BigInt(fraction.length) * unit[1]);
  }
  if (!Number.isFinite(value)) return undefined;
  if (expected !== undefined && !sameDimension(dimension, QUANTITIES[expected])) return undefined;
  return value === 0 || !minus ? value : -value;
}
