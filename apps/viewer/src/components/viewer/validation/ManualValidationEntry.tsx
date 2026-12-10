/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** New / Open / Recent for manual-validation checklists (#6401) — the
 *  Manual validation tab's body before a checklist is loaded, and the third
 *  card on the Data validation panel's empty state. */

import { ClipboardList, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EntryFileLink, EntryHeading, ENTRY_ACTIONS, ENTRY_BUTTON, RecentEntryList } from './ValidationEntryHeading';
import { useTranslation } from '@/i18n';
import type { RecentChecklist } from '@/lib/validation/manual/recent-checklists';

export interface ManualValidationEntryProps {
  onNew: () => void;
  onOpenFile: (file: File) => Promise<void>;
  onLoadRecent: (entry: RecentChecklist) => void;
  recent: readonly RecentChecklist[];
  error?: string | null;
}

export function ManualValidationEntry({ onNew, onOpenFile, onLoadRecent, recent, error = null }: ManualValidationEntryProps) {
  const { t } = useTranslation();
  return (
    <div>
      <EntryHeading icon={<ClipboardList />} title={t('manualValidation.entry.title')} description={t('manualValidation.entry.description')} />
      <div className={ENTRY_ACTIONS}>
        <Button type="button" size="sm" variant="outline" className={ENTRY_BUTTON} onClick={onNew}>
          <Plus className="h-3.5 w-3.5" />
          {t('manualValidation.entry.new')}
        </Button>
        <EntryFileLink
          label={t('manualValidation.entry.open')}
          accept=".checklist.json,.json"
          testId="manual-checklist-input"
          onSelect={onOpenFile}
        />
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
      <RecentEntryList heading={t('manualValidation.entry.recent')} entries={recent} onLoad={onLoadRecent} />
    </div>
  );
}
