/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AnimationSettingsPopover — compact dropdown from the Gantt toolbar that
 * controls the 4D animation behaviour.
 *
 * Two conceptual layers:
 *   • **Timing** — schedule-driven visibility: hide upcoming products,
 *     remove demolished ones. Always available.
 *   • **Colour overlays** (phased only, opt-in) — task-type palette with
 *     a fully editable colour picker on each swatch.
 *
 * Layout rationale: in phased mode the palette editor is front and centre
 * (right after the style tiles) so users can actually find it — previous
 * iterations buried it at the bottom of the popover and the common
 * complaint was "I don't see how I can change colours". Each swatch is a
 * 20 px clickable preview bound to a native `<input type="color">`.
 */

import { useCallback } from 'react';
import { RotateCcw, Paintbrush, Palette, Eye, Film } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { ACTIVE_STATE_CLASS } from '@/components/ui/active-state';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { PlainButton } from '@/components/ui/plain-button';
import { RangeInput } from '@/components/ui/range-input';
import { cn } from '@/lib/utils';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import {
  DEFAULT_PALETTE,
  type TaskPaletteKey,
  type RGBA,
} from './schedule-animator';
import {
  PALETTE_LEGEND,
  PaletteRow,
  PaletteSwatch,
  StyleTile,
  ToggleRow,
  hexToRgb,
  rgbEquals,
} from './AnimationSettingsControls';

interface AnimationSettingsPopoverProps {
  animationEnabled: boolean;
  onToggleAnimation: () => void;
}

