/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useSyncExternalStore } from 'react';
import { resolveCrs, type CrsDatumShift, type CrsTransformer } from '@ifc-lite/geo';
import { extractWktHorizontalCrs, extractWktSpatialMetadata } from '@ifc-lite/geo/wkt';
import type { ProjectedCRS } from '@ifc-lite/parser';
import { formatLocaleNumber, useTranslation } from '@/i18n';
import { crsNetworkStarts, subscribeCrsNetworkStarts } from '@/lib/geo/crs-network';
import { OPERATION_ACCURACY, SAMPLE_ERROR } from '@/lib/geo/datum-errors.generated';

interface DatumNoticeSnapshot {
  readonly code: number;
  readonly shift: CrsDatumShift | undefined;
}

interface DatumNoticeEntry {
  snapshot: DatumNoticeSnapshot | undefined;
  run: number;
  listeners: Set<() => void>;
  unsubNetwork?: () => void;
}

const datumNoticeEntries = new Map<string, DatumNoticeEntry>();

function datumNoticeKey(name: string | undefined, wkt: string | undefined): string {
  return JSON.stringify([name ?? '', wkt ?? '']);
}

export function knownDatumErrorMetres(code: number, shift?: CrsDatumShift): number | undefined {
  const sample = SAMPLE_ERROR[code];
  const validSample = typeof sample === 'number' && Number.isFinite(sample) && sample > 0 ? sample : undefined;
  // For unmeasured `grid-unavailable` CRSs (e.g. unshifted compounds like
  // EPSG:6190, EPSG:7405, EPSG:9920), OPERATION_ACCURACY describes a shifted
  // operation that is not running; only include it when the active operation
  // has a direct sample measurement (e.g. NAD83 zero-translation EPSG:26902).
  const accuracy = shift === 'grid-unavailable' && validSample === undefined ? undefined : OPERATION_ACCURACY[code];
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

function computeDatumNoticeSnapshot(
  transform: CrsTransformer | null,
  name: string | undefined,
  wkt: string | undefined,
): DatumNoticeSnapshot | undefined {
  if (transform) {
    if (transform.datumShift === 'as-defined') return undefined;
    const code = transform.epsg ?? Number(name?.match(/EPSG[:\s]*(\d+)/i)?.[1]);
    return { code, shift: transform.datumShift };
  }
  const refused = refusedDatumCode({ name, wellKnownText: wkt });
  return refused !== undefined ? { code: refused, shift: undefined } : undefined;
}

function applyDatumNoticeSnapshot(
  entry: DatumNoticeEntry,
  next: DatumNoticeSnapshot | undefined,
): void {
  if (Object.is(entry.snapshot?.code, next?.code) && Object.is(entry.snapshot?.shift, next?.shift)) return;
  entry.snapshot = next;
  for (const listener of entry.listeners) listener();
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
    applyDatumNoticeSnapshot(entry, computeDatumNoticeSnapshot(transform, name, wkt));
  }).catch(error => console.warn('[georeference] Could not check the datum shift', error));
}

/** Sync an active datum notice with the exact transformer a projection just resolved. */
export function syncDatumNotice(
  crs: Pick<ProjectedCRS, 'name' | 'wellKnownText'> | undefined,
  transform: CrsTransformer | null,
): void {
  if (!crs) return;
  const key = datumNoticeKey(crs.name, crs.wellKnownText);
  const entry = datumNoticeEntries.get(key);
  if (!entry) return;
  entry.run += 1;
  applyDatumNoticeSnapshot(entry, computeDatumNoticeSnapshot(transform, crs.name, crs.wellKnownText));
}

function subscribeDatumNotice(
  name: string | undefined,
  wkt: string | undefined,
  listener: () => void,
): () => void {
  const key = datumNoticeKey(name, wkt);
  let entry = datumNoticeEntries.get(key);
  if (!entry) {
    const created: DatumNoticeEntry = { snapshot: undefined, run: 0, listeners: new Set() };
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

function getDatumNoticeSnapshot(
  name: string | undefined,
  wkt: string | undefined,
): DatumNoticeSnapshot | undefined {
  return datumNoticeEntries.get(datumNoticeKey(name, wkt))?.snapshot;
}

function useDatumNotice(
  crs: Pick<ProjectedCRS, 'name' | 'wellKnownText'> | undefined,
): DatumNoticeSnapshot | undefined {
  const name = crs?.name;
  const wkt = crs?.wellKnownText;
  const active = Boolean(name?.trim() || wkt?.trim());
  const subscribe = useCallback(
    (listener: () => void) => (active ? subscribeDatumNotice(name, wkt, listener) : () => {}),
    [active, name, wkt],
  );
  const getSnapshot = useCallback(
    () => (active ? getDatumNoticeSnapshot(name, wkt) : undefined),
    [active, name, wkt],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Subscribe to the active engine's datum-notice EPSG code for `crs` (undefined when exact or absent). */
export function useDatumNoticeCode(
  crs: Pick<ProjectedCRS, 'name' | 'wellKnownText'> | undefined,
): number | undefined {
  return useDatumNotice(crs)?.code;
}

/** Re-render whenever `restartCrsNetwork()` resets the projection engine caches. */
export function useCrsNetworkEpoch(): number {
  return useSyncExternalStore(subscribeCrsNetworkStarts, crsNetworkStarts, crsNetworkStarts);
}

/** Show the verdict of the active engine, including a loaded grid or a WKT override. */
export function DatumNotice({ crs, className = 'px-3 py-1' }: {
  crs: Pick<ProjectedCRS, 'name' | 'wellKnownText'>;
  className?: string;
}) {
  const { t, locale } = useTranslation();
  const notice = useDatumNotice(crs);
  if (notice === undefined) return null;
  const metres = knownDatumErrorMetres(notice.code, notice.shift);
  const message = isRefusedDatumCode(notice.code)
    ? t('properties.locationMap.unsupportedCoordinateSystem')
    : metres !== undefined
      ? t('properties.locationMap.knownDatumError', { metres: formatLocaleNumber(locale, metres) })
      : t('properties.locationMap.unknownDatumError');
  return <p role="alert" className={[className, 'text-xs text-warn'].filter(Boolean).join(' ')}>{message}</p>;
}
