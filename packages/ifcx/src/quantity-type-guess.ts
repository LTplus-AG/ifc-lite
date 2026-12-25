/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType } from '@ifc-lite/data';

const LENGTH_NAME_RE = /(Length|Width|Height|Depth|Thickness|Perimeter|Radius|Diameter)$/;

/**
 * What a quantity measures, judged by its name: IFCX holds a bare number. Whoever writes IFCX from a file that states
 * the type can compare, and note it where this would give another one (#14866).
 */
export function guessQuantityType(name: string, setName: string): QuantityType {
  if (name.endsWith('Volume')) return QuantityType.Volume;
  if (name.endsWith('Area')) return QuantityType.Area;
  if (name.endsWith('Count')) return QuantityType.Count;
  if (name.endsWith('Weight') || name.endsWith('Mass')) return QuantityType.Weight;
  if (LENGTH_NAME_RE.test(name)) return QuantityType.Length;
  // Standard Qto_* members are dimension-like by convention; a custom
  // set's unrecognized numeric (FireResistance: 60) must not pick up a
  // fabricated length unit in the viewer — Count renders unitless.
  return setName.startsWith('Qto_') ? QuantityType.Length : QuantityType.Count;
}
