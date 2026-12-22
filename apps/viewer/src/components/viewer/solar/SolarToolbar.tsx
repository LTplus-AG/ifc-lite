/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useShallow } from 'zustand/react/shallow';
import { Settings2, Pause, Play, StepBack, StepForward } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { RangeInput } from '@/components/ui/range-input';
import { useTranslation } from '@/i18n';
import { MS_PER_DAY, MS_PER_MIN, studyClock } from '@/lib/solar-time';
import { useViewerStore } from '@/store';

function step(direction: -1 | 1) {
  const state = useViewerStore.getState();
  const clock = studyClock(state);
  const current = state.solarDateMs;
  state.setSolarPlaying(false);
  if (state.solarSweepMode === 'day') {
    state.setSolarDateMs(current + direction * 15 * MS_PER_MIN);
    return;
  }
  const date = new Date(`${clock.date(current)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + direction);
  const next = clock.compose(date.toISOString().split('T')[0], clock.time(current));
  // A civil clock can skip the target wall time during a DST transition.
  state.setSolarDateMs(next ?? current + direction * MS_PER_DAY);
}

export function SolarTransport() {
  const playing = useViewerStore((s) => s.solarPlaying);
  const togglePlaying = useViewerStore((s) => s.toggleSolarPlaying);
  const { t } = useTranslation();
  return (
    <fieldset aria-label={t('viewportLighting.sunStudyControls.playback')} className="flex items-center gap-1">
      <IconButton size="icon-sm" type="button" label={t('viewportLighting.sunStudyControls.stepBack')} onClick={() => step(-1)}>
        <StepBack />
      </IconButton>
      <IconButton size="icon-sm" type="button" label={playing ? t('viewportLighting.sunSkyPanel.sunStudy.pauseAria') : t('viewportLighting.sunSkyPanel.sunStudy.playAria')} onClick={togglePlaying}>
        {playing ? <Pause /> : <Play />}
      </IconButton>
      <IconButton size="icon-sm" type="button" label={t('viewportLighting.sunStudyControls.stepForward')} onClick={() => step(1)}>
        <StepForward />
      </IconButton>
    </fieldset>
  );
}

export function SolarToolbar() {
  const state = useViewerStore(useShallow(s => ({
    solarClockMode: s.solarClockMode, solarTimeZone: s.solarTimeZone,
    solarTimeZoneOverride: s.solarTimeZoneOverride, solarSunInfo: s.solarSunInfo,
    solarDateMs: s.solarDateMs, solarEnabled: s.solarEnabled,
  })));
  const { t } = useTranslation();
  if (!state.solarEnabled) return null;
  const clock = studyClock(state);
  const instant = state.solarDateMs;
  const [start, end] = clock.bounds(instant);
  const time = clock.time(instant);
  const title = t('viewportLighting.sunSkyPanel.sunStudy.title');
  return (
    <fieldset aria-label={title} className="pointer-events-auto flex max-w-full items-center gap-2 rounded-md border bg-background/95 px-2 py-1 text-xs tabular-nums shadow-sm">
      <span className="hidden sm:inline">{clock.date(instant)}</span>
      <SolarTransport />
      <span>{time}</span>
      <RangeInput aria-label={t('viewportLighting.sunStudyControls.scrub')} aria-valuetext={time}
        className="w-36 min-w-10" min={0} max={Math.ceil((end - start) / MS_PER_MIN) - 1}
        value={Math.floor((instant - start) / MS_PER_MIN)} onChange={event => {
          const store = useViewerStore.getState();
          store.setSolarPlaying(false);
          store.setSolarDateMs(start + Number(event.currentTarget.value) * MS_PER_MIN);
        }} />
      <IconButton size="icon-sm" type="button" label={title} onClick={() => useViewerStore.getState().openWorkspacePanel('environment')}>
        <Settings2 />
      </IconButton>
    </fieldset>
  );
}
