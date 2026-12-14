/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useTranslation } from '@/i18n';
import type { RevisionEntry } from '@ifc-lite/drawing-2d';

export interface RevisionDraft {
  revision: string;
  date: string;
  description: string;
  author: string;
}

export interface TitleBlockRevisionsSectionProps {
  revisions: RevisionEntry[];
  showForm: boolean;
  draft: RevisionDraft;
  onOpenForm: () => void;
  onDraftChange: React.Dispatch<React.SetStateAction<RevisionDraft>>;
  onAddRevision: () => void;
  onCancelForm: () => void;
  onRemoveRevision: (index: number) => void;
}

export function TitleBlockRevisionsSection({
  revisions,
  showForm,
  draft,
  onOpenForm,
  onDraftChange,
  onAddRevision,
  onCancelForm,
  onRemoveRevision,
}: TitleBlockRevisionsSectionProps): React.ReactElement {
  const { t } = useTranslation();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
          {t('sheetsPdf.titleBlock.revisionHistoryHeading')}
        </h3>
        <Button
          variant="outline"
          size="sm"
          onClick={onOpenForm}
        >
          <Plus className="h-4 w-4 mr-1" />
          {t('sheetsPdf.titleBlock.addRevisionButton')}
        </Button>
      </div>

      {showForm && (
        <div className="p-3 bg-muted/30 rounded-lg space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">{t('sheetsPdf.titleBlock.revisionNumberLabel')}</Label>
              <Input aria-label={t('sheetsPdf.titleBlock.revisionNumberLabel')}
                value={draft.revision}
                onChange={(e) => onDraftChange(prev => ({ ...prev, revision: e.target.value }))}
                placeholder={t('sheetsPdf.titleBlock.revisionNumberPlaceholder')}
                className="h-8 mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">{t('sheetsPdf.titleBlock.dateLabel')}</Label>
              <Input aria-label={t('sheetsPdf.titleBlock.dateLabel')}
                value={draft.date}
                onChange={(e) => onDraftChange(prev => ({ ...prev, date: e.target.value }))}
                placeholder={t('sheetsPdf.titleBlock.datePlaceholder')}
                className="h-8 mt-1"
              />
            </div>
          </div>
          <div>
            <Label className="text-xs">{t('sheetsPdf.titleBlock.descriptionLabel')}</Label>
            <Input aria-label={t('sheetsPdf.titleBlock.descriptionLabel')}
              value={draft.description}
              onChange={(e) => onDraftChange(prev => ({ ...prev, description: e.target.value }))}
              placeholder={t('sheetsPdf.titleBlock.descriptionPlaceholder')}
              className="h-8 mt-1"
            />
          </div>
          <div>
            <Label className="text-xs">{t('sheetsPdf.titleBlock.authorLabel')}</Label>
            <Input aria-label={t('sheetsPdf.titleBlock.authorLabel')}
              value={draft.author}
              onChange={(e) => onDraftChange(prev => ({ ...prev, author: e.target.value }))}
              placeholder={t('sheetsPdf.titleBlock.authorPlaceholder')}
              className="h-8 mt-1"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <Button size="sm" onClick={onAddRevision} disabled={!draft.revision || !draft.description}>
              {t('sheetsPdf.titleBlock.addRevisionButton')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={onCancelForm}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}

      {revisions.length === 0 && !showForm ? (
        <div className="text-sm text-muted-foreground text-center py-4">
          {t('sheetsPdf.titleBlock.noRevisions')}
        </div>
      ) : (
        <div className="space-y-1">
          {revisions.map((rev, index) => (
            <div
              key={index}
              className="flex items-center justify-between px-3 py-2 bg-muted/30 rounded text-xs"
            >
              <div className="flex gap-4">
                <span className="font-mono font-bold">{rev.revision}</span>
                <span className="text-muted-foreground">{rev.date}</span>
                <span className="truncate">{rev.description}</span>
                {rev.author && <span className="text-muted-foreground">{t('sheetsPdf.titleBlock.byAuthor', { author: rev.author })}</span>}
              </div>
              <IconButton
                label={t('sheetsPdf.titleBlock.removeRevisionLabel', { revision: rev.revision })}
                className="h-6 w-6 text-destructive hover:text-destructive"
                onClick={() => onRemoveRevision(index)}
              >
                <Trash2 className="h-3 w-3" />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
