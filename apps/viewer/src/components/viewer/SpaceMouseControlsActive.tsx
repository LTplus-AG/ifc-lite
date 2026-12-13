/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lazy runtime component that mounts `useSpaceMouseControls` once awakened. */

import { useSpaceMouseControls, type UseSpaceMouseControlsParams } from './useSpaceMouseControls.js';

export function SpaceMouseControlsActive(props: UseSpaceMouseControlsParams) {
  useSpaceMouseControls(props);
  return null;
}
