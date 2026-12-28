/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lengths and scales as a drawing writes them. */

const UNITS: readonly [number, string][] = [[1000, 'km'], [1, 'm'], [0.01, 'cm'], [0.001, 'mm'], [1e-6, 'µm']];

export function length(metres: number): string {
  const [size, name] = UNITS.find(([unit]) => metres >= unit * 0.999) ?? UNITS[UNITS.length - 1];
  return `${Number((metres / size).toPrecision(3))} ${name}`;
}

/** The largest 1, 2 or 5 times a power of ten that is not longer than `metres`. */
export function round(metres: number): number {
  const power = 10 ** Math.floor(Math.log10(metres));
  const lead = metres / power;
  return (lead >= 5 ? 5 : lead >= 2 ? 2 : 1) * power;
}

/** Three figures at most, thousands apart. */
function figures(value: number): string {
  const digits = Math.floor(Math.log10(value));
  const step = 10 ** (digits - 2);
  return (Math.round(value / step) * step).toLocaleString('en-US', { maximumFractionDigits: Math.max(0, 2 - digits) });
}

/** As on a drawing: "1:46,400" is smaller than life, "3.44:1" larger. */
export function scale(denominator: number): string {
  return denominator < 1 ? `${figures(1 / denominator)}:1` : `1:${figures(denominator)}`;
}

export const count = (value: number): string => value.toLocaleString('en-US');
export const time = (ms: number): string => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(2)} s`);
export const size = (bytes: number): string => (bytes < 1e6 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
