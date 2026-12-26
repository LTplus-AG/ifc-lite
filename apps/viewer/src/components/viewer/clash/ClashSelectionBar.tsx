/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { FolderPlus } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { ResultAction, SelectionSummary } from '@/components/viewer/result/ResultAction';
import { SelectAllControl } from '@/components/viewer/result/SelectAllControl';
import type { ResultSelectionControls } from '@/components/viewer/result/useResultSelection';

interface ClashSelectionBarProps {
  selection: ResultSelectionControls;
  visibleIds: readonly string[];
  /** A clash is focused in the list. */
  highlighted: boolean;
  checkedCount: number;
  /** How many clashes "Group selected" would take; it needs two. */
  groupableCount: number;
  onGroupSelected: () => void;
}

/** Select all, what is selected, and "Group selected" above the clash list. */
export function ClashSelectionBar({ selection, visibleIds, highlighted, checkedCount, groupableCount, onGroupSelected }: ClashSelectionBarProps) {
  const { t } = useTranslation();
  return (
    <div className="px-3 py-1.5 border-b border-border text-xs space-y-1">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <SelectAllControl selection={selection} pageKeys={visibleIds} populationTotal={visibleIds.length} />
        <SelectionSummary highlighted={highlighted} selected={selection.state.selectAll ? 0 : checkedCount} />
        <ResultAction
          acts="selected"
          selection={selection.state}
          disabled={groupableCount < 2}
          title={t('clashPanel.groupSelectedTooltip')}
          icon={<FolderPlus className="h-3.5 w-3.5" />}
          label={`${t('clashPanel.groupSelectedButton')}${groupableCount > 0 ? ` (${groupableCount})` : ''}`}
          onRun={onGroupSelected}
        />
      </div>
    </div>
  );
}
