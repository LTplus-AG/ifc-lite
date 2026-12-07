/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TaskEditCard's Products block: the assigned count plus add / remove from
 * the 3D selection. A task can only reference its own model's products, so
 * the slice refuses the rest and this says how many (#12219).
 */

import '@/i18n/catalogues/properties.register';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { toast } from '@/components/ui/toast';
import { Plus, Minus } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import type { ScheduleTaskInfo } from '@ifc-lite/parser';
import { taskProductExpressIds } from '@ifc-lite/parser';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';

export function TaskProductsSection({ task }: { task: ScheduleTaskInfo }) {
  const { t, locale } = useTranslation();
  const { assignProducts, unassignProducts, selectedEntityIds } = useViewerStore(useShallow((s) => ({
    assignProducts: s.assignProductsToTask,
    unassignProducts: s.unassignProductsFromTask,
    selectedEntityIds: s.selectedEntityIds,
  })));

  // The buttons act on whatever the user has selected in the 3D viewport.
  // Gated when that set is empty.
  const viewport3DCount = selectedEntityIds.size;
  const edit = (action: typeof assignProducts) => {
    const { skippedForeign } = action(task.globalId, Array.from(selectedEntityIds));
    if (skippedForeign === 0) return;
    toast.info(t('properties.taskEdit.foreignProductsSkipped', {
      count: skippedForeign, countDisplay: formatLocaleNumber(locale, skippedForeign),
    }));
  };

  return (
    <div className="grid gap-2 rounded border border-border/60 p-2">
      <div className="flex items-center justify-between">
        <Label className="text-2xs">{t('properties.taskEdit.productsLabel')}</Label>
        <span className="text-2xs font-mono text-muted-foreground">{t('properties.taskEdit.productsAssignedCount', { countDisplay: formatLocaleNumber(locale, new Set(taskProductExpressIds(task)).size) })}</span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => edit(assignProducts)}
              disabled={viewport3DCount === 0}
              className="gap-1 h-7 text-xs"
            >
              <Plus className="h-3 w-3" />
              {viewport3DCount > 0 ? t('properties.taskEdit.addButtonWithCount', { countDisplay: formatLocaleNumber(locale, viewport3DCount) }) : t('properties.taskEdit.addButton')}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {viewport3DCount > 0 ? t('properties.taskEdit.addTooltipWithCount', { count: viewport3DCount, countDisplay: formatLocaleNumber(locale, viewport3DCount) }) : t('properties.taskEdit.addTooltipEmpty')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => edit(unassignProducts)}
              disabled={viewport3DCount === 0}
              className="gap-1 h-7 text-xs"
            >
              <Minus className="h-3 w-3" />
              {viewport3DCount > 0 ? t('properties.taskEdit.removeButtonWithCount', { countDisplay: formatLocaleNumber(locale, viewport3DCount) }) : t('properties.taskEdit.removeButton')}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {t('properties.taskEdit.removeTooltip')}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
