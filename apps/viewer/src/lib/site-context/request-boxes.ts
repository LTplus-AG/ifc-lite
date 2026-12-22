/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The boxes providers are asked for. */

/** Providers are asked for a box on this grid, so a request never carries the building's exact position. */
const REQUEST_GRID_METRES = 100;

/** The degree-grid cell around the site, widened by whole steps: the box must depend on the cell alone, or its width gives the position away. */
export function coarseGeographic(lon: number, lat: number, radius: number): [number, number, number, number] {
  const around = (value: number, step: number, metresPerDegree: number) => {
    const cell = Math.floor(value / step);
    const reach = Math.ceil(radius / (step * metresPerDegree));
    return [cell - reach, cell + 1 + reach].map(edge => Number((edge * step).toFixed(3)));
  };
  const [south, north] = around(lat, 0.001, 111_320);
  const metresPerDegree = 111_320 * Math.cos((Math.max(Math.abs(south), Math.abs(north)) * Math.PI) / 180);
  const lonStep = [0.001, 0.002, 0.005, 0.01].find(step => step * metresPerDegree >= REQUEST_GRID_METRES) ?? 0.02;
  const [west, east] = around(lon, lonStep, metresPerDegree);
  return [Math.max(-180, west), Math.max(-80, south), Math.min(180, east), Math.min(84, north)];
}

/** The same for a projected box. Where the provider admits no box that wide, it is centred on the cell instead and may miss up to 50 m on a side. */
export function coarseProjected(e: number, n: number, radius: number, maxWidth: number): [number, number, number, number] {
  const grid = REQUEST_GRID_METRES;
  // Both shapes start from the same cell: two grids would narrow the position when a site is loaded at two radii.
  const [x, y] = [e, n].map(value => (Math.floor(value / grid) + 0.5) * grid);
  const reach = grid + 2 * radius <= maxWidth ? grid / 2 + radius : radius;
  return [x - reach, y - reach, x + reach, y + reach];
}
