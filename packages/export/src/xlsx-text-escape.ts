/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An underscore that starts what a reader decodes to one character, `_x0041_`
 * to `A`. A carriage return counts as the closing underscore, because writers
 * store it as `_x000D_`.
 */
const ESCAPE_LOOKALIKE = /_(?=x[0-9A-Fa-f]{4}[_\r])/g;

/**
 * Text for a worksheet cell in which `_xHHHH_` is meant literally: its first
 * underscore is written as `_x005F_`, as OOXML asks for, also in overlapping
 * text such as `_x0041_x0042_`. Without it, an element named `a_x0041_b` would
 * be read back as `aAb`. Apply it last, after `clampXlsxCellText`, because the
 * cell limit counts the decoded text.
 */
export function escapeXlsxCellText(text: string): string {
  return text.replace(ESCAPE_LOOKALIKE, '_x005F_');
}
