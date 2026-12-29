/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Copy, Crosshair, Play } from 'lucide-react';
import type { ClashMode } from '@ifc-lite/clash';
import { PlainButton } from '@/components/ui/plain-button';
import { Input } from '@/components/ui/input';
import type { ClashPreset } from '@/lib/clash/persistence';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { useTranslation } from '@/i18n';
import { AnalysisRunButton } from '../analysis/AnalysisRunActions';
import { ClashHostRules } from './ClashHostRules';
import { SEVERITY } from './severity';

export interface ClashDetectionControlsProps {
  mode: ClashMode;
  tolerance: number;
  clearance: number;
  running: boolean;
  shapeOnly: boolean;
  shapeOnlyReason: string | undefined;
  presets: readonly ClashPreset[];
  onSetMode: (mode: ClashMode) => void;
  onSetTolerance: (value: number) => void;
  onSetClearance: (value: number) => void;
  onRunAll: () => Promise<void>;
  onRunDuplicates: () => Promise<void>;
  onRunMatrix: () => Promise<void>;
  onRunHostRules: () => Promise<void>;
  onRunPreset: (presetId: string) => Promise<void>;
  onCancel: () => void;
}

/** Detection controls: host rules, mode/tolerance/clearance inputs, run actions, and quick presets. */
export function ClashDetectionControls({
  mode,
  tolerance,
  clearance,
  running,
  shapeOnly,
  shapeOnlyReason,
  presets,
  onSetMode,
  onSetTolerance,
  onSetClearance,
  onRunAll,
  onRunDuplicates,
  onRunMatrix,
  onRunHostRules,
  onRunPreset,
  onCancel,
}: ClashDetectionControlsProps) {
  const { t } = useTranslation();

  return (
    <>
      <ClashHostRules run={onRunHostRules} running={running} shapeOnlyReason={shapeOnlyReason} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex max-w-full flex-wrap rounded-md border border-border text-xs">
          {(['hard', 'clearance'] as const).map((m) => (
            // The selected mode is the shared pressed state (#8802 R4), so
            // the panel's one solid primary stays "Detect all clashes".
            <Button key={m} type="button" variant="toggle" aria-pressed={mode === m} onClick={() => onSetMode(m)}
              className="h-auto flex-auto rounded-sm px-2.5 py-1 text-xs font-normal">
              {t(m === 'hard' ? 'clashPanel.help.hardLabel' : 'clashPanel.help.clearanceLabel')}
            </Button>
          ))}
        </div>
        <label className="flex items-center gap-1 text-xs text-muted-foreground" title={t('clashPanel.tolLabelTooltip')}>
          {t('clashPanel.help.tolAbbrev')}
          <Input
            type="number"
            step={0.001}
            min={0}
            value={tolerance}
            onChange={(e) => onSetTolerance(Number(e.target.value))}
            className="h-auto w-16 rounded border-border px-1.5 py-0.5 text-xs text-foreground shadow-none"
          />
        </label>
        {mode === 'clearance' && (
          <label className="flex items-center gap-1 text-xs text-muted-foreground" title={t('clashPanel.gapLabelTooltip')}>
            {t('clashPanel.help.gapAbbrev')}
            <Input
              type="number"
              step={0.01}
              min={0}
              value={clearance}
              onChange={(e) => onSetClearance(Number(e.target.value))}
              className="h-auto w-16 rounded border-border px-1.5 py-0.5 text-xs text-foreground shadow-none"
            />
          </label>
        )}
      </div>

      <AnalysisRunButton
        className="h-8"
        running={running}
        canRun={!shapeOnly}
        title={shapeOnlyReason}
        onRun={() => { void onRunAll(); }}
        onCancel={onCancel}
        runLabel={t('clashPanel.detectAll')}
        cancelLabel={t('clashPanel.cancel')}
        icon={<Crosshair className="h-4 w-4" aria-hidden="true" />}
        {...tourAnchor(TOUR_ANCHORS.clashRun)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="h-auto min-h-7 flex-auto whitespace-normal py-1 text-xs"
          disabled={running || shapeOnly}
          onClick={() => void onRunDuplicates()}
          title={shapeOnlyReason ?? t('clashPanel.findDuplicatesTooltip')}
        >
          <Copy className="h-3.5 w-3.5 mr-1.5" />
          {t('clashPanel.findDuplicates')}
        </Button>
        <Button
          variant="outline"
          className="h-auto min-h-7 flex-auto whitespace-normal py-1 text-xs"
          disabled={running || shapeOnly}
          onClick={() => void onRunMatrix()}
          title={shapeOnlyReason ?? t('clashPanel.disciplineMatrixTooltip')}
        >
          <Play className="h-3.5 w-3.5 mr-1.5" />
          {t('clashPanel.disciplineMatrix')}
        </Button>
      </div>

      {presets.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <PlainButton
              key={p.id}
              disabled={running || shapeOnly}
              onClick={() => void onRunPreset(p.id)}
              title={shapeOnlyReason ?? p.description}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs transition-colors',
                'border-border hover:bg-muted disabled:opacity-50',
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: SEVERITY[p.severity].color }} />
              {p.name}
            </PlainButton>
          ))}
        </div>
      )}
    </>
  );
}
