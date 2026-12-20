/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Button } from '@/components/ui/button';
import { PlainButton } from '@/components/ui/plain-button';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import type { MergeConflict } from '@ifc-lite/merge';
import { pathTail } from '@/lib/layers/stack';

export type Choice = 'ours' | 'theirs' | 'edited';

const OPTION_LABEL_KEYS: Record<Choice, TranslationKey> = {
  ours: 'layersPanel.merge.oursOption',
  theirs: 'layersPanel.merge.theirsOption',
  edited: 'layersPanel.merge.editOption',
};

export function conflictKey(c: MergeConflict): string {
  return c.componentKey === undefined ? c.path : `${c.path}::${c.componentKey}`;
}

/** Edit-in-place applies as a set-component: only componentKey-scoped,
 *  non-relation conflicts can take one (mirrors `applyResolutions`). */
function isEditable(c: MergeConflict): boolean {
  return c.componentKey !== undefined && !c.componentKey.startsWith('child:') && !c.componentKey.startsWith('inherit:');
}

/** Parsed replacement attributes for an edited conflict, or undefined
 *  while the JSON is not (yet) a plain object. */
export function parseEditedAttributes(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // swallow-ok: invalid JSON manifest falls through to undefined
  }
  return undefined;
}

function valueSummary(attrs: Record<string, unknown> | undefined, removedLabel: string): string {
  if (!attrs) return removedLabel;
  const json = JSON.stringify(attrs);
  return json.length > 60 ? `${json.slice(0, 57)}…` : json;
}

export interface LayerMergeConflictRowProps {
  conflict: MergeConflict;
  choice: Choice | undefined;
  onChoose: (choice: Choice) => void;
  editedText: string;
  onEditText: (text: string) => void;
}

export function LayerMergeConflictRow({
  conflict,
  choice,
  onChoose,
  editedText,
  onEditText,
}: LayerMergeConflictRowProps) {
  const { t } = useTranslation();
  const isDelete = conflict.kind === 'modify-vs-delete' || conflict.kind === 'delete-vs-modify';
  const options: Choice[] = isEditable(conflict) ? ['ours', 'theirs', 'edited'] : ['ours', 'theirs'];
  const editedValid = choice !== 'edited' || parseEditedAttributes(editedText) !== undefined;
  const removedLabel = t('layersPanel.merge.removed');
  return (
    <div className="rounded border bg-card/40 px-1.5 py-1">
      <div className="flex items-center gap-1.5">
        <span className="truncate text-2xs font-medium" title={conflict.path}>{pathTail(conflict.path)}</span>
        <span className="truncate text-2xs text-muted-foreground">{conflict.componentKey ?? conflict.kind}</span>
        <span className="ml-auto inline-flex overflow-hidden rounded border">
          {options.map((option) => (
            <Button
              key={option}
              type="button" variant="toggle" size="segment"
              aria-pressed={choice === option}
              className="rounded-none px-1.5 py-px"
              onClick={() => onChoose(option)}
            >
              {t(OPTION_LABEL_KEYS[option])}
            </Button>
          ))}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1 pt-0.5 text-2xs text-muted-foreground">
        {(['ours', 'theirs'] as const).map((side) => {
          const value = valueSummary(conflict[side]?.attributes as Record<string, unknown>, removedLabel);
          const key = side === 'ours' ? 'layersPanel.merge.oursValue' : 'layersPanel.merge.theirsValue';
          return <span key={side} className="truncate" title={value}>{t(key, { value })}</span>;
        })}
      </div>
      {choice === 'edited' && (
        <div className="flex flex-col gap-0.5 pt-0.5">
          <Textarea
            value={editedText}
            onChange={(e) => onEditText(e.target.value)}
            rows={2}
            spellCheck={false}
            aria-label={t('layersPanel.merge.replacementAriaLabel', { path: conflict.path })}
            className={`min-h-0 resize-y rounded bg-background px-1.5 py-1 font-mono text-2xs shadow-none ${editedValid ? '' : 'border-danger-border'}`}
          />
          {!editedValid && (
            <span className="text-2xs text-danger">{t('layersPanel.merge.replacementInvalid')}</span>
          )}
        </div>
      )}
      {isDelete && conflict.subtree && conflict.subtree.length > 0 && (
        <p className="pt-0.5 text-2xs text-warn">
          {t('layersPanel.merge.deleteCarries', {
            count: conflict.subtree.length,
            countDisplay: String(conflict.subtree.length),
            list: conflict.subtree.map(pathTail).join(', '),
          })}
        </p>
      )}
    </div>
  );
}

export interface LayerMergeBulkBarProps {
  conflicts: MergeConflict[];
  onChooseAll: (choice: 'ours' | 'theirs', filter?: (c: MergeConflict) => boolean) => void;
}

export function LayerMergeBulkBar({ conflicts, onChooseAll }: LayerMergeBulkBarProps) {
  const { t } = useTranslation();
  if (conflicts.length <= 1) return null;

  // Bulk selectors (08-review.md §8.3, "theirs for all Pset_X"): offer a
  // per-componentKey group action when several conflicts share a key.
  const bulkGroups = [...conflicts.reduce((acc, c) => {
    if (c.componentKey === undefined) return acc;
    acc.set(c.componentKey, (acc.get(c.componentKey) ?? 0) + 1);
    return acc;
  }, new Map<string, number>())].filter(([, count]) => count > 1);

  return (
    <div className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
      <span>{t('layersPanel.merge.bulkLabel')}</span>
      <PlainButton onClick={() => onChooseAll('ours')} className="rounded border px-1.5 py-px hover:bg-muted/60">
        {t('layersPanel.merge.allOurs')}
      </PlainButton>
      <PlainButton onClick={() => onChooseAll('theirs')} className="rounded border px-1.5 py-px hover:bg-muted/60">
        {t('layersPanel.merge.allTheirs')}
      </PlainButton>
      {bulkGroups.map(([key, count]) => (
        <span key={key} className="inline-flex items-center gap-0.5">
          <span className="truncate font-mono" title={key}>{key.split(':').pop()}</span>
          <span>{t('layersPanel.merge.bulkCount', { count })}</span>
          <PlainButton
            onClick={() => onChooseAll('ours', (c) => c.componentKey === key)}
            className="rounded border px-1 py-px hover:bg-muted/60"
          >
            {t('layersPanel.merge.oursOption')}
          </PlainButton>
          <PlainButton
            onClick={() => onChooseAll('theirs', (c) => c.componentKey === key)}
            className="rounded border px-1 py-px hover:bg-muted/60"
          >
            {t('layersPanel.merge.theirsOption')}
          </PlainButton>
        </span>
      ))}
    </div>
  );
}
