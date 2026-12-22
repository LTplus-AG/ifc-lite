/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Palette helpers and sub-controls extracted from `AnimationSettingsPopover`
 * so the popover remains within the 400-line module budget.
 */

import { useId } from 'react';
import { RotateCcw } from 'lucide-react';
import { ACTIVE_BORDERED_STATE_CLASS } from '@/components/ui/active-state';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { PlainButton } from '@/components/ui/plain-button';
import { ColorInput } from '@/components/ui/color-input';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/utils';
import type { RGBA, TaskPaletteKey } from './schedule-animator';

/** Palette entries surfaced in the customizer — every IfcTaskTypeEnum
 *  value the animator uses. Ordered by expected real-world frequency. */
export const PALETTE_LEGEND: { key: TaskPaletteKey; labelKey: TranslationKey }[] = [
  { key: 'CONSTRUCTION', labelKey: 'schedule.animation.taskType.construction' },
  { key: 'INSTALLATION', labelKey: 'schedule.animation.taskType.installation' },
  { key: 'RENOVATION', labelKey: 'schedule.animation.taskType.renovation' },
  { key: 'MAINTENANCE', labelKey: 'schedule.animation.taskType.maintenance' },
  { key: 'LOGISTIC', labelKey: 'schedule.animation.taskType.logistic' },
  { key: 'OPERATION', labelKey: 'schedule.animation.taskType.operation' },
  { key: 'MOVE', labelKey: 'schedule.animation.taskType.move' },
  { key: 'ATTENDANCE', labelKey: 'schedule.animation.taskType.attendance' },
  { key: 'DEMOLITION', labelKey: 'schedule.animation.taskType.demolition' },
  { key: 'DISMANTLE', labelKey: 'schedule.animation.taskType.dismantle' },
  { key: 'REMOVAL', labelKey: 'schedule.animation.taskType.removal' },
  { key: 'DISPOSAL', labelKey: 'schedule.animation.taskType.disposal' },
  { key: 'USERDEFINED', labelKey: 'schedule.animation.taskType.userDefined' },
  { key: 'NOTDEFINED', labelKey: 'schedule.animation.taskType.notDefined' },
];

export function rgbaToCss(rgba: RGBA): string {
  const r = Math.round(rgba[0] * 255);
  const g = Math.round(rgba[1] * 255);
  const b = Math.round(rgba[2] * 255);
  return `rgba(${r},${g},${b},${rgba[3]})`;
}

export function rgbaToHex(rgba: RGBA): string {
  const toHex = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${toHex(rgba[0])}${toHex(rgba[1])}${toHex(rgba[2])}`;
}

/** Parse `#RRGGBB` into [r,g,b] floats 0-1 (alpha left to caller). */
export function hexToRgb(hex: string): [number, number, number] | null {
  const m = hex.match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255];
}

/** Colour-equal within 1/255 — used to spot user-customised entries. */
export function rgbEquals(a: RGBA, b: RGBA): boolean {
  const eps = 1 / 512;
  return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps;
}

export interface StyleTileProps {
  icon: React.ReactNode;
  label: string;
  description: string;
  active: boolean;
  onSelect: () => void;
}

export function StyleTile({ icon, label, description, active, onSelect }: StyleTileProps) {
  return (
    <PlainButton
      onClick={onSelect}
      className={cn('flex flex-col gap-0.5 rounded-md border p-2 text-left', active ? ACTIVE_BORDERED_STATE_CLASS : 'border-input hover:bg-muted/40')}
      aria-pressed={active}
    >
      <span className="flex items-center gap-1.5">
        <span className={active ? 'text-active' : 'text-muted-foreground'}>{icon}</span>
        <span className="text-xs font-medium">{label}</span>
      </span>
      <span className="text-2xs text-muted-foreground">{description}</span>
    </PlainButton>
  );
}

