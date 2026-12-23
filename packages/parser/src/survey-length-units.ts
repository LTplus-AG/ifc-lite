/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The length units of projected coordinate reference systems in the EPSG dataset that are neither SI metres nor in
 * `CONVERSION_BASED_UNIT_FACTORS`: their EPSG name in upper case, and the metres one of them makes (#14603).
 *
 * The factors are the ones the bundled index carries (`+to_meter` in `packages/data`), and
 * `apps/viewer/src/lib/geo/epsg-map-unit.test.ts` checks every projected system of that index against this table.
 * Each national foot has its own ratio, so a label must name the nation: `SURVEY FOOT` alone matches nothing here.
 *
 * Twin of `SURVEY_LENGTH_UNITS` in rust/core/src/unit_labels.rs, pinned by the shared vectors in
 * rust/core/tests/fixtures/georef_vectors.json.
 */
export const SURVEY_LENGTH_UNITS: ReadonlyArray<readonly [name: string, metres: number]> = [
  ["CLARKE'S FOOT", 0.3047972654],
  ["CLARKE'S YARD", 0.9143917962],
  ["CLARKE'S LINK", 0.201166195164],
  ['INDIAN YARD', 0.914398530744441],
  ['BRITISH FOOT (SEARS 1922)', 0.304799471538676],
  ['BRITISH YARD (SEARS 1922)', 0.914398414616029],
  ['BRITISH CHAIN (SEARS 1922)', 20.1167651215526],
  ['BRITISH CHAIN (SEARS 1922 TRUNCATED)', 20.116756],
  ['GOLD COAST FOOT', 0.304799710181509],
  ['LINK', 0.201168],
  ['GERMAN LEGAL METRE', 1.0000135965],
];

/** `name` as the label readers compare it: letters and digits only. */
export const foldUnitLabel = (name: string): string => name.toUpperCase().replace(/[^A-Z0-9]/g, '');
