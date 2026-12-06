/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';

/**
 * One-way boolean latch without `useEffect`: once `active` becomes `true`,
 * stays `true` for the rest of the component's lifetime so lazy runtime hosts
 * mount on first activation and remain mounted to clean up on deactivation.
 */
export function useLatch(active: boolean): boolean {
  const [latched, setLatched] = useState(active);
  if (active && !latched) setLatched(true);
  return latched || active;
}