export interface ToggleRowProps {
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

export function ToggleRow({ label, description, checked, onChange }: ToggleRowProps) {
  const switchId = useId();
  return (
    <label htmlFor={switchId} className="flex items-center justify-between gap-3 cursor-pointer">
      <span className="grid gap-0.5 min-w-0">
        <span className="text-xs font-medium truncate">{label}</span>
        <span className="text-2xs text-muted-foreground">{description}</span>
      </span>
      <Switch id={switchId} checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

export interface PaletteRowProps {
  label: string;
  colorKey: TaskPaletteKey;
  rgba: RGBA;
  onChange: (key: TaskPaletteKey, hex: string) => void;
  onResetEntry: (key: TaskPaletteKey) => void;
  isDefault: boolean;
}

/**
 * Full-width palette row — 20 px clickable swatch + friendly label + hex
 * code + per-entry reset on hover when modified. Larger than the old 14 px
 * swatches so the interactive affordance actually reads as a button.
 */
export function PaletteRow({ label, colorKey, rgba, onChange, onResetEntry, isDefault }: PaletteRowProps) {
  const { t } = useTranslation();
  return (
    <div className="group flex items-center gap-2 px-1.5 py-1 rounded hover:bg-muted/40 transition-colors">
      <PaletteSwatch
        colorKey={colorKey}
        rgba={rgba}
        onChange={onChange}
        isDefault={isDefault}
      />
      <div className="flex flex-col min-w-0 flex-1">
        <span className="text-xs font-medium truncate" title={colorKey}>
          {label}
        </span>
        <span className="text-2xs font-mono text-muted-foreground">
          {rgbaToHex(rgba).toUpperCase()}
          {!isDefault && <span className="ml-1 text-primary">• {t('schedule.animation.modifiedTag')}</span>}
        </span>
      </div>
      {!isDefault && (
        <Tooltip>
          <TooltipTrigger asChild>
            <PlainButton
              onClick={() => onResetEntry(colorKey)}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity h-5 w-5 flex items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground shrink-0"
              aria-label={t('schedule.animation.resetEntryAriaLabel', { label })}
            >
              <RotateCcw className="h-3 w-3" />
            </PlainButton>
          </TooltipTrigger>
          <TooltipContent>{t('schedule.animation.resetToDefault')}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

export interface PaletteSwatchProps {
  colorKey: TaskPaletteKey;
  rgba: RGBA;
  onChange: (key: TaskPaletteKey, hex: string) => void;
  /** Kept for parent-side rendering; not used inside the swatch. */
  isDefault?: boolean;
}

/**
 * 20 × 20 px swatch that doubles as a `<input type="color">`. A subtle
 * checker pattern behind the colour communicates alpha (useful for the
 * PREPARATION ghost which has baked low alpha), and a ring on
 * hover/focus confirms it's interactive.
 */
export function PaletteSwatch({ colorKey, rgba, onChange }: PaletteSwatchProps) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        'relative h-5 w-5 rounded shrink-0 cursor-pointer overflow-hidden',
        'hover:ring-2 hover:ring-primary/50 focus-within:ring-2 focus-within:ring-primary/60',
        'transition-shadow',
      )}
      style={{
        // Checkerboard showing through low-alpha colours.
        backgroundImage:
          'linear-gradient(45deg, var(--color-divider) 25%, transparent 25%), linear-gradient(-45deg, var(--color-divider) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--color-divider) 75%), linear-gradient(-45deg, transparent 75%, var(--color-divider) 75%)',
        backgroundSize: '6px 6px',
        backgroundPosition: '0 0, 0 3px, 3px -3px, -3px 0px',
      }}
    >
      {/* The border sits on this layer so the input above covers all 20 px, edge included. */}
      <span
        className="absolute inset-0 rounded border-2 border-border"
        style={{ backgroundColor: rgbaToCss(rgba) }}
        aria-hidden
      />
      <ColorInput
        title={t('schedule.animation.swatchTitle', { colorKey })}
        aria-label={t('schedule.animation.swatchAriaLabel', { colorKey })}
        value={rgbaToHex(rgba)}
        onChange={(e) => onChange(colorKey, e.target.value)}
        className="absolute inset-0 size-full opacity-0"
      />
    </div>
  );
}
