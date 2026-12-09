/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TitleBlockField } from '@ifc-lite/drawing-2d';

/**
 * A title block field whose text the user owns (#12572): typed (`manual`), or
 * holding text with no `manual` flag at all, which is a sheet saved before the
 * flag existed, where only the user could have written it. Auto-population
 * never replaces such a field.
 */
export function isUserTitleBlockText(field: TitleBlockField): boolean {
  return field.manual === true || (field.manual === undefined && field.value !== '');
}

/**
 * Whether auto-population must leave `field` as stored. The read-only Scale
 * ships non-empty, so for it only an explicit `manual` protects the text.
 */
export function keepsAutoText(field: TitleBlockField): boolean {
  return field.manual === true || (field.autoPopulateSource !== 'drawing.scale' && isUserTitleBlockText(field));
}
