/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export interface Shift {
  operations: string[];
  towgs84: number[];
  meridian?: number;
}

/** Keep the projection, units and grid requirement intact. */
export function replaceShift(def: string, shift: Shift): string {
  if (def.includes('+nadgrids=@null')) throw new Error('Cannot override a null grid');
  const term = '+towgs84=' + shift.towgs84.join(',');
  const result = def.includes('+towgs84=')
    ? def.replace(/\+towgs84=\S+/, term)
    : def + ' ' + term;
  if (shift.meridian === undefined) return result;
  return result.replace(/\s\+pm=\S+/, '') + ' +pm=' + shift.meridian;
}
