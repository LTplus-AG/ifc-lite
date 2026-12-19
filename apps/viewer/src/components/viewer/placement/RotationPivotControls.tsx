/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { parseLocaleNumber, useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import type { CesiumPlacementController } from './useCesiumPlacementController';

export function RotationPivotControls({ controller: c }: { controller: CesiumPlacementController }) {
  const { t, locale } = useTranslation();
  const pivotLabelId = useId();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const { rotationPivot, pickingRotationPivot } = c.activeDraft;
  const angleLabel = t('cesiumGeo.placement.xAxisAngleLabel');
  const angleText = formatLocaleNumber(locale, c.activeAngle, { maximumFractionDigits: 6, useGrouping: false });

  function commit(value: string) {
    const next = parseLocaleNumber(locale, value);
    setText(null);
    setError(value !== angleText && (next === null || !c.setRotationAngle(next)));
  }

  return (
    <div className="space-y-1.5 border-b pb-2">
      <div className="flex items-center justify-between gap-2">
        <span id={pivotLabelId}>{t('cesiumGeo.placement.pivotLabel')}</span>
        <Select value={rotationPivot?.kind ?? 'center'} disabled={c.mapAbsoluteActive} onValueChange={kind => {
          if (kind === 'center' || kind === 'origin') {
            c.updateDraft({ rotationPivot: { kind }, pickingRotationPivot: false });
          }
        }}>
          <SelectTrigger className="h-7 w-fit text-xs" aria-labelledby={pivotLabelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="center">{t('cesiumGeo.placement.pivotCenter')}</SelectItem>
            <SelectItem value="origin">{t('cesiumGeo.placement.pivotOrigin')}</SelectItem>
            {rotationPivot?.kind === 'point' && <SelectItem value="point">{t('cesiumGeo.placement.pivotPicked')}</SelectItem>}
          </SelectContent>
        </Select>
      </div>
      <Button type="button" size="sm" variant="outline" className="h-7 w-full"
        disabled={c.mapAbsoluteActive} onClick={() => c.updateDraft({ pickingRotationPivot: !pickingRotationPivot })}>
        {t(pickingRotationPivot ? 'common.cancel' : 'cesiumGeo.placement.pivotPick')}
      </Button>
      <label className="flex items-center justify-between gap-2">
        <span>{angleLabel} ({t('properties.georef.degUnit').trim()})</span>
        <Input className="h-7 w-28 text-right" inputMode="decimal" aria-label={angleLabel}
          aria-invalid={error} disabled={c.mapAbsoluteActive} value={text ?? angleText}
          onChange={event => { setText(event.currentTarget.value); setError(false); }}
          onBlur={event => { if (text !== null) commit(event.currentTarget.value); }}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
            if (event.key === 'Escape') {
              event.stopPropagation();
              setText(null);
              setError(false);
            }
          }} />
      </label>
      {error && <output className="text-destructive">{t('cesiumGeo.placement.rotationInvalid')}</output>}
    </div>
  );
}
