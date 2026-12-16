/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ChevronsUpDown } from 'lucide-react';
import { useTranslation } from '@/i18n';

interface ClashListOnlyBarProps {
  /** "43 clashes · 5 issues" */
  counts: string;
  /** The active view (Pairs / Issues / Groups). */
  view: string;
  /** Active filters, as words; empty when nothing is filtered. */
  filters: readonly string[];
  /** How many findings saved exclusions hide ("2 excluded"); kept out of the
   *  truncating line so a narrow panel cannot cut it off. */
  excluded?: string;
  onExpand: () => void;
}

/** The one slim line that stands in for the summary, toolbar and strip in list-only mode. */
export function ClashListOnlyBar({ counts, view, filters, excluded, onExpand }: ClashListOnlyBarProps) {
  const { t } = useTranslation();
  const line = [counts, view, ...filters].join(' · ');
  return (
    <div data-clash-list-only className="flex items-center gap-1.5 border-b border-border px-3 py-0.5 text-2xs">
      <span className="min-w-0 flex-1 truncate tabular-nums text-muted-foreground" title={line}>{line}</span>
      {excluded && <span data-clash-list-only-excluded className="shrink-0 font-medium tabular-nums text-foreground">{excluded}</span>}
      <button
        type="button"
        onClick={onExpand}
        title={t('clashPanel.listOnly.exit')}
        className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground hover:text-foreground"
      >
        <ChevronsUpDown className="h-3 w-3" />
        {t('clashPanel.listOnly.exit')}
      </button>
    </div>
  );
}
