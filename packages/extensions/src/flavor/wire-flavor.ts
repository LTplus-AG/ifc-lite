/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Flavor } from './types.js';

type Defaulted = 'lenses' | 'savedQueries' | 'keybindings' | 'layout' | 'settings';
export type WireFlavor = Omit<Flavor, Defaulted> & Partial<Pick<Flavor, Defaulted>>;

/** The wire format permits omissions. Downstream consumers require these collections. */
export function withFlavorDefaults(input: WireFlavor): Flavor {
  return {
    ...input,
    lenses: input.lenses ?? [],
    savedQueries: input.savedQueries ?? [],
    keybindings: input.keybindings ?? [],
    layout: input.layout ?? { state: {} },
    settings: input.settings ?? {},
  };
}
