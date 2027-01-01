/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';

/** Both shifts can coexist after federation. Profiles and level markers
 * must subtract the same total Y-up translation as the cut geometry. */
export function drawingRenderShift(ci: Pick<CoordinateInfo, 'wasmRtcOffset' | 'originShift'>): CoordinateInfo['originShift'] {
  return totalYupOffset(ci);
}
