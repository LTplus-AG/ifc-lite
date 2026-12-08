/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Row } from '@ifc-lite/flow';
import { useTranslation } from '@/i18n/useTranslation';
import { InfluxHistory } from './InfluxHistory';

/** One element's latest reading, timestamp and history line. */
export function InfluxReading({ name, globalId, row, history, unit }: { name: string; globalId: string; row: Row; history: readonly Row[]; unit: string }) {
  const { t, locale } = useTranslation();
  return <div className="rounded border p-3 space-y-2">
    <h3 className="font-semibold break-words">{name}</h3>
    <p className="text-lg font-semibold">{t('influx.latest', { value: Number(row._value).toLocaleString(locale), unit })}</p>
    <p className="break-all text-xs text-muted-foreground">{globalId}</p>
    <InfluxHistory rows={history} name={name} />
    <p className="text-xs text-muted-foreground">{t('influx.timestamp', { time: String(row._time) })}</p>
  </div>;
}
