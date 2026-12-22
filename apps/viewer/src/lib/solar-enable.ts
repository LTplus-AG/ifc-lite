/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { posthog } from '@/lib/analytics';
import { useViewerStore } from '@/store';

export function setStudyEnabled(enabled: boolean) {
  const state = useViewerStore.getState();
  if (state.solarEnabled === enabled) return;
  state.setSolarEnabled(enabled);
  if (enabled) {
    posthog.capture('solar_analysis_run', {
      sweep_mode: state.solarSweepMode,
      clock_mode: state.solarClockMode,
      use_local_time: state.solarClockMode !== 'utc',
      data_source: state.cesiumDataSource,
    });
  }
}
