/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import { ifcToViewerAxes } from '@/lib/geo/coordinate-frame';

/**
 * The Y-up shift between world space and the render frame a section drawing
 * lives in: the WASM mesh path subtracts the RTC offset in IFC Z-up (converted
 * here to Y-up), the TS path subtracts `originShift`, already Y-up. The
 * section's profile lines and its storey level markers both take it, so they
 * land in one frame.
 */
export function drawingRenderShift(ci: Pick<CoordinateInfo, 'wasmRtcOffset' | 'originShift'>) {
  return ci.wasmRtcOffset ? ifcToViewerAxes(ci.wasmRtcOffset) : ci.originShift;
}
