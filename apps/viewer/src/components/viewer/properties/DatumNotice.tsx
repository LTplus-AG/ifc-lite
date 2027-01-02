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

export function knownDatumErrorMetres(code: number): number | undefined {
  const sample = SAMPLE_ERROR[code];
  const accuracy = OPERATION_ACCURACY[code];
  const validSample = typeof sample === 'number' && Number.isFinite(sample) && sample > 0 ? sample : undefined;
  const validAccuracy = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0 ? accuracy : undefined;
  if (validSample === undefined && validAccuracy === undefined) return undefined;
  return Math.max(validSample ?? 0, validAccuracy ?? 0);
}

export function isRefusedDatumCode(code: number | undefined): boolean {
  return code === 2000 || code === 9311;
}

/** Match the engine's horizontal WKT precedence before falling back to the IFC display name. */
export function refusedDatumCode(crs: { name?: string; wellKnownText?: string }): number | undefined {
  const horizontal = crs.wellKnownText ? extractWktHorizontalCrs(crs.wellKnownText) : undefined;
  const id = horizontal ? extractWktSpatialMetadata(horizontal).horizontalId : undefined;
  const code = Number((id ?? crs.name)?.match(/EPSG[:\s]*(\d+)/i)?.[1]);
  return isRefusedDatumCode(code) ? code : undefined;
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
    const next = transform
      ? (transform.datumShift !== 'as-defined'
        ? (transform.epsg ?? Number(name?.match(/EPSG[:\s]*(\d+)/i)?.[1]))
        : undefined)
      : refusedDatumCode({ name, wellKnownText: wkt });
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

/** Subscribe to the active engine's datum-notice EPSG code for `crs` (undefined when exact or absent). */
export function useDatumNoticeCode(
  crs: Pick<ProjectedCRS, 'name' | 'wellKnownText'> | undefined,
): number | undefined {
  const name = crs?.name;
  const wkt = crs?.wellKnownText;
  const active = Boolean(name?.trim() || wkt?.trim());
  const subscribe = useCallback(
    (listener: () => void) => (active ? subscribeDatumNotice(name, wkt, listener) : () => {}),
    [active, name, wkt],
  );
  const getSnapshot = useCallback(
    () => (active ? getDatumNoticeCode(name, wkt) : undefined),
    [active, name, wkt],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Show the verdict of the active engine, including a loaded grid or a WKT override. */
export function DatumNotice({ crs, className = 'px-3 py-1' }: {
  crs: Pick<ProjectedCRS, 'name' | 'wellKnownText'>;
  className?: string;
}) {
  const { t } = useTranslation();
  const code = useDatumNoticeCode(crs);
  if (code === undefined) return null;
  const metres = knownDatumErrorMetres(code);
  const message = isRefusedDatumCode(code)
    ? t('properties.locationMap.unsupportedCoordinateSystem')
    : metres !== undefined
      ? t('properties.locationMap.knownDatumError', { metres })
      : t('properties.locationMap.unknownDatumError');
  return <p role="alert" className={[className, 'text-xs text-warn'].filter(Boolean).join(' ')}>{message}</p>;
}
