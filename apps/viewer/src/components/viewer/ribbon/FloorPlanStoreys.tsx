/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/i18n';
import type { SectionStorey } from '@/lib/section/section-distance';
import { useViewerStore } from '@/store';
import { useStoreyDisplayElevations } from '../tools/useStoreyDisplayElevations';

/** The storeys "Floor plan" offers, each with its height. */
export function FloorPlanStoreys({ storeys, onPick }: {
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
