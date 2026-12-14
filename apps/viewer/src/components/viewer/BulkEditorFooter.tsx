/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Footer actions for `BulkPropertyEditor`: the session denial notice, Cancel while a run
 * is in flight, and Reset / Preview / Review / Apply otherwise.
 */

import { useId } from 'react';
import { Play, Eye, ListChecks } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { mutationDenialKey, type MutationDenialReason } from '@/store/mutation-permission';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';

export interface BulkEditorFooterProps {
  editDenialReason: MutationDenialReason | null;
  isExecuting: boolean;
  targetsReady: boolean;
  /** Targets matched and the action names its property (and pset, unless an attribute). */
  actionReady: boolean;
  executeDirty: boolean;
  liveMatchCount: number;
  onCancel: () => void;
  onReset: () => void;
  onPreview: () => void;
  onReview: () => void;
  onExecute: () => void;
}

export function BulkEditorFooter({
  editDenialReason, isExecuting, targetsReady, actionReady, executeDirty, liveMatchCount,
  onCancel, onReset, onPreview, onReview, onExecute,
}: BulkEditorFooterProps) {
  const { t, locale } = useTranslation();
  const denialId = useId();
  const canEditInSession = editDenialReason === null;

  return (
    <DialogFooter className="px-6 py-4 border-t shrink-0 gap-2">
      {editDenialReason && <output id={denialId} className="mr-auto text-xs text-muted-foreground">{t(mutationDenialKey(editDenialReason))}</output>}
      {isExecuting ? (
        <Button variant="destructive" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      ) : (
        <>
          <Button variant="outline" onClick={onReset}>
            {t('common.reset')}
          </Button>
          <Button variant="secondary" onClick={onPreview} disabled={!targetsReady}>
            <Eye className="h-4 w-4 mr-2" />
            {t('common.preview')}
          </Button>
          <Button disabled={!targetsReady || !actionReady} onClick={onReview}>
            <ListChecks className="h-4 w-4 mr-2" />{t('tableChanges.reviewButton')}
          </Button>
          <Button
            variant="outline"
            onClick={onExecute}
            disabled={!canEditInSession || !targetsReady || !actionReady || !executeDirty}
            aria-describedby={editDenialReason ? denialId : undefined}
          >
            <Play className="h-4 w-4 mr-2" />
            {t('bulkPropertyEditor.apply', {
              count: liveMatchCount,
              countDisplay: formatLocaleNumber(locale, liveMatchCount),
            })}
          </Button>
        </>
      )}
    </DialogFooter>
  );
}
