/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The unit table, the value types, and exact decimal and quantity conversion to SI doubles.

// Exact rational factor to SI and the dimension as base-symbol exponents.
export const UNITS = new Map(Object.entries({
  m: [1n, 1n, { m: 1 }], mm: [1n, 1000n, { m: 1 }], cm: [1n, 100n, { m: 1 }],
  in: [254n, 10000n, { m: 1 }], ft: [3048n, 10000n, { m: 1 }],
  m2: [1n, 1n, { m: 2 }], m3: [1n, 1n, { m: 3 }], l: [1n, 1000n, { m: 3 }],
  kg: [1n, 1n, { kg: 1 }], s: [1n, 1n, { s: 1 }], Pa: [1n, 1n, { kg: 1, m: -1, s: -2 }],
  W: [1n, 1n, { kg: 1, m: 2, s: -3 }], kW: [1000n, 1n, { kg: 1, m: 2, s: -3 }], bar: [100000n, 1n, { kg: 1, m: -1, s: -2 }],
  K: [1n, 1n, { K: 1 }], 'l/s': [1n, 1000n, { m: 3, s: -1 }], rad: [1n, 1n, { rad: 1 }], deg: [null, null, { rad: 1 }],
}));
// The value types of the sketch's value-type table: dimension (null for a type that is not a
// quantity), and the IFCX dataType and quantity kind of a generated value schema.
const quantityType = (dim, quantityKind) => ({ dim, dataType: 'Real', quantityKind });
export const VALUE_TYPES = {
  length: quantityType({ m: 1 }, 'Length'), angle: quantityType({ rad: 1 }, 'Plane angle'),
  area: quantityType({ m: 2 }, 'Area'), volume: quantityType({ m: 3 }, 'Volume'), mass: quantityType({ kg: 1 }, 'Mass'),
  power: quantityType({ kg: 1, m: 2, s: -3 }, 'Power'), temperatureDifference: quantityType({ K: 1 }, 'Thermodynamic temperature'),
  integer: { dim: null, dataType: 'Integer' }, boolean: { dim: null, dataType: 'Boolean' }, string: { dim: null, dataType: 'String' },
};
// The fixed double used for degree literals: the binary64 nearest to pi/180.
const DEG = 0.017453292519943295;

// An exact decimal string: optional minus, digits, optional fraction. No exponent, no plus sign.
const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/;
export function decimalToDouble(q, num = 1n, den = 1n) {
  if (typeof q !== 'string' || !DECIMAL.test(q)) throw new Error(`not an exact decimal string: ${JSON.stringify(q)}`);
  const neg = q.startsWith('-');
  const [ip, fp = ''] = q.replace('-', '').split('.');
  const n = BigInt(ip + fp) * num; const d = 10n ** BigInt(fp.length) * den;
  const v = ratToDouble(n, d);
  return neg && v !== 0 ? -v : v;
}
// The binary64 nearest to n / d (n >= 0, d > 0), ties to even. Normal range only.
function ratToDouble(n, d) {
  if (n === 0n) return 0;
  // Both exact in binary64: one IEEE division gives the nearest double.
  if (n <= 2n ** 53n && d <= 2n ** 53n) return Number(n) / Number(d);
  const bits = (x) => BigInt(x.toString(2).length);
  let shift = 53n - (bits(n) - bits(d));
  const quot = () => (shift >= 0n ? [n << shift, d] : [n, d << -shift]);
  let [num, den] = quot(); let q = num / den;
  while (q >= 2n ** 53n) { shift -= 1n; [num, den] = quot(); q = num / den; }
  while (q < 2n ** 52n) { shift += 1n; [num, den] = quot(); q = num / den; }
  const r = num - q * den;
  if (2n * r > den || (2n * r === den && (q & 1n))) q += 1n;
  return Number(q) * 2 ** Number(-shift);
}
// A quantity literal {q, u} to its SI double and dimension.
export function quantity(lit) {
  const u = UNITS.get(lit.u);
  if (!u) throw new Error('unknown unit ' + lit.u);
  if (lit.u === 'deg') return { value: norm(decimalToDouble(lit.q) * DEG), dim: u[2] };
  return { value: norm(decimalToDouble(lit.q, u[0], u[1])), dim: u[2] };
}
export const norm = (v) => (v === 0 ? 0 : v);
// Any literal cell or default to its evaluation value.
export function si(lit) {
  if (lit === null || lit === undefined) return null;
  if (typeof lit === 'object' && 'q' in lit) return quantity(lit).value;
  if (typeof lit === 'object' && 'enum' in lit) return lit.member;
  return lit;
}
