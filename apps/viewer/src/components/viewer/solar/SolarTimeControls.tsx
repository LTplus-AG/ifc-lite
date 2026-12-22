/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, useState } from 'react';
import { sunTimes } from '@ifc-lite/solar';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RangeInput } from '@/components/ui/range-input';
import { useTranslation } from '@/i18n';
import { MS_PER_MIN, studyClock } from '@/lib/solar-time';
import { useViewerStore } from '@/store';

const fieldClass = 'min-w-0 rounded border bg-background px-2 py-1.5';
/** `Input` brings a fixed height, a larger type size and a shadow; the panel's compact field keeps none of them. */
const inputClass = `${fieldClass} h-auto text-xs shadow-none`;

const seasonalDates = [
  { date: '03-20', label: 'viewportLighting.sunStudyControls.marchEquinox' },
  { date: '06-21', label: 'viewportLighting.sunStudyControls.juneSolstice' },
  { date: '09-22', label: 'viewportLighting.sunStudyControls.septemberEquinox' },
  { date: '12-21', label: 'viewportLighting.sunStudyControls.decemberSolstice' },
] as const;

const solarEvents = [
  { value: 'sunriseMs', label: 'viewportLighting.sunSkyPanel.sunStudy.readout.sunrise' },
  { value: 'solarNoonMs', label: 'viewportLighting.sunSkyPanel.sunStudy.readout.noon' },
  { value: 'sunsetMs', label: 'viewportLighting.sunSkyPanel.sunStudy.readout.sunset' },
] as const;

function editInstant(ms: number | null) {
  const state = useViewerStore.getState();
  state.setSolarPlaying(false);
  if (ms !== null) state.setSolarDateMs(ms);
}

export function SolarTimeControls() {
  const state = useViewerStore(useShallow((s) => ({
    solarDateMs: s.solarDateMs,
    solarClockMode: s.solarClockMode,
    solarTimeZone: s.solarTimeZone,
    solarTimeZoneOverride: s.solarTimeZoneOverride,
    solarSunInfo: s.solarSunInfo,
  })));
  const { t, locale } = useTranslation();
  const errorId = useId();
  const [invalidTime, setInvalidTime] = useState(false);
  const clock = studyClock(state);
  const instant = state.solarDateMs;
  const date = clock.date(instant);
  const time = clock.time(instant);
  const [start, end] = clock.bounds(instant);
  const lastMinute = Math.max(0, Math.ceil((end - start) / MS_PER_MIN) - 1);
  const info = state.solarSunInfo;
  const angles = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  // Convert the transit back to its UTC anchor day using the meridian offset.
  // A civil day without events can also occur when the clock skips an hour.
  const polarTimes = info && info.sunriseMs === null && info.sunsetMs === null
    ? sunTimes(new Date(info.solarNoonMs + info.longitude * 4 * MS_PER_MIN), info.latitude, info.longitude)
    : null;
  const clockLabel = state.solarClockMode === 'solar'
    ? t('viewportLighting.sunStudyControls.solarTime')
    : state.solarClockMode === 'site' && (state.solarTimeZoneOverride || state.solarTimeZone)
      ? `${state.solarTimeZoneOverride ?? state.solarTimeZone} · ${clock.label(instant)}`
      : clock.label(instant);
  const status = polarTimes?.alwaysUp ? t('viewportLighting.sunStudyControls.polarDay')
    : polarTimes?.alwaysDown ? t('viewportLighting.sunStudyControls.polarNight')
    : info && info.altitude < 0 ? t('viewportLighting.sunStudyControls.night') : null;

  function changeInstant(ms: number | null) {
    setInvalidTime(ms === null);
    editInstant(ms);
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1">
        {t('viewportLighting.sunStudyControls.clock')}
        <select className={fieldClass} value={state.solarClockMode} onChange={(event) => {
          const mode = event.currentTarget.value;
          if (mode === 'site' || mode === 'solar' || mode === 'utc') {
            const store = useViewerStore.getState();
            store.setSolarPlaying(false);
            store.setSolarClockMode(mode);
            setInvalidTime(false);
          }
        }}>
          <option value="site">{t('viewportLighting.sunStudyControls.siteTime')}</option>
          <option value="solar">{t('viewportLighting.sunStudyControls.solarTime')}</option>
          <option value="utc">{t('viewportLighting.sunSkyPanel.sunStudy.timezone.utc')}</option>
        </select>
      </label>
      {state.solarClockMode === 'site' && <TimeZoneOverride override={state.solarTimeZoneOverride} />}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1">
          {t('viewportLighting.sunSkyPanel.sunStudy.dateLabel')}
          <Input type="date" className={inputClass} value={date} aria-invalid={invalidTime}
            aria-describedby={invalidTime ? errorId : undefined}
            onChange={(event) => changeInstant(clock.compose(event.currentTarget.value, time))} />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          {t('viewportLighting.sunSkyPanel.sunStudy.timeLabel')}
          <Input type="time" className={inputClass} value={time} aria-invalid={invalidTime}
            aria-describedby={invalidTime ? errorId : undefined}
            onChange={(event) => changeInstant(clock.compose(date, event.currentTarget.value))} />
        </label>
      </div>
      {invalidTime && <p id={errorId} role="alert" className="text-warn">{t('viewportLighting.sunStudyControls.unavailableTime')}</p>}
      <label className="flex flex-col gap-1">
        <span className="flex flex-wrap justify-between gap-x-2">
          {t('viewportLighting.sunStudyControls.scrub')}
          <span className="tabular-nums text-muted-foreground">{clockLabel}</span>
        </span>
        <RangeInput min={0} max={lastMinute} step={1}
          value={Math.min(lastMinute, Math.max(0, Math.floor((instant - start) / MS_PER_MIN)))}
          aria-label={t('viewportLighting.sunStudyControls.scrub')} aria-valuetext={`${time} ${clockLabel}`}
          onChange={(event) => changeInstant(start + Number(event.currentTarget.value) * MS_PER_MIN)} />
      </label>
      <div className="flex flex-wrap gap-1">
        <Button type="button" variant="outline" size="segment" className="min-h-7" onClick={() => changeInstant(clock.compose(clock.date(Date.now()), time))}>
          {t('viewportLighting.sunStudyControls.today')}
        </Button>
        <Button type="button" variant="outline" size="segment" className="min-h-7" onClick={() => changeInstant(Date.now())}>
          {t('viewportLighting.sunStudyControls.now')}
        </Button>
        <select className="min-h-7 max-w-full rounded border bg-background px-1 py-1" value=""
          aria-label={t('viewportLighting.sunStudyControls.seasonalDates')} onChange={(event) => {
            if (event.currentTarget.value) changeInstant(clock.compose(`${date.slice(0, -6)}-${event.currentTarget.value}`, time));
          }}>
          <option value="" disabled>{t('viewportLighting.sunStudyControls.seasonalDates')}</option>
          {seasonalDates.map((item) => <option key={item.date} value={item.date}>{t(item.label)}</option>)}
        </select>
      </div>
      <fieldset aria-label={t('viewportLighting.sunStudyControls.sunEvents')} className="grid grid-cols-3 gap-1">
        {solarEvents.map(({ value, label }) => {
          const ms = info?.[value] ?? null;
          return (
            <Button key={value} type="button" variant="outline" size="segment" disabled={ms === null}
              className="flex h-full flex-col gap-0 whitespace-normal py-1"
              onClick={() => changeInstant(ms)}>
              {t(label)} <span className="tabular-nums">{ms === null ? '—' : clock.time(ms)}</span>
            </Button>
          );
        })}
      </fieldset>
      {status && <p className="text-muted-foreground">{status}</p>}
      {info && (
        <dl className="grid grid-cols-2 gap-x-2 tabular-nums">
          <dt className="text-muted-foreground">{t('viewportLighting.sunSkyPanel.sunStudy.readout.azimuth')}</dt>
          <dd className="text-right">{angles.format(info.azimuth)}°</dd>
          <dt className="text-muted-foreground">{t('viewportLighting.sunSkyPanel.sunStudy.readout.altitude')}</dt>
          <dd className="text-right">{angles.format(info.altitude)}°</dd>
        </dl>
      )}
    </div>
  );
}

