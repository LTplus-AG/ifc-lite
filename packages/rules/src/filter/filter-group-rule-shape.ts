/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure data shape and constructor for `GroupRule` (`IfcGroup` membership).
 * Kept separate from `filter-group-rule.ts` so callers that only parse or
 * construct rule shapes (e.g. search slice state) do not pull `@ifc-lite/parser`
 * `expandTypes` and the generated entity tables into startup bundles.
 */

import type { ClassificationOp, TextKind } from './filter-operator-types.js';

export interface GroupRule {
  kind: 'group';
  /** Only groups of this IFC class or a subclass, e.g. `IfcSystem`. Absent = any `IfcGroup`. */
  groupClass?: string;
  op: ClassificationOp;
  /** Matched against each group's Name. Ignored for `isSet` / `isNotSet`. */
  value: string;
  /** How `value` reads. Only consulted by the `matches` / `notMatches` ops. */
  valueKind?: TextKind;
}

export function groupRule(
  op: ClassificationOp,
  value: string,
  groupClass?: string,
  valueKind?: TextKind,
): GroupRule {
  return {
    kind: 'group',
    ...(groupClass ? { groupClass } : {}),
    op,
    value,
    ...(valueKind ? { valueKind } : {}),
  };
}
