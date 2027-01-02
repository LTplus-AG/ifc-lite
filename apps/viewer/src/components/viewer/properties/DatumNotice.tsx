/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useSyncExternalStore } from 'react';
import { resolveCrs } from '@ifc-lite/geo';
import { extractWktHorizontalCrs, extractWktSpatialMetadata } from '@ifc-lite/geo/wkt';
import type { ProjectedCRS } from '@ifc-lite/parser';
import { useTranslation } from '@/i18n';
import { subscribeCrsNetworkStarts } from '@/lib/geo/crs-network';
import { OPERATION_ACCURACY, SAMPLE_ERROR } from '@/lib/geo/datum-errors.generated';

interface DatumNoticeEntry {
  code: number | undefined;
  run: number;
  listeners: Set<() => void>;
  unsubNetwork?: () => void;
}

const datumNoticeEntries = new Map<string, DatumNoticeEntry>();

function datumNoticeKey(name: string | undefined, wkt: string | undefined): string {
  return JSON.stringify([name ?? '', wkt ?? '']);
}

function checkDatumNotice(
  key: string,
  entry: DatumNoticeEntry,
  name: string | undefined,
  wkt: string | undefined,
): void {
  const run = ++entry.run;
  void resolveCrs({ name, wkt }).then(transform => {
    if (datumNoticeEntries.get(key) !== entry || entry.run !== run) return;
    // A refusal has no transformer. Read the horizontal authority just
    // as the engine does, before falling back to the IFC display name.
    const horizontal = !transform && wkt ? extractWktHorizontalCrs(wkt) : undefined;
    const id = horizontal ? extractWktSpatialMetadata(horizontal).horizontalId : undefined;
    const code = transform?.epsg ?? Number((id ?? name)?.match(/EPSG[:\s]*(\d+)/i)?.[1]);
    const warn = transform ? transform.datumShift !== 'as-defined' : code === 2000 || code === 9311;
    const next = warn ? code : undefined;
    if (Object.is(entry.code, next)) return;
    entry.code = next;
    for (const listener of entry.listeners) listener();
  }).catch(error => console.warn('[georeference] Could not check the datum shift', error));
}

function subscribeDatumNotice(
  name: string | undefined,
  wkt: string | undefined,
  listener: () => void,
): () => void {
  const key = datumNoticeKey(name, wkt);
  let entry = datumNoticeEntries.get(key);
  if (!entry) {
    const created: DatumNoticeEntry = { code: undefined, run: 0, listeners: new Set() };
    entry = created;
    datumNoticeEntries.set(key, created);
    created.unsubNetwork = subscribeCrsNetworkStarts(() => checkDatumNotice(key, created, name, wkt));
    checkDatumNotice(key, created, name, wkt);
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) {
      entry.unsubNetwork?.();
      if (datumNoticeEntries.get(key) === entry) datumNoticeEntries.delete(key);
    }
  };
}

function getDatumNoticeCode(name: string | undefined, wkt: string | undefined): number | undefined {
  return datumNoticeEntries.get(datumNoticeKey(name, wkt))?.code;
}

/** Show the verdict of the active engine, including a loaded grid or a WKT override. */
export function DatumNotice({ crs }: { crs: Pick<ProjectedCRS, 'name' | 'wellKnownText'> }) {
  const { t } = useTranslation();
  const { name, wellKnownText: wkt } = crs;
  const subscribe = useCallback(
    (listener: () => void) => subscribeDatumNotice(name, wkt, listener),
    [name, wkt],
  );
  const getSnapshot = useCallback(
    () => getDatumNoticeCode(name, wkt),
    [name, wkt],
  );
  const code = useSyncExternalStore(subscribe, getSnapshot);
  if (code === undefined) return null;
  const error = SAMPLE_ERROR[code];
  const accuracy = OPERATION_ACCURACY[code];
  const message = code === 2000 ? t('properties.locationMap.missingOffsets')
    : code === 9311 ? t('properties.locationMap.missingRadius')
    : error ? t('properties.locationMap.sampleError', { error })
    : accuracy ? t('properties.locationMap.operationAccuracy', { accuracy })
    : t('properties.locationMap.unverifiedDatum');
  return <p role="alert" className="px-3 py-1 text-xs text-warn">{message}</p>;
}
