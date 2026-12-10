/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSolarEnvironment, type SolarEnvironmentGeoref } from '@/hooks/useSolarEnvironment';
import { useSolarSweep } from '@/hooks/useSolarSweep';

export interface SolarStudyActiveProps {
  georef: SolarEnvironmentGeoref | null;
}

export function SolarStudyActive({ georef }: SolarStudyActiveProps): null {
  useSolarEnvironment(georef);
  useSolarSweep();
  return null;
}
