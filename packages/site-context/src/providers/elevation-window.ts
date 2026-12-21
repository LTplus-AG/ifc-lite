/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Pure source-pixel window planning. No reprojection, resampling or terrain geometry. */
export function planElevationWindow(
  origin: readonly [number, number], spacing: readonly [number, number], width: number, height: number,
  bounds: readonly [number, number, number, number], halo: number,
): { window: [number, number, number, number]; origin: [number, number]; haloClipped: boolean } {
  if (![...origin, ...spacing, ...bounds].every(Number.isFinite) || spacing.some((v) => v === 0)
    || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || !Number.isSafeInteger(halo) || halo < 0 || halo > 16 || bounds[0] > bounds[2] || bounds[1] > bounds[3]) {
    throw new RangeError('Invalid raster window inputs');
  }
  const snap = (v: number) => Math.abs(v - Math.round(v)) < 1e-8 ? Math.round(v) : v;
  const range = (a: number, b: number, start: number, step: number, size: number): [number, number, boolean] => {
    const [low, high] = [snap((a - start) / step), snap((b - start) / step)].sort((x, y) => x - y);
    const first = Math.floor(low) - halo, last = Math.ceil(high) + halo + 1;
    if (last <= 0 || first >= size) throw new RangeError('Window lies outside raster');
    return [Math.max(0, first), Math.min(size, last), first < 0 || last > size];
  };
  const x = range(bounds[0], bounds[2], origin[0], spacing[0], width);
  const y = range(bounds[1], bounds[3], origin[1], spacing[1], height);
  return { window: [x[0], y[0], x[1], y[1]], origin: [origin[0] + x[0] * spacing[0], origin[1] + y[0] * spacing[1]], haloClipped: x[2] || y[2] };
}
