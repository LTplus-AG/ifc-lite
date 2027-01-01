/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Floor plan" on the Home tab. The plan belongs to one storey, so with
 * several of them the button asks which one; with one it opens right away.
 */

import { Suspense } from 'react';
import { FloorPlan } from '@/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useReturnFocusAfterKeyboard } from '@/components/viewport-ui/hud/returnFocusAfterKeyboard';
import { useFloorplanView } from '@/hooks/useFloorplanView';
import { useTranslation } from '@/i18n';
import { lazyChunk } from '@/lib/lazy-chunk';
import { RibbonContentLargeButton } from './primitives';

// The heights it shows need the georeferencing code, which stays out of the start-up bundle.
const StoreyItems = lazyChunk(() => import('./FloorPlanStoreys').then((module) => ({ default: module.FloorPlanStoreys })));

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
        <Suspense fallback={null}><StoreyItems storeys={availableStoreys} onPick={activateFloorplan} /></Suspense>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
