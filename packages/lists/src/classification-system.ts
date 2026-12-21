/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Classification-system selection for `classification` columns and
 * conditions (#14403). An element can carry references from several systems
 * (Uniclass, OmniClass, eBKP, ...). `psetName` names the one system to read.
 * Empty or absent means every system, the behaviour saved lists have always
 * had. A system matches by whole name, ignoring case and surrounding spaces,
 * so "Uniclass" does not also pick up "Uniclass 2015".
 */

import type { ListClassificationRef } from './types.js';

/** The references a `classification` column or condition reads for `system`. */
export function classificationRefsInSystem(
  refs: readonly ListClassificationRef[],
  system: string | undefined,
): readonly ListClassificationRef[] {
  const wanted = system?.trim().toLowerCase();
  if (!wanted) return refs;
  return refs.filter((ref) => (ref.system ?? '').trim().toLowerCase() === wanted);
}
