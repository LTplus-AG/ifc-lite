/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed dialog header (with step indicator) and action footer split out of
 * `DataConnector.tsx`.
 */

import { Check, ChevronRight, Eye, FileSpreadsheet, ListChecks, Play } from 'lucide-react';
import { ACTIVE_STATE_CLASS } from '@/components/ui/active-state';
import { Button } from '@/components/ui/button';
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { localeCount, useTranslation } from '@/i18n';
import { mutationDenialKey, type MutationDenialReason } from '@/store/mutation-permission';
import type { ImportProgress } from '@ifc-lite/mutations';
import type { MatchStats } from './data-connector-helpers';

export function DataConnectorHeader({ currentStep }: { currentStep: number }) {
  const { t } = useTranslation();
  const steps = [
    t('dataConnector.step.upload'),
    t('dataConnector.step.configure'),
    t('dataConnector.step.import'),
  ];

  return (
    <DialogHeader className="px-6 pt-6 pb-4 shrink-0 border-b">
      <DialogTitle className="flex items-center gap-2">
        <FileSpreadsheet className="h-5 w-5" />
        {t('dataConnector.dialogTitle')}
      </DialogTitle>
      <DialogDescription>
        {t('dataConnector.dialogDescription')}
      </DialogDescription>

      {/* Step Indicator */}
      <div className="flex items-center gap-1 pt-3">
        {steps.map((step, idx) => (
          <div key={step} className="flex items-center gap-1">
            <div
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                idx === currentStep ? ACTIVE_STATE_CLASS
                  : idx < currentStep ? 'bg-muted text-foreground' : 'bg-muted text-muted-foreground'
              }`}
            >
              {idx < currentStep ? (
                <Check className="h-3 w-3" />
              ) : (
                <span className="w-4 text-center">{idx + 1}</span>
              )}
              {step}
            </div>
            {idx < steps.length - 1 && (
              <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />
            )}
          </div>
        ))}
      </div>
    </DialogHeader>
  );
}

interface DataConnectorFooterProps {
  canPreview: boolean;
  canReview: boolean;
  canImport: boolean;
  isProcessing: boolean;
  editDenial: MutationDenialReason | null;
  importProgress: ImportProgress | null;
  matchStats: MatchStats | null;
  onPreview: () => void;
  onReview: () => void;
  onImport: () => void;
}

export function DataConnectorFooter({
  canPreview,
  canReview,
  canImport,
  isProcessing,
  editDenial,
  importProgress,
  matchStats,
  onPreview,
  onReview,
  onImport,
}: DataConnectorFooterProps) {
  const { t, locale } = useTranslation();

  return (
    <DialogFooter className="px-6 py-4 border-t shrink-0 gap-2">
      <Button
        variant="secondary"
        onClick={onPreview}
        disabled={!canPreview}
      >
        {isProcessing ? (
          <Spinner size="md" className="mr-2" />
        ) : (
          <Eye className="h-4 w-4 mr-2" />
        )}
        {t('dataConnector.previewMatchesButton')}
      </Button>
      <Button onClick={onReview} disabled={!canReview}>
        <ListChecks className="h-4 w-4 mr-2" />
        {t('tableChanges.reviewButton')}
      </Button>
      <Button
        variant="outline"
        onClick={onImport}
        disabled={!canImport}
        title={editDenial === null ? undefined : t(mutationDenialKey(editDenial))}
      >
        {isProcessing && importProgress ? (
          <>
            <Spinner size="md" className="mr-2" />
            {Math.round(importProgress.percent * 100)}%
          </>
        ) : (
          <>
            <Play className="h-4 w-4 mr-2" />
            {matchStats
              ? t('dataConnector.importRowsButton', localeCount(locale, matchStats.matched))
              : t('dataConnector.importButton')}
          </>
        )}
      </Button>
    </DialogFooter>
  );
}
