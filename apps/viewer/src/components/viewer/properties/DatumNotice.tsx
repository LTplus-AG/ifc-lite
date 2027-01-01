/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { resolveCrs } from '@ifc-lite/geo';
import type { ProjectedCRS } from '@ifc-lite/parser';
import { useTranslation } from '@/i18n';
import { OPERATION_ACCURACY, SAMPLE_ERROR } from '@/lib/geo/datum-errors.generated';
import '@/lib/geo/crs-network';

/** Show the verdict of the active engine, including a loaded grid or a WKT override. */
export function DatumNotice({ crs }: { crs: ProjectedCRS }) {
  const { t } = useTranslation();
  const { name, wellKnownText: wkt } = crs;
  const [result, setResult] = useState<{ name?: string; wkt?: string; code: number }>();
  useEffect(() => {
    let active = true;
    void resolveCrs({ name, wkt }).then(transform => {
      if (!active) return;
      const code = transform?.epsg ?? Number(name?.match(/EPSG[:\s]*(\d+)/i)?.[1]);
      const warn = transform ? transform.datumShift !== 'as-defined' : code === 2000 || code === 9311;
      setResult(warn ? { name, wkt, code } : undefined);
    }).catch(error => console.warn('[georeference] Could not check the datum shift', error));
    return () => { active = false; };
  }, [name, wkt]);
  if (!result || result.name !== name || result.wkt !== wkt) return null;
  const { code } = result;
  const error = SAMPLE_ERROR[code];
  const accuracy = OPERATION_ACCURACY[code];
  const message = code === 2000 ? t('properties.locationMap.missingOffsets')
    : code === 9311 ? t('properties.locationMap.missingRadius')
    : error ? t('properties.locationMap.sampleError', { error })
    : accuracy ? t('properties.locationMap.operationAccuracy', { accuracy })
    : t('properties.locationMap.unverifiedDatum');
  return <p role="alert" className="px-3 py-1 text-xs text-amber-700 dark:text-amber-300">{message}</p>;
}
