/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Full-width empty state for the Cost panel, mirroring `GanttEmptyState.tsx`:
 * same centered visual rhythm, same action order (create first, import second),
 * helper text that describes only rendered buttons, and explicit handling of
 * no model, loading, streamed model, missing source, and blocked reasons.
 */

import { Calculator, Coins, Plus, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import type { TranslationKey, TranslationParameters } from '@/i18n';

export interface CostEmptyStateProps {
  loading: boolean;
  hasModel: boolean;
  streamed?: boolean;
  unavailable?: boolean;
  canCreate: boolean;
  canImport: boolean;
  blockedMessage?: string;
  onCreate?: () => void;
  onImport?: () => void;
}

type TFunction = (key: TranslationKey, params?: TranslationParameters) => string;

/** Describe only the actions actually rendered so copy never names a missing button. */
export function costEmptyStateHelperText(t: TFunction, showCreate: boolean, showImport: boolean): string {
  if (showCreate && showImport) return t('costEstimate.empty.helperBoth');
  return t(showCreate ? 'costEstimate.empty.helperCreateOnly' : 'costEstimate.empty.helperImportOnly');
}

export function CostEmptyState({
  loading,
  hasModel,
  streamed,
  unavailable,
  canCreate,
  canImport,
  blockedMessage,
  onCreate,
  onImport,
}: CostEmptyStateProps) {
  const { t } = useTranslation();
  const showCreate = Boolean(canCreate && onCreate);
  const showImport = Boolean(canImport && onImport);

  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center-safe overflow-y-auto p-6 text-center gap-3 text-muted-foreground">
      <div className="relative" aria-hidden="true">
        <Coins className="h-12 w-12" strokeWidth={1} />
        <Plus className="h-5 w-5 absolute -bottom-1 -right-1 text-primary" strokeWidth={1.75} />
      </div>

      {!hasModel ? (
        <>
          <h3 className="text-sm font-semibold text-foreground">{t('costEstimate.empty.loadModelTitle')}</h3>
          <p className="max-w-sm text-xs">
            {t('costEstimate.empty.loadModelMessage', { schedule: 'IfcCostSchedule', item: 'IfcCostItem' })}
          </p>
        </>
      ) : loading ? (
        <p className="text-xs" aria-busy="true">{t('costEstimate.empty.loading')}</p>
      ) : streamed ? (
        <>
          <h3 className="text-sm font-semibold text-foreground">{t('costEstimate.empty.streamedTitle')}</h3>
          <p className="max-w-md text-xs">{t('costEstimate.empty.streamedMessage')}</p>
        </>
      ) : unavailable ? (
        <>
          <h3 className="text-sm font-semibold text-foreground">{t('costEstimate.empty.unavailableTitle')}</h3>
          <p className="max-w-md text-xs">{t('costEstimate.empty.unavailableMessage')}</p>
        </>
      ) : (
        <>
          <h3 className="text-sm font-semibold text-foreground">{t('costEstimate.empty.noCostTitle')}</h3>
          <p className="max-w-md text-xs">
            {t('costEstimate.empty.noCostMessage', { schedule: 'IfcCostSchedule', item: 'IfcCostItem' })}
          </p>
          {(showCreate || showImport) ? (
            <div className="flex flex-col items-center gap-2 pt-2">
              <div className="flex flex-wrap items-center justify-center gap-2">
                {showCreate && (
                  <Button size="sm" onClick={onCreate} className="gap-2">
                    <Calculator className="h-4 w-4" aria-hidden="true" />
                    {t('costEstimate.empty.createButton')}
                  </Button>
                )}
                {showImport && (
                  <Button size="sm" variant="outline" onClick={onImport} className="gap-2">
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    {t('costEstimate.empty.importButton')}
                  </Button>
                )}
              </div>
              <p className="max-w-sm text-xs text-muted-foreground">
                {costEmptyStateHelperText(t, showCreate, showImport)}
              </p>
              {blockedMessage && (
                <p className="max-w-md text-xs text-muted-foreground">{blockedMessage}</p>
              )}
            </div>
          ) : blockedMessage ? (
            <p className="max-w-md text-xs text-muted-foreground">{blockedMessage}</p>
          ) : null}
        </>
      )}
    </div>
  );
}
