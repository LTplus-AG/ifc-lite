/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Mode } from '../world/contract.js';

/** Ticks the button of this mode. A visitor's click has done that already; it goes back if the mode cannot be had. */
export function tick(buttons: Iterable<Pick<HTMLInputElement, 'value' | 'checked'>>, mode: Mode): void {
  for (const button of buttons) if (button.value === mode && !button.checked) button.checked = true;
}
