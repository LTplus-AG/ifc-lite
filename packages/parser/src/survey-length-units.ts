/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Survey units used by projected CRSs in the bundled EPSG index (#14603).
 * The names come from the extents table. Use the index's +to_meter precision
 * where available so the STEP conversion factor can be checked on export.
 * The Rust reader uses the same factors in rust/core/src/unit_labels.rs.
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
