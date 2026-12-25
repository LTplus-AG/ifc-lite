/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Mountain } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TEXT_LINK_CLASS } from '@/components/ui/text-link';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';

/** Small button to apply the ground height at the model to its OrthogonalHeight field */
export function TerrainHeightButton({ modelId, editable, onApply }: {
  modelId?: string;
  editable?: boolean;
  onApply: (height: number) => void;
}) {
  const { t, locale } = useTranslation();
  const cesiumEnabled = useViewerStore(s => s.cesiumEnabled);
  // In the model's own height frame (#1456).
  const terrainSaveHeight = useViewerStore(s => s.cesiumTerrainSaveHeight);
  const ground = useViewerStore(s => s.cesiumTerrainSource);
  const sourceModelId = useViewerStore(s => s.cesiumSourceModelId);

  // Only the model the 3D world shows, whose position the height was read at.
  if (!cesiumEnabled || terrainSaveHeight === null || !editable || !modelId || modelId !== sourceModelId) return null;

  const value = formatLocaleNumber(locale, terrainSaveHeight, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PlainButton
          onClick={(e) => {
            e.stopPropagation();
            onApply(terrainSaveHeight);
          }}
          className={`mt-0.5 flex items-center gap-0.5 text-2xs ${TEXT_LINK_CLASS}`}
        >
          <Mountain className="h-2.5 w-2.5" />
          <span>{t('properties.georef.heightMeters', { value })}</span>
        </PlainButton>
      </TooltipTrigger>
      <TooltipContent>
        <p>{t('properties.georef.setOrthogonalHeightButton', { value })}</p>
        {ground?.ok && <p>{t(ground.detailed ? 'properties.georef.groundDetailed' : 'properties.georef.groundWorldwide')}</p>}
      </TooltipContent>
    </Tooltip>
  );
}
