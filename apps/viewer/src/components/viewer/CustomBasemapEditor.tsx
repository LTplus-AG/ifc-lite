/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Input surface for the custom XYZ basemap (issue #2685).
 *
 * Lives under the Base map selector in Site > Base map, shown only when the `custom`
 * source is picked. Four fields, three of which are the protocol: a
 * tile URL template, the attribution the licence requires, an optional link for
 * it, and the server's deepest zoom.
 */

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { shownRefusal, type Refusal } from '@/lib/refusal';
import {
  probeTileAccess,
  validateCustomBasemap,
  type CustomBasemapField,
  type TileAccessResult,
} from '@/lib/geo/custom-basemap';

const FIELD_CLASS = 'h-7 min-w-0 bg-muted/40 rounded px-1.5 text-foreground text-2xs';
const LABEL_CLASS = 'break-words text-2xs uppercase tracking-wider text-muted-foreground';

export function CustomBasemapEditor() {
  const { t } = useTranslation();
  const stored = useViewerStore((s) => s.cesiumCustomBasemap);
  const saveBasemap = useViewerStore((s) => s.setCesiumCustomBasemap);

  const [url, setUrl] = useState(stored?.url ?? '');
  const [credit, setCredit] = useState(stored?.credit ?? '');
  const [creditUrl, setCreditUrl] = useState(stored?.creditUrl ?? '');
  const [maximumLevel, setMaximumLevel] = useState(
    stored?.maximumLevel === undefined ? '' : String(stored.maximumLevel),
  );
  const [problem, setProblem] = useState<{ field: CustomBasemapField; refusal: Refusal } | null>(null);
  const problemId = useId();
  const validation = (field: CustomBasemapField) => problem?.field === field
    ? { 'aria-invalid': true, 'aria-describedby': problemId, onInput: () => setProblem(null) }
    : {};
  const [probe, setProbe] = useState<TileAccessResult | null>(null);
  const [checking, setChecking] = useState(false);

  const onSave = async () => {
    setProbe(null);
    const result = validateCustomBasemap({
      protocol: 'xyz',
      url,
      credit,
      creditUrl,
      maximumLevel: maximumLevel.trim() === '' ? undefined : Number(maximumLevel),
    });
    if (!result.ok) {
      setProblem(result);
      return;
    }
    setProblem(null);
    saveBasemap(result.basemap);
    // Then ask the server whether a browser may actually read its tiles. The
    // save is not gated on it: a probe can also fail because the user is
    // offline, and locking the setting behind a network round-trip would be
    // worse than telling them what happened. The viewport carries the same
    // verdict at runtime via the provider's error event.
    setChecking(true);
    try {
      setProbe(await probeTileAccess(result.basemap));
    } finally {
      setChecking(false);
    }
  };

  const onRemove = () => {
    saveBasemap(null);
    setProbe(null);
    setProblem(null);
  };

  return (
    <div className="flex flex-col gap-1 pt-1 border-t">
      <label className="flex flex-col gap-0.5">
        <span className={LABEL_CLASS}>{t('cesiumGeo.basemap.urlLabel')}</span>
        <Input
          {...validation('url')}
          aria-label={t('cesiumGeo.basemap.urlLabel')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={t('cesiumGeo.basemap.urlPlaceholder')}
          spellCheck={false}
          className={FIELD_CLASS}
        />
      </label>

      <label className="flex flex-col gap-0.5">
        <span className={LABEL_CLASS}>{t('cesiumGeo.basemap.attributionLabel')}</span>
        <Input
          {...validation('credit')}
          aria-label={t('cesiumGeo.basemap.attributionAriaLabel')}
          value={credit}
          onChange={(e) => setCredit(e.target.value)}
          placeholder={t('cesiumGeo.basemap.attributionPlaceholder')}
          className={FIELD_CLASS}
        />
      </label>

      <div className="flex items-end gap-1">
        <label className="flex flex-col gap-0.5 min-w-0 flex-1">
          <span className={LABEL_CLASS}>{t('cesiumGeo.basemap.attributionLinkLabel')}</span>
          <Input
            {...validation('creditUrl')}
            aria-label={t('cesiumGeo.basemap.attributionLinkLabel')}
            value={creditUrl}
            onChange={(e) => setCreditUrl(e.target.value)}
            placeholder={t('cesiumGeo.basemap.attributionLinkPlaceholder')}
            spellCheck={false}
            className={FIELD_CLASS}
          />
        </label>
        <label className="flex flex-col gap-0.5 w-16 shrink-0">
          <span className={LABEL_CLASS}>{t('cesiumGeo.basemap.maxZoomLabel')}</span>
          <Input
            {...validation('maximumLevel')}
            aria-label={t('cesiumGeo.basemap.maxZoomAriaLabel')}
            value={maximumLevel}
            onChange={(e) => setMaximumLevel(e.target.value)}
            placeholder="19"
            inputMode="numeric"
            className={FIELD_CLASS}
          />
        </label>
      </div>

      {/* Privacy: a custom basemap sends the viewport to a third party on every
          pan. That is what a basemap is for, but it should be the pasting
          user's deliberate choice rather than something they discover. */}
      <p className="text-2xs leading-tight text-muted-foreground">
        {t('cesiumGeo.basemap.privacyNote')}
      </p>

      <div className="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          size="sm"
          onClick={onSave}
          disabled={checking}
          className="h-auto min-h-7 max-w-full whitespace-normal break-all px-2 py-0.5 rounded text-2xs font-semibold uppercase"
        >
          {checking ? t('cesiumGeo.basemap.checkingButton') : t('cesiumGeo.basemap.saveButton')}
        </Button>
        {stored && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onRemove}
            className="h-auto min-h-7 max-w-full whitespace-normal break-all px-2 py-0.5 rounded text-2xs uppercase text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {t('common.remove')}
          </Button>
        )}
      </div>

      {problem && (
        <p id={problemId} role="alert" className="break-words text-2xs leading-tight text-danger">{shownRefusal(problem.refusal, t)}</p>
      )}
      {probe?.status === 'blocked' && (
        <p role="alert" className="text-2xs leading-tight text-danger">{probe.refusal && shownRefusal(probe.refusal, t)}</p>
      )}
      {/* CORS passed, but the server still refused the tile (401/403). Calm
          `role="status"` wording would read as reassurance for a basemap that
          will never draw, so an actionable probe result gets alert treatment. */}
      {probe?.status === 'ok' && probe.concerning && (
        <p role="alert" className="text-2xs leading-tight text-warn">{probe.refusal && shownRefusal(probe.refusal, t)}</p>
      )}
      {probe?.status === 'ok' && !probe.concerning && (
        <output className="block text-2xs leading-tight text-muted-foreground">
          {probe.refusal ? shownRefusal(probe.refusal, t) : t('cesiumGeo.basemap.okStatus')}
        </output>
      )}
    </div>
  );
}
