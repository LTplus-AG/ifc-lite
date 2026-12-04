/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Visibility dropdown body used by the ribbon and Settings: class
 * toggles, the Model/Types 3D view switch, and load-time geometry settings.
 *
 * Settings-style panel (not a list of menu-items): each row is a plain
 * <label> wrapping a right-aligned Switch, so toggling does NOT close
 * the menu — users routinely flip several classes in one pass. State
 * reads two ways: the switch position and the row dimming when off.
 * The preference rows render unconditionally (persisted, sticky across
 * models/reloads); toggling a class the model lacks is a no-op. The two
 * exceptions are state reports rather than preferences, and appear only when
 * they have something to say: the Model/Types switch (needs type geometry) and
 * the pinned-detail notice (needs a stored `?geomTier=` override).
 */

import React from 'react';
import {
  ArrowDownToLine,
  Box,
  BoxSelect,
  Boxes,
  Building2,
  Gauge,
  Grid3x3,
  Layers2,
  Pencil,
  Shapes,
  SquareX,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Separator } from '@/components/ui/separator';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { isPreviewTier } from '@/store/constants';
import { cn } from '@/lib/utils';
import { openSettings } from '@/lib/settings/open-settings';
import { structuralGlyphsMasked, structuralGlyphsVisible, toggleStructuralGlyphs } from '@/lib/visibility/structural-view';

