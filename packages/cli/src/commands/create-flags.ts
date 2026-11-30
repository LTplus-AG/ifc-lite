/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Element parameters given as one number each (`--height 3`). */
export const CREATE_NUMBER_FLAGS = [
  '--height', '--thickness', '--width', '--depth', '--length',
  '--radius', '--wall-thickness', '--diameter',
  '--overall-width', '--overall-depth', '--web-thickness', '--flange-thickness',
  '--fillet-radius', '--flange-width',
  '--number-of-risers', '--riser-height', '--tread-length',
  '--slope', '--overhang', '--rise', '--direction',
  '--xdim', '--ydim',
];

/** Element parameters given as text (`--name "Wall A"`). */
export const CREATE_TEXT_FLAGS = ['--name', '--description', '--object-type', '--tag', '--long-name',
  '--predefined-type', '--operation-type', '--partitioning-type', '--proxy-type'];

/**
 * Every `create` flag that takes a value, so the value is never read as the
 * element type: `create --out wall.ifc wall` read `wall.ifc` as the type (#12143).
 */
export const CREATE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  ...CREATE_NUMBER_FLAGS, ...CREATE_TEXT_FLAGS,
  '--out', '--viewer', '--project', '--storey', '--elevation', '--pset', '--qset', '--material',
  '--wall-id', '--start', '--end', '--position', '--color',
]);
