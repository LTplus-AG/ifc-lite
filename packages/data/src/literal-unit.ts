/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StringTable } from './string-table.js';

// Keep positive IDs for STEP unit entities and -1 for no unit. IFCX spells
// a literal unit symbol rather than referring to an IFC entity.
export function literalUnitId(symbol: string, strings: StringTable): number {
  return -2 - strings.intern(symbol);
}

export function readLiteralUnit(id: number | undefined, strings: StringTable): string | undefined {
  return id !== undefined && id <= -2 ? strings.get(-2 - id) : undefined;
}
