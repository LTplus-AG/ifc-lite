/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light list of Measure tool modes and their translation keys so
 * `surface-commands-destinations.ts` does not pull angle/radius/distance
 * readout math and unit conversion tables into the startup bundle.
 */

import type { TranslationKey } from '@/i18n/en';
import type { MeasureMode } from '@/store/types';

/** The five measure modes in UI order, with their label keys. */
export const MEASURE_MODE_LABELS: ReadonlyArray<readonly [MeasureMode, TranslationKey]> = [
  ['drag', 'measure.mode.distance'],
  ['polyline', 'measure.mode.polyline'],
  ['angle', 'measure.mode.angle'],
  ['radius', 'measure.mode.radius'],
  ['point', 'measure.mode.point'],
];