function TimeZoneOverride({ override }: { override: string | null }) {
  const errorId = useId();
  const detected = useViewerStore(s => s.solarTimeZone);
  const [edit, setEdit] = useState({ override, value: override ?? '' });
  const draft = edit.override === override ? edit.value : override ?? '';
  const [invalid, setInvalid] = useState(false);
  const { t } = useTranslation();

  function apply() {
    const value = draft.trim();
    const state = useViewerStore.getState();
    state.setSolarPlaying(false);
    if (value) {
      try {
        // Intl also accepts numeric offsets. The override is a named zone.
        if (/^[+-]/.test(value)) {
          setInvalid(true);
          return;
        }
        new Intl.DateTimeFormat(undefined, { timeZone: value });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        setInvalid(true);
        return;
      }
    }
    setInvalid(false);
    setEdit({ override: value || null, value });
    state.setSolarTimeZoneOverride(value || null);
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-1">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          {t('viewportLighting.sunStudyControls.timeZoneOverride')}
          <Input type="text" className={inputClass} name="solarTimeZone" placeholder={detected ?? t('viewportLighting.sunSkyPanel.sunStudy.timezone.utc')} value={draft}
            spellCheck={false} autoCapitalize="none" autoComplete="off" aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(event) => {
              useViewerStore.getState().setSolarPlaying(false);
              setEdit({ override, value: event.currentTarget.value });
              setInvalid(false);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                apply();
              }
            }} />
        </label>
        <Button type="button" variant="outline" size="segment" className="min-h-7" onClick={apply}>
          {t('viewportLighting.sunStudyControls.applyZone')}
        </Button>
        {override && <Button type="button" variant="outline" size="segment" className="min-h-7" onClick={() => {
          const state = useViewerStore.getState();
          state.setSolarPlaying(false);
          state.setSolarTimeZoneOverride(null);
          setEdit({ override: null, value: '' });
          setInvalid(false);
        }}>
          {t('viewportLighting.sunStudyControls.clearZone')}
        </Button>}
      </div>
      {invalid && <p id={errorId} role="alert" className="text-warn">{t('viewportLighting.sunStudyControls.invalidZone')}</p>}
    </div>
  );
}
