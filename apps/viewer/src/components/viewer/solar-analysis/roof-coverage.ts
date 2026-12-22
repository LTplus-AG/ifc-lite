/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export function coversPoint(a: readonly number[], x: number, y: number): boolean {
  const side = (i: number, j: number) =>
    (a[j] - a[i]) * (y - a[i + 1]) - (a[j + 1] - a[i + 1]) * (x - a[i]);
  for (let i = 0; i + 5 < a.length; i += 6) {
    const area = (a[i + 2] - a[i]) * (a[i + 5] - a[i + 1]) - (a[i + 3] - a[i + 1]) * (a[i + 4] - a[i]);
    if (area === 0) continue;
    const tolerance = Math.min(1e-10, Math.abs(area) * 1e-10);
    const u = side(i, i + 2), v = side(i + 2, i + 4), w = side(i + 4, i);
    if (Math.min(u, v, w) >= -tolerance || Math.max(u, v, w) <= tolerance) return true;
  }
  return false;
}
