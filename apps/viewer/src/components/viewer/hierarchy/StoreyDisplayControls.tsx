/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storey display controls inside the hierarchy's Spatial view.
 *
 * Unified 3-segment control (Stacked | Solo | Exploded) wired to the store's
 * single `applyLevelDisplayMode` transition. Replaces the prior two-part
 * layout (#1269) that clipped Exploded horizontally on narrow 1280×800 panes
 * (~213px wide) and drops the permanent idle prose in favour of tooltips and
 * active-only status lines (preserving #1265's Solo row discoverability).
 *
 * Self-gates: renders only with >= 2 storeys.
 */

import { Building2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { IconButton } from '@/components/ui/icon-button';
import { useViewerStore } from '@/store';
import { applyLevelDisplayMode } from '@/store/levelDisplay';
import { useFloorplanView } from '@/hooks/useFloorplanView';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { LevelDisplayMode } from '@/store/slices/levelDisplaySlice';
import { styleInterpolatedValues } from '@/i18n/richInterpolate';

const LEVEL_MODES: ReadonlyArray<{
  key: LevelDisplayMode;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
}> = [
  { key: 'stacked', labelKey: 'hierarchy.storeyControls.stacked', hintKey: 'hierarchy.storeyControls.stackedHint' },
  { key: 'solo', labelKey: 'hierarchy.storeyControls.solo', hintKey: 'hierarchy.storeyControls.stackedHintClickStorey' },
  { key: 'exploded', labelKey: 'hierarchy.storeyControls.exploded', hintKey: 'hierarchy.storeyControls.explodedHint' },
];

export function StoreyDisplayControls() {
  const { t } = useTranslation();
  const { availableStoreys } = useFloorplanView();
  const levelDisplayMode = useViewerStore((s) => s.levelDisplayMode);
  const explodedGap = useViewerStore((s) => s.explodedGap);
  const setExplodedGap = useViewerStore((s) => s.setExplodedGap);
  const soloCount = useViewerStore((s) => s.selectedStoreys.size);
  const activeStorey = useViewerStore((s) => s.activeStorey);

  if (availableStoreys.length < 2) return null;

  const activeInfo = activeStorey
    ? availableStoreys.find((s) => s.modelId === activeStorey.modelId && s.expressId === activeStorey.expressId) ?? null
    : null;
  const isExploded = levelDisplayMode === 'exploded';
  const isSolo = levelDisplayMode === 'solo';

  return (
    <div className="border-b border-border px-2 py-1.5">
      <div className="flex w-full gap-0.5 rounded-md bg-muted p-0.5">
        {LEVEL_MODES.map(({ key, labelKey, hintKey }) => {
          const pressed = levelDisplayMode === key;
          const nextMode: LevelDisplayMode = key === 'exploded' && isExploded ? 'stacked' : key;
          return (
            <Tooltip key={key}>
              <TooltipTrigger asChild>
                <Button
                  variant="toggle"
                  size="sm"
                  aria-pressed={pressed}
                  onClick={() => applyLevelDisplayMode(nextMode)}
                  className="h-6 min-w-0 flex-1 rounded px-1 text-2xs font-medium"
                >
                  <span className="truncate">{t(labelKey)}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t(hintKey)}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      {isExploded && (
        <label className="mt-1.5 flex items-center gap-2 text-2xs text-muted-foreground">
          <span>{t('hierarchy.storeyControls.gapLabel')}</span>
          <Input
            type="number"
            min={0}
            max={100}
            step={0.5}
            value={explodedGap}
            onChange={(e) => {
              const next = e.currentTarget.valueAsNumber;
              if (Number.isFinite(next)) setExplodedGap(next);
            }}
            className="h-auto w-16 rounded border-input bg-background px-1.5 py-0.5 font-mono text-2xs shadow-none focus-visible:ring-primary"
          />
          <span>{t('hierarchy.storeyControls.gapUnitLabel')}</span>
        </label>
      )}

      {isSolo && (
        <div className="mt-1 text-2xs leading-tight text-muted-foreground">
          {soloCount > 1 ? (
            t('hierarchy.panel.storeyCount', { count: soloCount })
          ) : activeInfo ? (
            styleInterpolatedValues(t, 'hierarchy.storeyControls.soloHintWithStorey', [
              ['name', <span key="name" className="font-medium text-foreground">{activeInfo.name}</span>],
            ])
          ) : (
            t('hierarchy.storeyControls.soloHintNoStorey')
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Floorplan of the active storey (or the only one), as a trailing action of the
 * tree's section header. It folded in the old toolbar Quick-Floorplan.
 */
export function StoreyFloorplanButton() {
  const { t } = useTranslation();
  const { availableStoreys, activateFloorplan } = useFloorplanView();
  const activeStorey = useViewerStore((s) => s.activeStorey);
  if (availableStoreys.length < 1) return null;
  const activeInfo = activeStorey
    ? availableStoreys.find((s) => s.modelId === activeStorey.modelId && s.expressId === activeStorey.expressId) ?? null
    : null;
  const floorplanTarget = activeInfo ?? (availableStoreys.length === 1 ? availableStoreys[0] : null);
  return (
    <IconButton
      label={t('hierarchy.storeyControls.floorplanAriaLabel')}
      tooltip={floorplanTarget
        ? t('hierarchy.storeyControls.floorplanTooltip', { name: floorplanTarget.name })
        : t('hierarchy.storeyControls.floorplanPickTooltip')}
      tooltipSide="bottom"
      size="icon-xs"
      className="h-6 w-6 text-muted-foreground"
      disabled={!floorplanTarget}
      onClick={() => floorplanTarget && activateFloorplan(floorplanTarget)}
    >
      <Building2 className="h-3.5 w-3.5" />
    </IconButton>
  );
}
