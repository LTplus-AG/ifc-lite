/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worldwide site-context loader shown for georeferenced models outside Switzerland (W11 / P3).
 * Uses declarative `WORLDWIDE_CONTEXT_CATALOG` planning and loads every selected layer
 * through the canonical `addModel(file)` (`useIfcLoader.loadFile`) pipeline.
 */

import { useCallback, useState, useSyncExternalStore } from 'react';
import { Globe, Mountain, Scissors } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useViewerStore } from '@/store';
import { CONTEXT_VISUAL_STYLES, type ContextVisualStyle } from '@/lib/site-context/context-lookdev';
import { applySiteContextVisualStyle } from '@/lib/site-context/apply-lookdev-style';
import { cutAnchorFootprintFromTerrain } from '@/lib/site-context/cut-terrain-footprint';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import {
  buildElevationRequestFile,
  buildFootprintRequestFile,
  buildThreeDBagAreaRequestFile,
  extractTerrainGroundGrid,
  getWorldwideContextPlanSnapshot,
  subscribeWorldwideContextPlan,
} from '@/lib/site-context/worldwide-context-plan';
import { WorldContextToggle } from './WorldContextToggle';

const WORLDWIDE_RADII = [100, 250, 500, 1000] as const;
let lastWorldwideRadius = 500;
const STYLE_LABEL_KEY: Record<ContextVisualStyle, 'siteContext.style.clay' | 'siteContext.style.natural' | 'siteContext.style.topo' | 'siteContext.style.shadow'> = {
  'architectural-clay': 'siteContext.style.clay',
  'satellite-natural': 'siteContext.style.natural',
  'topographic-elevation': 'siteContext.style.topo',
  'shadow-study': 'siteContext.style.shadow',
};
const MASSING_OPTIONS: ReadonlyArray<{
  value: FootprintMassingMode;
  labelKey: 'siteContext.massing.sourceHeights' | 'siteContext.massing.estimated' | 'siteContext.massing.planar';
}> = [
  { value: 'source-heights', labelKey: 'siteContext.massing.sourceHeights' },
  { value: 'estimated', labelKey: 'siteContext.massing.estimated' },
  { value: 'planar', labelKey: 'siteContext.massing.planar' },
];

export function WorldwideContextSection({
  modelId,
  addModel,
}: {
  modelId: string;
  addModel: (file: File) => Promise<void>;
}) {
  const { t } = useTranslation();
  const visualStyle = useViewerStore((s) => s.siteContextVisualStyle);
  const hasLoadedTerrain = useViewerStore((s) => [...s.siteContextModels.values()].some((m) => m.kind === 'terrain'));
  const bagCoverage = useViewerStore(s => {
    for (const info of s.siteContextModels.values()) {
      if (info.snapshot?.sources.some(source => source.providerId === '3dbag' && source.id === '3dbag:area')) {
        return info.snapshot.coverage;
      }
    }
    return null;
  });
  const [radius, setRadius] = useState<number>(lastWorldwideRadius);
  const updateRadius = (next: number) => {
    lastWorldwideRadius = next;
    setRadius(next);
  };
  const [massingMode, setMassingMode] = useState<FootprintMassingMode>('estimated');
  const [loading, setLoading] = useState<'terrain' | 'buildings' | '3dbag-area' | 'cut' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeWorldwideContextPlan(modelId, radius, onStoreChange),
    [modelId, radius],
  );
  const getSnapshot = useCallback(
    () => getWorldwideContextPlanSnapshot(modelId, radius),
    [modelId, radius],
  );
  const plan = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (!plan) return null;

  const providers = [...new Set(
    plan.plan.layers.flatMap((layer) => layer.patches.flatMap((patch) => patch.choices.map((c) => `${c.providerId}/${c.datasetId}`))),
  )];

  const loadLayer = async (kind: 'terrain' | 'buildings' | '3dbag-area') => {
    setLoading(kind);
    setError(null);
    try {
      if (kind === '3dbag-area') {
        if (plan.threeDBagBounds) await addModel(buildThreeDBagAreaRequestFile(plan.threeDBagBounds));
      } else if (kind === 'terrain') {
        await addModel(buildElevationRequestFile(plan.bounds));
      } else {
        const groundGrid = extractTerrainGroundGrid(plan.crs, undefined, plan.projectedCenter);
        await addModel(buildFootprintRequestFile(plan.bounds, plan.crs, massingMode, groundGrid));
      }
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(null);
    }
  };

  const cutBuildingPad = async () => {
    setLoading('cut');
    setError(null);
    try {
      await cutAnchorFootprintFromTerrain(modelId);
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="border-t border-border pt-2 space-y-2" data-testid="worldwide-context-section">
      <div className="flex items-center gap-1.5">
        <Globe className="h-3 w-3 text-muted-foreground shrink-0" />
        <span className="text-xs font-medium text-foreground">{t('siteContext.worldwide.title')}</span>
      </div>
      <WorldContextToggle />
      <p className="text-2xs font-mono text-muted-foreground">
        {plan.lat.toFixed(4)}°, {plan.lon.toFixed(4)}° · {plan.crs}
      </p>
      {providers.length > 0 && (
        <p className="text-2xs text-muted-foreground">
          {t('siteContext.worldwide.providers', { providers: providers.join(', ') })}
        </p>
      )}
      <SegmentedControl
        label={t('siteContext.section.radius')}
        size="sm"
        value={String(radius)}
        disabled={loading !== null}
        options={WORLDWIDE_RADII.map((r) => ({ value: String(r), label: t('siteContext.section.radiusValue', { radius: r }) }))}
        onValueChange={(v) => updateRadius(Number(v))}
      />
      <SegmentedControl
        label={t('siteContext.style.label')}
        size="sm"
        value={visualStyle}
        disabled={loading !== null}
        options={CONTEXT_VISUAL_STYLES.map((s) => ({ value: s, label: t(STYLE_LABEL_KEY[s]) }))}
        onValueChange={(v) => applySiteContextVisualStyle(v as ContextVisualStyle)}
      />
      <SegmentedControl
        label={t('siteContext.massing.label')}
        size="sm"
        value={massingMode}
        disabled={loading !== null}
        options={MASSING_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey) }))}
        onValueChange={(v) => setMassingMode(v as FootprintMassingMode)}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={loading !== null} onClick={() => { void loadLayer('terrain'); }}>
          <Mountain className="h-3 w-3" />{t('siteContext.worldwide.loadTerrain')}
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={loading !== null} onClick={() => { void loadLayer('buildings'); }}>
          {t('siteContext.worldwide.loadFootprints')}
        </Button>
        {plan.threeDBagBounds && (
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={loading !== null} onClick={() => { void loadLayer('3dbag-area'); }}>
            3DBAG · LoD2.2
          </Button>
        )}
        {hasLoadedTerrain && (
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={loading !== null} onClick={() => { void cutBuildingPad(); }}>
            <Scissors className="h-3 w-3" />{t('siteContext.worldwide.cutPad')}
          </Button>
        )}
      </div>
      <p className="text-2xs text-muted-foreground">{t('siteContext.worldwide.caveat')}</p>
      {bagCoverage?.status === 'partial' && (
        <output className="block text-2xs text-muted-foreground">
          3DBAG · {t('siteContext.card.incomplete')}. {bagCoverage.reasons.join(' ')}
        </output>
      )}
      {error && <p role="alert" className="text-xs text-error">{error}</p>}
    </div>
  );
}
