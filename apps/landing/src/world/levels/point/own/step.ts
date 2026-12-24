/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Small readings of one STEP record. */

/** Everything between the outer brackets, without what stands in quotes. */
const bare = (line: string): string => line.slice(line.indexOf('=') + 1).replace(/'(?:[^']|'')*'/g, "''");

/** Ids a record names, in order. A `#` inside a text is not one. */
export const refsOf = (line: string): number[] => [...bare(line).matchAll(/#(\d+)/g)].map((match) => Number(match[1]));

/** A point the stop can show: one line, decimal point and all. */
const POINT = /^#\d+\s*=\s*IFCCARTESIANPOINT\s*\(\(([^()]*)\)\);$/;

/** How good a point looks as the centre of the stop, or -1 when it cannot be shown. Numbers with a story win over zeros. */
export function pointScore(line: string): number {
  const inside = POINT.exec(line)?.[1];
  if (!inside?.includes('.')) return -1;
  const numbers = inside.split(',').map((part) => part.trim());
  const told = numbers.filter((part) => Number(part) !== 0 && /\.\d*[1-9]/.test(part)).length;
  const zeros = numbers.filter((part) => Number(part) === 0).length;
  // The line is at most about seventy characters wide in the picture; around fifty it stands best.
  const fits = line.length <= 58 ? 3 : line.length <= 68 ? 1 : -6;
  // The camera falls into the first decimal point, so what stands before it must be short.
  const early = line.indexOf('.') <= 34 ? 0 : -3;
  // Numbers with very many decimals run off an upright screen.
  const long = numbers.some((part, i) => part.length > 14 || (i === 0 && part.length - part.indexOf('.') > 9)) ? -5 : 0;
  return Math.max(0, 6 + told * 2 - (told ? zeros : 6) + fits + early + long + (numbers.length === 3 ? 1 : 0) + (new Set(numbers).size === numbers.length ? 1 : 0));
}
export const BEST_SCORE = 6 + 6 + 3 + 1 + 1;
