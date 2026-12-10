/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Runtime flag gate for `?perf.unbounded=1` unbounded local IFC streaming. */

import { readPerfFlag } from '../perf/flags.js';

export function isUnboundedModeEnabled(): boolean {
  const raw = readPerfFlag('unbounded');
  return raw === true || raw === 1 || raw === '1' || raw === 'true';
}
