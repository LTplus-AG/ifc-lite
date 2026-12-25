/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Row } from '@ifc-lite/flow';
import { type fetchInfluxReadings, InfluxRequestError, matchInfluxSeries } from '@ifc-lite/flow-nodes/influx';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { MATCH_ATTRIBUTES, readInfluxConfig, saveInfluxConfig, textConfigFields, type InfluxConfig } from '@/lib/influx/config';
import { loadInfluxReadings } from '@/lib/influx/load-readings';
import { parseLocalRange } from '@/lib/influx/range';
import { sensorsInSpace } from '@/lib/influx/spaceSensors';
import { influxMatchKey, influxTargets, type InfluxTarget } from '@/lib/influx/targets';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { InfluxReading } from './InfluxReading';

const responseColumns = new Set(['result', 'table', '_start', '_stop', '_time', '_value', '_measurement', '_field']);

type Readings = Awaited<ReturnType<typeof fetchInfluxReadings>>;
const errorKeys = { config: 'influx.error.config', network: 'influx.error.network', http: 'influx.error.http', data: 'influx.error.data' } as const;

export function InfluxPanel() {
  const { t } = useTranslation();
  const [config, setConfig] = useState(readInfluxConfig);
  // Deliberately local state: never enters the persisted viewer store or Flow.
  const [token, setToken] = useState('');
  // Local datetime-local values; both blank means the default last hour.
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  // A half-typed control keeps value '' and fires no event, so badInput is read at load time.
  const startInput = useRef<HTMLInputElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<Readings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const request = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const models = useViewerStore(s => s.models);
  const ifcDataStore = useViewerStore(s => s.ifcDataStore);
  const mutationViews = useViewerStore(s => s.mutationViews);
  // Views mutate in place (deletes, containment edits, Name edits) and only bump the version.
  const mutationVersion = useViewerStore(s => s.mutationVersion);
  const selectedId = useViewerStore(s => s.selectedEntityId);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- influxTargets reads exactly these from the live state, and the views are edited in place
  const targets = useMemo(() => influxTargets(useViewerStore.getState()), [models, ifcDataStore, mutationViews, mutationVersion]);
  const matchKey = useMemo(() => influxMatchKey(config.matchAttribute), [config.matchAttribute]);
  const joined = useMemo(() => data ? matchInfluxSeries(data.latest, targets, matchKey) : null, [data, targets, matchKey]);
  const selected = selectedId === null ? null : resolveEntityRef(selectedId);
  const match = joined?.matched.find(item => item.target.modelId === selected?.modelId && item.target.expressId === selected?.expressId);
  const historyByKey = useMemo(() => {
    const byKey = new Map<string, Row[]>();
    for (const row of data?.history.rows ?? []) {
      const key = String(row[config.guidTag]);
      const list = byKey.get(key);
      if (list) list.push(row); else byKey.set(key, [row]);
    }
    return byKey;
  }, [data, config.guidTag]);
  const historyOf = (target: InfluxTarget) => historyByKey.get(matchKey(target)) ?? [];
  // Readings of sensors contained in a selected IfcSpace (#11992).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `selected` is rebuilt every render, so its two ids key it; containment is read from views edited in place
  const contained = useMemo(() => sensorsInSpace(useViewerStore.getState(), selected, targets), [selected?.modelId, selected?.expressId, targets, mutationViews, mutationVersion]);
  const sensorReadings = joined ? joined.matched.filter(item => contained.includes(item.target)) : [];

  useEffect(() => () => { generation.current++; request.current?.abort(); }, []);
  function invalidate() {
    generation.current++;
    request.current?.abort();
    setData(null);
    setBusy(false);
    setError(null);
  }
  function change(key: keyof InfluxConfig, value: string) {
    invalidate();
    setConfig(previous => ({ ...previous, [key]: value }));
  }
  async function load() {
    invalidate();
    const parsed = parseLocalRange(rangeStart, rangeEnd, { start: startInput.current?.validity.badInput, end: endInput.current?.validity.badInput });
    if ('error' in parsed) { setError(parsed.error); return; }
    const current = generation.current;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      try { saveInfluxConfig(config, token); }
      catch { setError('influx.error.storage'); return; }
      const readings = await loadInfluxReadings(config, token, controller.signal, parsed.range);
      if (current === generation.current) setData(readings);
    } catch (cause) {
      if (current === generation.current) setError(errorKeys[cause instanceof InfluxRequestError ? cause.kind : 'data']);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return <section aria-label={t('influx.title')} className="h-full overflow-auto p-4 @max-3xs/panel:px-2 space-y-4 text-sm wrap-anywhere">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{t('influx.title')}</h2><span className="rounded bg-muted px-2 py-1 text-xs">{t('influx.experimental')}</span></div>
    <p className="text-muted-foreground">{t('influx.help')}</p>
    <details open={!data} className="space-y-3">
      <summary className="cursor-pointer">{t('influx.experimental')}</summary>
      <div className="grid grid-cols-1 gap-2">
        {textConfigFields.map(key => <label key={key} className="grid min-w-0 gap-1">{t(`influx.${key}`)}
          <Input type={key === 'url' ? 'url' : 'text'} className="min-w-0" value={config[key]} onChange={event => change(key, event.target.value)} autoComplete="off" />
        </label>)}
        <label className="grid min-w-0 gap-1">{t('influx.token')}<Input type="password" className="min-w-0" value={token} onChange={event => { invalidate(); setToken(event.target.value); }} autoComplete="off" /></label>
        <div className="grid min-w-0 gap-1">{t('influx.matchAttribute')}
          <SegmentedControl className="min-w-0 max-w-full flex-wrap" label={t('influx.matchAttribute')} value={config.matchAttribute} options={MATCH_ATTRIBUTES.map(value => ({ value, label: value }))} onValueChange={value => change('matchAttribute', value)} />
        </div>
      </div>
    </details>
    <div className="grid grid-cols-1 gap-2">
      <label className="grid min-w-0 gap-1">{t('influx.rangeStart')}<Input ref={startInput} type="datetime-local" className="min-w-0 max-w-full" value={rangeStart} onChange={event => { invalidate(); setRangeStart(event.target.value); }} /></label>
      <label className="grid min-w-0 gap-1">{t('influx.rangeEnd')}<Input ref={endInput} type="datetime-local" className="min-w-0 max-w-full" value={rangeEnd} onChange={event => { invalidate(); setRangeEnd(event.target.value); }} /></label>
    </div>
    <p className="text-xs text-muted-foreground">{t('influx.bounds')}</p>
    <Button onClick={() => void load()} disabled={busy}>{t(busy ? 'influx.loading' : 'influx.load')}</Button>
    {error && <p role="alert" className="text-destructive">{t(error)}</p>}
    {data && <>
      <output className="block">{t('influx.loaded', { samples: data.history.rows.length })}</output>
      {data.history.rows.length === 0 && <p>{t('influx.noSamples')}</p>}
      {match ? <InfluxReading name={match.target.Name} globalId={match.target.GlobalId} row={match.row} history={historyOf(match.target)} unit={config.unit} /> : contained.length ? null : <p>{t('influx.select')}</p>}
      {contained.length > 0 ? <div className="space-y-2">
        <h3 className="font-semibold">{t('influx.contained', { count: contained.length })}</h3>
        {sensorReadings.map(item => <InfluxReading key={`${item.target.modelId}:${item.target.expressId}`} name={item.target.Name} globalId={item.target.GlobalId} row={item.row} history={historyOf(item.target)} unit={config.unit} />)}
        {contained.length > sensorReadings.length && <p className="text-xs text-muted-foreground">{t('influx.containedMissing', { count: contained.length - sensorReadings.length })}</p>}
      </div> : null}
      {(['unmatched', 'ambiguous'] as const).map(kind => <div key={kind}>
        <h3 className="font-semibold">{t(`influx.${kind}`, { count: joined?.[kind].length ?? 0 })}</h3>
        <ul className="space-y-1 text-xs break-all">{joined?.[kind].length ? joined[kind].map((row, index) => <li key={index}>{JSON.stringify(Object.fromEntries(Object.entries(row).filter(([key]) => !responseColumns.has(key))))}</li>) : <li>{t('influx.none')}</li>}</ul>
      </div>)}
    </>}
  </section>;
}