interface ClassVisibilityRowProps {
  /** Colored class glyph (caller sets the tint). */
  icon: React.ReactNode;
  label: string;
  /** One-line plain-language hint about what the IFC class covers. */
  description: string;
  /** What the toggle does not reach, on its own line so it is never cut off. */
  note?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

/**
 * One row of the Visibility panel: colored class icon + label/description
 * on the left, a Switch on the right. The whole row is a <label>, so a
 * click anywhere toggles the switch and — because it isn't a menu item —
 * the dropdown stays open for flipping several classes in a row. The left
 * cluster dims when off so on/off reads from saturation as well as the
 * switch position.
 */
function ClassVisibilityRow({ icon, label, description, note, checked, onChange }: ClassVisibilityRowProps) {
  const noteId = React.useId();
  return (
    <label className="group flex items-center justify-between gap-3 rounded-md px-2 py-1.5 cursor-pointer hover:bg-muted/50 transition-colors">
      <span className="grid gap-0.5 min-w-0">
        <span className={cn('flex items-center gap-2.5 min-w-0 transition-opacity', !checked && 'opacity-50')}>
          {icon}
          <span className="grid gap-0.5 min-w-0">
            <span className="text-sm leading-tight truncate">{label}</span>
            <span className="text-2xs leading-tight text-muted-foreground truncate">{description}</span>
          </span>
        </span>
        {/* Not dimmed with the row, and read as the switch's description rather than part of its name. */}
        {note && <span id={noteId} aria-hidden className="pl-[26px] text-2xs leading-snug text-muted-foreground">{note}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-describedby={note ? noteId : undefined} />
    </label>
  );
}

/**
 * How many of the class toggles are on — surfaced in the menu header
 * (and on ribbon trigger tooltips) so the user sees scene state at a
 * glance.
 */
export function useVisibleClassCount(): { visible: number; total: number } {
  const typeVisibility = useViewerStore((state) => state.typeVisibility);
  const structuralViewMode = useViewerStore((state) => state.structuralViewMode);
  const toggles = [
    typeVisibility.spaces,
    typeVisibility.spatialZones,
    typeVisibility.openings,
    typeVisibility.virtualElements,
    typeVisibility.site,
    typeVisibility.ifcAnnotations,
    typeVisibility.ifcGrid,
    structuralGlyphsVisible(typeVisibility, structuralViewMode),
  ];
  return { visible: toggles.filter(Boolean).length, total: toggles.length };
}

export function ClassVisibilityMenuContent({ align = 'start' }: { align?: 'start' | 'end' }) {
  return <DropdownMenuContent align={align} className="w-[300px] p-1.5"><ClassVisibilityControls inMenu /></DropdownMenuContent>;
}

/** The same settings controls, hosted by a ribbon menu or a keyboard-friendly dialog. */
export function ClassVisibilityControls({ inMenu = false, onNavigate }: { inMenu?: boolean; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const controlId = React.useId();
  const typeVisibility = useViewerStore((state) => state.typeVisibility);
  const toggleTypeVisibility = useViewerStore((state) => state.toggleTypeVisibility);
  const resetTypeVisibility = useViewerStore((state) => state.resetTypeVisibility);
  const structuralViewMode = useViewerStore((state) => state.structuralViewMode);
  const glyphsMasked = structuralGlyphsMasked(typeVisibility, structuralViewMode);
  // #957 follow-up: Model/Types 3D view switch — 'model' shows placed
  // occurrences (default), 'types' shows the type-library shapes.
  const typeViewMode = useViewerStore((state) => state.typeViewMode);
  const setTypeViewMode = useViewerStore((state) => state.setTypeViewMode);
  // Only models with type-library geometry (RepresentationMap shapes) can show
  // anything in "Types" mode, so the switch is hidden for the common
  // occurrence-only model. Derived in ViewportContainer from the merged meshes.
  const hasTypeGeometry = useViewerStore((state) => state.hasTypeGeometry);
  const mergeLayers = useViewerStore((state) => state.mergeLayers);
  const setMergeLayers = useViewerStore((state) => state.setMergeLayers);
  const geometryMode = useViewerStore((state) => state.geometryMode);
  const setGeometryMode = useViewerStore((state) => state.setGeometryMode);
  // #2544: a pinned `?geomTier=` override is otherwise invisible and permanent.
  const geomTierOverride = useViewerStore((state) => state.geomTierOverride);
  const { visible: visibleClassCount, total: classToggleCount } = useVisibleClassCount();

  return (
    <>
      {/* Model / Types 3D view switch (#957 follow-up). A type carries a
          RepresentationMap whose shape is drawn at its MappingOrigin; "Types"
          shows that type library, "Model" shows the placed occurrences. The
          two are mutually exclusive — toggling re-filters the cached mesh set
          instantly (no reload). Only rendered when the model actually has
          type-library geometry — most carry only occurrence geometry, where
          "Types" would be empty, so the switch would just be a dead control. */}
      {hasTypeGeometry && (
        <>
          <div className="px-1.5 pb-1 pt-0.5">
            <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('classVisibility.viewHeading')}
            </span>
          </div>
          <div className="flex gap-1 px-1.5 pb-1.5" role="radiogroup" aria-label={t('classVisibility.viewModeAriaLabel')}>
            <label
              className={cn(
                'flex flex-1 items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors focus-within:ring-2 focus-within:ring-primary',
                typeViewMode === 'model'
                  ? 'border-primary/40 bg-primary/10 text-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-muted/50',
              )}
            >
              <input type="radio" name={`${controlId}-type-view-mode`} value="model" checked={typeViewMode === 'model'} onChange={() => setTypeViewMode('model')} className="sr-only" />
              <Boxes className="h-3.5 w-3.5 shrink-0" />
              {t('classVisibility.modelMode')}
            </label>
            <label
              className={cn(
                'flex flex-1 items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors focus-within:ring-2 focus-within:ring-primary',
                typeViewMode === 'types'
                  ? 'border-primary/40 bg-primary/10 text-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-muted/50',
              )}
            >
              <input type="radio" name={`${controlId}-type-view-mode`} value="types" checked={typeViewMode === 'types'} onChange={() => setTypeViewMode('types')} className="sr-only" />
              <Shapes className="h-3.5 w-3.5 shrink-0" />
              {t('classVisibility.typesMode')}
            </label>
          </div>

          <Separator className="my-1" />
        </>
      )}

      <div className="flex items-center justify-between gap-2 px-1.5 pb-1 pt-0.5">
        <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t('classVisibility.heading')}
        </span>
        <div className="flex items-center gap-1">
          <span className="text-2xs tabular-nums text-muted-foreground">
            {visibleClassCount}/{classToggleCount}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-2xs font-medium text-muted-foreground hover:text-foreground"
            onClick={resetTypeVisibility}
          >
            {t('classVisibility.reset')}
          </Button>
        </div>
      </div>

      <ClassVisibilityRow
        icon={<Box className="h-4 w-4 shrink-0" style={{ color: '#33d9ff' }} />}
        label={t('classVisibility.spaces.label')}
        description={t('classVisibility.spaces.description')}
        checked={typeVisibility.spaces}
        onChange={() => toggleTypeVisibility('spaces')}
      />
      <ClassVisibilityRow
        icon={<Box className="h-4 w-4 shrink-0" style={{ color: '#b85af2' }} />}
        label={t('classVisibility.spatialZones.label')}
        description={t('classVisibility.spatialZones.description')}
        checked={typeVisibility.spatialZones}
        onChange={() => toggleTypeVisibility('spatialZones')}
      />
      <ClassVisibilityRow
        icon={<SquareX className="h-4 w-4 shrink-0" style={{ color: '#ff6b4a' }} />}
        label={t('classVisibility.openings.label')}
        description={t('classVisibility.openings.description')}
        note={t('classVisibility.openings.note')}
        checked={typeVisibility.openings}
        onChange={() => toggleTypeVisibility('openings')}
      />
      <ClassVisibilityRow
        icon={<BoxSelect className="h-4 w-4 shrink-0" style={{ color: '#9aa0a6' }} />}
        label={t('classVisibility.virtualElements.label')}
        description={t('classVisibility.virtualElements.description')}
        checked={typeVisibility.virtualElements}
        onChange={() => toggleTypeVisibility('virtualElements')}
      />
      <ClassVisibilityRow
        icon={<Building2 className="h-4 w-4 shrink-0" style={{ color: '#66cc4d' }} />}
        label={t('classVisibility.site.label')}
        description={t('classVisibility.site.description')}
        checked={typeVisibility.site}
        onChange={() => toggleTypeVisibility('site')}
      />
      <ClassVisibilityRow
        icon={<Pencil className="h-4 w-4 shrink-0" style={{ color: '#e4b400' }} />}
        label={t('classVisibility.annotations.label')}
        description={t('classVisibility.annotations.description')}
        checked={typeVisibility.ifcAnnotations}
        onChange={() => toggleTypeVisibility('ifcAnnotations')}
      />
      <ClassVisibilityRow
        icon={<Grid3x3 className="h-4 w-4 shrink-0" style={{ color: '#e4b400' }} />}
        label={t('classVisibility.grids.label')}
        description={t('classVisibility.grids.description')}
        checked={typeVisibility.ifcGrid}
        onChange={() => toggleTypeVisibility('ifcGrid')}
      />
      <ClassVisibilityRow
        icon={<ArrowDownToLine className="h-4 w-4 shrink-0 text-status-ok" />}
        label={t('classVisibility.structuralGlyphs.label')}
        // The switch reports the drawn layer: Physical masks the glyphs whatever the preference (#10604).
        description={glyphsMasked ? t('classVisibility.structuralGlyphs.maskedHint') : t('classVisibility.structuralGlyphs.description')}
        checked={structuralGlyphsVisible(typeVisibility, structuralViewMode)}
        onChange={() => toggleStructuralGlyphs(useViewerStore.getState())}
      />

      <Separator className="my-1" />

      {/* Merge multilayer walls rebuilds geometry, so unlike the live
          toggles above it only takes effect on the next model load.
          The "· on reload" suffix carries that nuance inline — keeps
          the row identical in shape to the others (no header, no chip
          crowding the long label). */}
      <label htmlFor={`${controlId}-merge-layers-switch`} className="group flex items-center justify-between gap-3 rounded-md px-2 py-1.5 cursor-pointer hover:bg-muted/50 transition-colors">
        <span className={cn('flex items-center gap-2.5 min-w-0 transition-opacity', !mergeLayers && 'opacity-50')}>
          <Layers2 className="h-4 w-4 shrink-0 text-primary" />
          <span className="grid gap-0.5 min-w-0">
            <span className="text-sm leading-tight truncate">{t('classVisibility.mergeLayers.label')}</span>
            <span className="text-2xs leading-tight text-muted-foreground truncate">
              {t('classVisibility.mergeLayers.description')}
            </span>
          </span>
        </span>
        <Switch id={`${controlId}-merge-layers-switch`} checked={mergeLayers} onCheckedChange={(next) => setMergeLayers(next === true)} />
      </label>

      {/* Fast vs Exact geometry — like merge-layers, a load-time geometry
          input that only takes effect on the next model load ("· on reload").
          Fast skips sub-10% detail cuts + auto-lowers density on heavy models
          for quick first paint; Exact keeps every cut at full density for
          display/measure/export fidelity. */}
      <label htmlFor={`${controlId}-fast-geometry-switch`} className="group flex items-center justify-between gap-3 rounded-md px-2 py-1.5 cursor-pointer hover:bg-muted/50 transition-colors">
        <span className={cn('flex items-center gap-2.5 min-w-0 transition-opacity', geometryMode !== 'fast' && 'opacity-50')}>
          <Zap className="h-4 w-4 shrink-0 text-primary" />
          <span className="grid gap-0.5 min-w-0">
            <span className="text-sm leading-tight truncate">{t('classVisibility.fastGeometry.label')}</span>
            <span className="text-2xs leading-tight text-muted-foreground truncate">
              {geometryMode === 'fast'
                ? t('classVisibility.fastGeometry.descriptionFast')
                : t('classVisibility.fastGeometry.descriptionExact')}
            </span>
          </span>
        </span>
        <Switch
          id={`${controlId}-fast-geometry-switch`}
          checked={geometryMode === 'fast'}
          onCheckedChange={(next) => setGeometryMode(next === true ? 'fast' : 'exact')}
        />
      </label>

      {/* A `?geomTier=` override persists to localStorage from a single link
          visit and then silently governs every later load. Before #2544 nothing
          in the UI said so and the only ways out were `?geomTier=auto` or
          clearing site data — so a borrowed debug link could pin a browser to
          preview fidelity forever. Rendered ONLY while an override is stored:
          for everyone else there is nothing to say, and a permanent "Detail:
          auto" row would be noise. Not a <label>/Switch like the rows above,
          because this is not a preference the user set here; it is a stuck
          state with exactly one useful action. */}
      {geomTierOverride && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-primary/40 bg-primary/5 px-2 py-1.5">
          <span className="flex items-center gap-2.5 min-w-0">
            <Gauge className="h-4 w-4 shrink-0 text-primary" />
            <span className="grid gap-0.5 min-w-0">
              <span className="text-sm leading-tight truncate">{t('classVisibility.pinnedDetail.label', { tier: geomTierOverride })}</span>
              <span className="text-2xs leading-tight text-muted-foreground truncate">
                {isPreviewTier(geomTierOverride) && geometryMode !== 'fast'
                  ? t('classVisibility.pinnedDetail.descriptionIgnored')
                  : t('classVisibility.pinnedDetail.descriptionOverrides')}
              </span>
            </span>
          </span>
          <PerformanceSettingsAction inMenu={inMenu} onNavigate={onNavigate}>
            {t('classVisibility.performanceSettings')}
          </PerformanceSettingsAction>
        </div>
      )}
    </>
  );
}

function PerformanceSettingsAction({ inMenu, onNavigate, children }: { inMenu: boolean; onNavigate?: () => void; children: React.ReactNode }) {
  const open = () => { onNavigate?.(); openSettings('performance'); };
  const button = <Button size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-2xs font-semibold uppercase tracking-wider"
    onClick={inMenu ? undefined : open}>{children}</Button>;
  return inMenu ? <DropdownMenuItem asChild onSelect={open}>{button}</DropdownMenuItem> : button;
}
