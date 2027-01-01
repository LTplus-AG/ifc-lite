/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Floor plan" on the Home tab. The plan belongs to one storey, so with
 * several of them the button asks which one; with one it opens right away.
 */

import { FloorPlan } from '@/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useReturnFocusAfterKeyboard } from '@/components/viewport-ui/hud/returnFocusAfterKeyboard';
import { useFloorplanView } from '@/hooks/useFloorplanView';
import { useTranslation } from '@/i18n';
import type { SectionStorey } from '@/lib/section/section-distance';
import { useViewerStore } from '@/store';
import { useStoreyDisplayElevations } from '../tools/useStoreyDisplayElevations';
import { RibbonContentLargeButton } from './primitives';

function StoreyItems({ storeys, onPick }: {
  storeys: readonly SectionStorey[];
  onPick: (storey: SectionStorey) => void;
}) {
  const { t } = useTranslation();
  const models = useViewerStore((state) => state.models);
  return useStoreyDisplayElevations(storeys).map((storey) => (
    <DropdownMenuItem key={`${storey.modelId}:${storey.expressId}`} onSelect={() => onPick(storey)} className="justify-between gap-6 text-xs">
      <span className="min-w-0">
        <span className="block truncate">{storey.name}</span>
        {models.size > 1 && <span className="block truncate text-2xs text-muted-foreground">{models.get(storey.modelId)?.name}</span>}
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {t('sectionTool.storeys.elevation', { elevation: storey.displayElevation.toFixed(2) })}
      </span>
    </DropdownMenuItem>
  ));
}

export function FloorPlanButton() {
  const { t } = useTranslation();
  const { availableStoreys, activateFloorplan } = useFloorplanView();
  const focusReturn = useReturnFocusAfterKeyboard();
  const several = availableStoreys.length > 1;
  const button = (
    <RibbonContentLargeButton
      icon={FloorPlan}
      contentLabel={t('ribbon.home.floorPlan')}
      contentSource="registered"
      contentId="panel:floor-plan"
      aria-label={t('ribbon.home.floorPlan')}
      tooltip={t(availableStoreys.length === 0 ? 'ribbon.home.floorPlanNoStorey' : 'ribbon.home.floorPlanTooltip')}
      aria-disabled={availableStoreys.length === 0 || undefined}
      hasMenu={several}
      onClick={several ? undefined : () => { if (availableStoreys[0]) activateFloorplan(availableStoreys[0]); }}
    />
  );
  if (!several) return button;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent {...focusReturn} align="start" className="max-h-80 min-w-52 max-w-80 overflow-y-auto">
        <DropdownMenuLabel className="text-xs">{t('ribbon.home.floorPlanPick')}</DropdownMenuLabel>
        <StoreyItems storeys={availableStoreys} onPick={activateFloorplan} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
