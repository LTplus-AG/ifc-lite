/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useLens } from '@/hooks/useLens';

/** Active lens scene evaluation, loaded lazily once a lens is selected (#5877). */
export function LensRuntimeActive(): null {
  useLens();
  return null;
}
