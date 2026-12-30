/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { paramRecord } from './inputs-hash.js';

/** The nodes a stored value refers to: its own, and those in the values of a slot, which can hold slot values themselves. */
export function valueRefs(value: unknown): string[] {
  const refs: string[] = [];
  const open = new Set([value]);
  for (const next of open) {
    const { ref, values } = paramRecord(next) ?? {};
    if (typeof ref === 'string') refs.push(ref);
    for (const inner of Object.values(paramRecord(values) ?? {})) open.add(inner);
  }
  return refs;
}