export function AnimationSettingsPopover({
  animationEnabled,
  onToggleAnimation,
}: AnimationSettingsPopoverProps) {
  const { t, locale } = useTranslation();
  const settings = useViewerStore(s => s.animationSettings);
  const patch = useViewerStore(s => s.patchAnimationSettings);
  const reset = useViewerStore(s => s.resetAnimationSettings);

  // Minimal / Phased tiles are presets over the underlying colour
  // flags, not a separate mode flag. "Phased" turns on task-type
  // coloring at a sensible default intensity; "Minimal" turns every
  // colour overlay off. Users can still toggle individual flags
  // inside the Phased panel after picking either preset.
  const applyMinimalPreset = useCallback(() => patch({
    colorizeByTaskType: false,
    showPreparationGhost: false,
    showCompletedTint: false,
    paletteIntensity: 0,
  }), [patch]);
  const applyPhasedPreset = useCallback(() => patch({
    colorizeByTaskType: true,
    paletteIntensity: 0.6,
    // Leave ghost / completed off by default — power-user toggles inside.
  }), [patch]);

  const setPaletteColor = useCallback((key: TaskPaletteKey, hex: string) => {
    const rgb = hexToRgb(hex);
    if (!rgb) return;
    const prev = settings.palette[key] ?? DEFAULT_PALETTE[key];
    // Preserve the existing alpha — the native picker is opaque so we only
    // update RGB. Keeps the PREPARATION ghost at its baked low alpha even
    // when users edit its hue.
    const next: RGBA = [rgb[0], rgb[1], rgb[2], prev[3]];
    patch({ palette: { ...settings.palette, [key]: next } });
  }, [patch, settings.palette]);

  const resetPaletteEntry = useCallback((key: TaskPaletteKey) => {
    patch({ palette: { ...settings.palette, [key]: DEFAULT_PALETTE[key] } });
  }, [patch, settings.palette]);

  // Derive the tile state from the underlying flags — "phased" means
  // at least one colour overlay is on. No separate `style` bit.
  const phased = settings.colorizeByTaskType
    || settings.showPreparationGhost
    || settings.showCompletedTint;
  const palette = settings.palette;
  const prepColor = palette.PREPARATION ?? DEFAULT_PALETTE.PREPARATION;
  const prepIsDefault = rgbEquals(prepColor, DEFAULT_PALETTE.PREPARATION);
  const completedColor = palette.COMPLETED ?? DEFAULT_PALETTE.COMPLETED;
  const completedIsDefault = rgbEquals(completedColor, DEFAULT_PALETTE.COMPLETED);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={t('schedule.animation.settingsAriaLabel')}
          tooltip={t('schedule.animation.settingsTooltip')}
          size="icon-sm"
          className={cn(animationEnabled && ACTIVE_STATE_CLASS)}
        >
          <Film className="h-4 w-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-90 max-w-(--radix-dropdown-menu-content-available-width) p-3 max-h-[min(80vh,700px,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto">
        {/* ── Master toggle ────────────────────────────────────────── */}
        <div className="flex items-center justify-between gap-3 pb-2">
          <div className="grid gap-0.5">
            <span className="text-sm font-medium">{t('schedule.animation.title')}</span>
            <span className="text-2xs text-muted-foreground">{t('schedule.animation.titleDescription')}</span>
          </div>
          <Switch checked={animationEnabled} onCheckedChange={onToggleAnimation} />
        </div>

        <DropdownMenuSeparator />

        {/* ── Style tiles — two ways to visualize the schedule ─────── */}
        <div className="grid gap-1.5 py-2">
          <Label className="text-2xs uppercase tracking-wide text-muted-foreground">{t('schedule.animation.styleLabel')}</Label>
          <div className="grid grid-cols-2 gap-2">
            <StyleTile
              icon={<Eye className="h-3.5 w-3.5" />}
              label={t('schedule.animation.minimalLabel')}
              description={t('schedule.animation.minimalDescription')}
              active={!phased}
              onSelect={() => applyMinimalPreset()}
            />
            <StyleTile
              icon={<Palette className="h-3.5 w-3.5" />}
              label={t('schedule.animation.phasedLabel')}
              description={t('schedule.animation.phasedDescription')}
              active={phased}
              onSelect={() => applyPhasedPreset()}
            />
          </div>
        </div>

        {/* ── Phased: palette editor FIRST so it's impossible to miss ── */}
        {phased && (
          <>
            <DropdownMenuSeparator />
            <div className="grid gap-1.5 py-2">
              <div className="flex items-center gap-1.5">
                <Paintbrush className="h-3 w-3 text-primary" />
                <Label className="text-2xs uppercase tracking-wide text-muted-foreground">{t('schedule.animation.taskTypePaletteLabel')}</Label>
              </div>
              <span className="text-2xs text-muted-foreground">{t('schedule.animation.paletteHint')}</span>
              <div className="grid grid-cols-1 gap-0.5 pt-1">
                {PALETTE_LEGEND.map(entry => {
                  const current = palette[entry.key] ?? DEFAULT_PALETTE[entry.key];
                  return (
                    <PaletteRow
                      key={entry.key}
                      label={t(entry.labelKey)}
                      colorKey={entry.key}
                      rgba={current}
                      onChange={setPaletteColor}
                      onResetEntry={resetPaletteEntry}
                      isDefault={rgbEquals(current, DEFAULT_PALETTE[entry.key])}
                    />
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* ── Minimal: clear CTA explaining what phased adds ───────── */}
        {!phased && (
          <>
            <DropdownMenuSeparator />
            <PlainButton row
              onClick={() => applyPhasedPreset()}
              className="rounded-md border border-primary/40 bg-primary/5 hover:bg-primary/10 px-3 py-2 my-1"
            >
              <div className="flex items-center gap-1.5">
                <Palette className="h-3.5 w-3.5 text-primary" />
                <span className="text-xs font-medium">{t('schedule.animation.switchToPhasedCta')}</span>
              </div>
              <span className="text-2xs text-muted-foreground">
                {t('schedule.animation.switchToPhasedHint')}
              </span>
            </PlainButton>
          </>
        )}

        <DropdownMenuSeparator />

        {/* ── Timing-layer toggles (always visible) ────────────────── */}
        <div className="grid gap-2 py-2">
          <Label className="text-2xs uppercase tracking-wide text-muted-foreground">{t('schedule.animation.timingLabel')}</Label>
          <ToggleRow
            label={t('schedule.animation.hideUpcomingLabel')}
            description={t('schedule.animation.hideUpcomingDescription')}
            checked={settings.hideBeforePreparation}
            onChange={v => patch({ hideBeforePreparation: v })}
          />
          <ToggleRow
            label={t('schedule.animation.hideUnscheduledLabel')}
            description={t('schedule.animation.hideUnscheduledDescription')}
            checked={settings.hideUntaskedProducts}
            onChange={v => patch({ hideUntaskedProducts: v })}
          />
          <ToggleRow
            label={t('schedule.animation.animateDemolitionLabel')}
            description={t('schedule.animation.animateDemolitionDescription')}
            checked={settings.animateDemolition}
            onChange={v => patch({ animateDemolition: v })}
          />
        </div>

        {phased && (
          <>
            <DropdownMenuSeparator />

            {/* ── Colour-layer toggles ─────────────────────────────── */}
            <div className="grid gap-2 py-2">
              <Label className="text-2xs uppercase tracking-wide text-muted-foreground">
                {t('schedule.animation.colourOverlaysLabel')}
              </Label>
              <ToggleRow
                label={t('schedule.animation.colourByTaskTypeLabel')}
                description={t('schedule.animation.colourByTaskTypeDescription')}
                checked={settings.colorizeByTaskType}
                onChange={v => patch({ colorizeByTaskType: v })}
              />
              <ToggleRow
                label={t('schedule.animation.preparationGhostLabel')}
                description={t('schedule.animation.preparationGhostDescription')}
                checked={settings.showPreparationGhost}
                onChange={v => patch({ showPreparationGhost: v })}
              />

              {settings.showPreparationGhost && (
                <div className="flex items-center justify-between gap-3 pl-2 pt-1 border-l-2 border-primary/30">
                  <span className="grid gap-0.5 min-w-0">
                    <span className="text-xs font-medium">{t('schedule.animation.ghostColourLabel')}</span>
                    <span className="text-2xs text-muted-foreground">
                      {t('schedule.animation.ghostColourDescription')}
                    </span>
                  </span>
                  <PaletteSwatch
                    colorKey="PREPARATION"
                    rgba={prepColor}
                    onChange={setPaletteColor}
                    isDefault={prepIsDefault}
                  />
                </div>
              )}

              <ToggleRow
                label={t('schedule.animation.tintCompletedLabel')}
                description={t('schedule.animation.tintCompletedDescription')}
                checked={settings.showCompletedTint}
                onChange={v => patch({ showCompletedTint: v })}
              />

              {settings.showCompletedTint && (
                <div className="flex items-center justify-between gap-3 pl-2 pt-1 border-l-2 border-primary/30">
                  <span className="grid gap-0.5 min-w-0">
                    <span className="text-xs font-medium">{t('schedule.animation.completedColourLabel')}</span>
                    <span className="text-2xs text-muted-foreground">
                      {t('schedule.animation.completedColourDescription')}
                    </span>
                  </span>
                  <PaletteSwatch
                    colorKey="COMPLETED"
                    rgba={completedColor}
                    onChange={setPaletteColor}
                    isDefault={completedIsDefault}
                  />
                </div>
              )}
            </div>

            <DropdownMenuSeparator />

            {/* ── Sliders ──────────────────────────────────────────── */}
            <div className="grid gap-3 py-2">
              <div className="grid gap-1">
                <div className="flex items-center justify-between">
                  <Label htmlFor="prep-days" className="text-xs">{t('schedule.animation.lookAheadWindowLabel')}</Label>
                  <span className="text-xs font-mono text-muted-foreground">{t('schedule.animation.lookAheadWindowValue', { count: settings.preparationDays, days: formatLocaleNumber(locale, settings.preparationDays) })}</span>
                </div>
                <RangeInput
                  id="prep-days"
                  min={0}
                  max={14}
                  step={1}
                  value={settings.preparationDays}
                  onChange={(e) => patch({ preparationDays: Number(e.target.value) })}
                />
              </div>

              <div className="grid gap-1">
                <div className="flex items-center justify-between">
                  <Label htmlFor="palette-intensity" className="text-xs">{t('schedule.animation.colourIntensityLabel')}</Label>
                  <span className="text-xs font-mono text-muted-foreground">
                    {formatLocaleNumber(locale, settings.paletteIntensity, { style: 'percent', maximumFractionDigits: 0 })}
                  </span>
                </div>
                <RangeInput
                  id="palette-intensity"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(settings.paletteIntensity * 100)}
                  onChange={(e) => patch({ paletteIntensity: Number(e.target.value) / 100 })}
                />
                <span className="text-2xs text-muted-foreground">
                  {t('schedule.animation.colourIntensityHint')}
                </span>
              </div>
            </div>
          </>
        )}

        <DropdownMenuSeparator />

        <div className="flex items-center justify-end pt-1">
          <Button size="sm" variant="ghost" onClick={reset} className="gap-1.5 text-xs">
            <RotateCcw className="h-3 w-3" />
            {t('schedule.animation.resetDefaults')}
          </Button>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
