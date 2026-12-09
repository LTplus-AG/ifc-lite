/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Visible failure banner for the Lists panel (issue #4317).
 *
 * `ListPanel.handleExecuteList` / `handleImport` used to swallow a run or
 * import failure into `console.error` with no on-screen consequence — a
 * rejected name-pattern column (`compileNameMatcher`'s ReDoS guard,
 * #4262/#4292) or a malformed import file read identically to a genuine
 * empty result. This mirrors `SearchModal.filter.tsx`'s `FilterErrorBox`,
 * which already surfaces the same `compileNameMatcher` throw for the
 * advanced filter's "matches" chip.
 */

import { AlertCircle, X } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n/useTranslation';

export function ListErrorBox({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="border-b bg-muted px-4 py-3">
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-foreground " />
        <div className="min-w-0 flex-1 text-xs">
          <div className="font-semibold text-foreground">{t('lists.errorBox.listFailed')}</div>
          <div className="mt-1 break-words text-foreground">{message}</div>
        </div>
        <IconButton
          label={t('lists.errorBox.dismissAriaLabel')}
          size="icon-sm"
          className="-mt-1 -mr-1 h-5 w-5 shrink-0"
          onClick={onDismiss}
        >
          <X className="h-3 w-3" />
        </IconButton>
      </div>
    </div>
  );
}
