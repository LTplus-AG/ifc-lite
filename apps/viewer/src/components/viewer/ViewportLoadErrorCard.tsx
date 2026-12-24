/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one in-viewport load-error card (#5851). Every load path — the file
 * picker, a drop, the ribbon/mobile Open controls, the `?model=`
 * autoload, and a federated add — reports failure through the shared
 * `showLoadError` helper (`lib/analytics.ts`), which sets `error` on the
 * store; this is the one place that error is shown. It replaces the
 * truncated, non-dismissible error span the ribbon and classic toolbars used
 * to render, and the silent `console.error` a `?model=` failure used to
 * leave behind.
 *
 * `role="alert"` (not the loading card's `<output>`): unlike a progress
 * update, a load failure was not expected by the user and needs their
 * attention immediately, which is exactly what an alert live region is for.
 */

import { AlertTriangle, X } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { useLoadErrorCard } from '@/hooks/useLoadErrorCard';
import { openSettings } from '@/lib/settings/open-settings';
import { useViewerStore } from '@/store';
import { Button } from '@/components/ui/button';

export function ViewportLoadErrorCard() {
  const { t } = useTranslation();
  const { error, canRetry, retry, dismiss } = useLoadErrorCard();
  // A LandXML refusal the user can answer (a unit, #5175; georeferencing
  // assumptions) shows the same message with the choices that fix it. While
  // that prompt is open this card would only cover it; once the prompt is
  // answered or cancelled, the card reports the failure again.
  const choicePromptOpen = useViewerStore((s) => s.landXmlUnitsRefusal !== null || s.landXmlAssumptionRefusal !== null);
  const storageFull = useViewerStore((s) => s.storageFullErrorSeq === s.loadErrorSeq);
  if (!error || choicePromptOpen) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-(--z-float) flex items-center justify-center p-4">
      <div
        role="alert"
        data-viewport-load-error-card
        className="pointer-events-auto w-full max-w-sm rounded-lg border border-destructive/40 bg-background/95 p-4 shadow-lg backdrop-blur-sm"
      >
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-destructive">{t('viewportLighting.container.loadErrorCard.title')}</p>
            <p className="mt-1 break-words text-xs text-muted-foreground">{error}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {canRetry && (
            <Button
              variant="outline"
              size="sm"
              onClick={retry}
            >
              {t('viewportLighting.container.loadErrorCard.retry')}
            </Button>
          )}
          {storageFull && (
            <Button variant="outline" size="sm" onClick={() => openSettings('privacy')}>
              {t('settings.storedModels.title')}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={dismiss}
          >
            <X aria-hidden="true" />
            {t('viewportLighting.container.loadErrorCard.dismiss')}
          </Button>
        </div>
      </div>
    </div>
  );
}
