/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The title block a drawing sheet prints (#12572), for the on-screen preview
 * (`Drawing2DCanvas.tsx`), the title block editor and the exported SVG
 * (`useDrawingExport.ts`) alike: all three call {@link resolveSheetTitleBlock}
 * with {@link sheetTitleBlockContext}, so they cannot disagree.
 *
 * The values are resolved at READ time, never stored: an auto-populated field
 * (`project.name`, `date.today`, `drawing.title`) follows the model and the
 * drawing on screen, so switching from a plan to a section re-titles it. A
 * field the user typed carries `manual: true` (set by `updateTitleBlockField`)
 * and is never replaced. A field that already holds text but has no `manual`
 * flag at all is a sheet saved before the flag existed, where only the user
 * could have written it, so it counts as typed too.
 */

import { useMemo, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { DrawingSheet, TitleBlockConfig, TitleBlockField } from '@ifc-lite/drawing-2d';
import { titleBlockWithEffectiveScale } from '@/hooks/titleBlockScaleField';
import { drawnSectionPlane, isPlanCut } from '@/lib/drawing/drawn-section-plane';
import type { IfcDataStore } from '@ifc-lite/parser';
import { collectStoreys, mergedSectionCoordinateInfo, percentToWorld, sectionAxisRange } from '@/lib/section/section-distance';
import { isUserTitleBlockText } from '@/lib/drawing/title-block-ownership';
import { placementCoordinateInfo } from '@/lib/section/placement-coordinate-info';
import { useViewerStore } from '@/store';
import type { SectionPlaneAxis } from '@/store/types';

export interface SheetTitleBlockContext {
  /** IfcProject Name (else LongName) of the anchor model; empty when unknown. */
  projectName: string;
  /** Today's date, as the locale writes it. */
  date: string;
  /** Names the drawing: the storey of a plan, else the cut kind. */
  drawingTitle: string;
}

/** The field's text under `ctx`, or `undefined` when the field keeps its stored value. */
function autoValue(field: TitleBlockField, ctx: SheetTitleBlockContext): string | undefined {
  if (!field.autoPopulate || isUserTitleBlockText(field)) return undefined;
  const value = field.autoPopulateSource === 'project.name' ? ctx.projectName
    : field.autoPopulateSource === 'date.today' ? ctx.date
    : field.autoPopulateSource === 'drawing.title' ? ctx.drawingTitle
    : undefined;
  return value; // '' is a resolved value too: a model without a project name clears an earlier auto name
}

/** `titleBlock` with its auto-populated, not user-owned fields filled from `ctx`; itself when none changes. */
export function resolveSheetTitleBlock(titleBlock: TitleBlockConfig, ctx: SheetTitleBlockContext): TitleBlockConfig {
  const needsValue = (field: TitleBlockField): boolean => {
    const value = autoValue(field, ctx);
    return value !== undefined && value !== field.value;
  };
  if (!titleBlock.fields.some(needsValue)) return titleBlock;
  return {
    ...titleBlock,
    fields: titleBlock.fields.map((field) => (needsValue(field) ? { ...field, value: autoValue(field, ctx)! } : field)),
  };
}

type TitleBlockState = Pick<ReturnType<typeof useViewerStore.getState>, 'models' | 'anchorModelIdOverride' | 'ifcDataStore' | 'geometryResult' | 'modelPlacement'>;

type PrintedTitleBlockStoreState = TitleBlockState & Pick<ReturnType<typeof useViewerStore.getState>, 'drawing2DPlane' | 'sectionPlane'>;

/** Every store field (plus the subscribed local calendar day) the printed title block and the sheet north arrow depend on. */
export type PrintedTitleBlockState = PrintedTitleBlockStoreState & { date?: string };
/**
 * The subscribed slice of the store. The return type makes the compiler demand
 * every field of {@link PrintedTitleBlockStoreState}, so a new dependency cannot be
 * added to the type without also being subscribed to by {@link usePrintedSheetState}.
 */
const printedTitleBlockState = ({
  models, anchorModelIdOverride, ifcDataStore, geometryResult, modelPlacement, drawing2DPlane, sectionPlane,
}: PrintedTitleBlockStoreState): PrintedTitleBlockStoreState => ({
  models, anchorModelIdOverride, ifcDataStore, geometryResult, modelPlacement, drawing2DPlane, sectionPlane,
});

const localCalendarDate = (): string => new Date().toLocaleDateString();
const emptyDate = (): string => '';
const noopSubscribe = (): (() => void) => () => {};

function msUntilNextLocalMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
  return Math.max(50, next.getTime() - now.getTime());
}

const dateListeners = new Set<() => void>();
let midnightTimer: ReturnType<typeof setTimeout> | undefined;
let visibilityBound = false;

function notifyCalendarDateListeners(): void {
  for (const listener of dateListeners) listener();
}

function scheduleNextMidnight(): void {
  if (midnightTimer !== undefined) clearTimeout(midnightTimer);
  midnightTimer = setTimeout(() => {
    midnightTimer = undefined;
    notifyCalendarDateListeners();
    if (dateListeners.size > 0) scheduleNextMidnight();
  }, msUntilNextLocalMidnight(new Date()));
}

function onCalendarVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    notifyCalendarDateListeners();
    if (dateListeners.size > 0) scheduleNextMidnight();
  }
}

function subscribeLocalCalendarDay(listener: () => void): () => void {
  dateListeners.add(listener);
  if (dateListeners.size === 1) {
    scheduleNextMidnight();
    if (typeof document !== 'undefined' && !visibilityBound) {
      document.addEventListener('visibilitychange', onCalendarVisibilityChange);
      visibilityBound = true;
    }
  }
  return () => {
    dateListeners.delete(listener);
    if (dateListeners.size === 0) {
      if (midnightTimer !== undefined) {
        clearTimeout(midnightTimer);
        midnightTimer = undefined;
      }
      if (visibilityBound && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onCalendarVisibilityChange);
        visibilityBound = false;
      }
    }
  };
}

/**
 * Today's formatted local date, subscribed as an external clock that notifies
 * at local midnight and when a hidden tab returns to visibility. Installs no
 * timer or listener when `enabled` is false.
 */
function useLocalCalendarDay(enabled: boolean): string {
  return useSyncExternalStore(
    enabled ? subscribeLocalCalendarDay : noopSubscribe,
    enabled ? localCalendarDate : emptyDate,
  );
}

/** The anchor model's store: the override, else the first model, else the single loaded store. */
function anchorStore(state: TitleBlockState): IfcDataStore | null {
  const anchored = state.anchorModelIdOverride ? state.models.get(state.anchorModelIdOverride)?.ifcDataStore : undefined;
  if (anchored) return anchored;
  for (const model of state.models.values()) if (model.ifcDataStore) return model.ifcDataStore;
  return state.ifcDataStore;
}

function projectNameOf(store: IfcDataStore | null): string {
  const project = store?.spatialHierarchy?.project;
  return project?.name?.trim() || project?.longName?.trim() || '';
}

/** The name of the storey a plan cut at `position` (percent of the placed bounds) passes through. */
function storeyNameAt(state: TitleBlockState, position: number): string {
  const range = sectionAxisRange(
    placementCoordinateInfo(mergedSectionCoordinateInfo(state.models, state.geometryResult), state.models, state.modelPlacement)?.shiftedBounds ?? null,
    'down',
  );
  if (!range || !Number.isFinite(position)) return '';
  const cut = percentToWorld(position, range);
  // The range above spans the visible models only, so a hidden model's floors cannot name the cut either.
  // With federated models loaded the legacy store is not consulted, hidden or not.
  const visible = new Map([...state.models].filter(([, model]) => model.visible));
  if (state.models.size > 0 && visible.size === 0) return '';
  // `collectStoreys` sorts top-down: the first floor at or below the cut is the storey cut through.
  return collectStoreys(visible, state.ifcDataStore, state.geometryResult, state.modelPlacement)
    .find((storey) => storey.elevation <= cut + 1e-3)?.name.trim() ?? '';
}

/** The drawing's title for the cut on screen: a plan names its storey, anything else is a section. */
export function drawingTitleFor(
  plane: { axis: SectionPlaneAxis; position: number; custom?: unknown },
  state: TitleBlockState = useViewerStore.getState(),
): string {
  if (!isPlanCut(plane)) return 'Section';
  return storeyNameAt(state, plane.position) || 'Floor Plan';
}

/** The values the title block's auto-populated fields take for `plane`. */
export function sheetTitleBlockContext(
  plane: { axis: SectionPlaneAxis; position: number; custom?: unknown },
  state: TitleBlockState = useViewerStore.getState(),
  now: Date = new Date(),
): SheetTitleBlockContext {
  return {
    projectName: projectNameOf(anchorStore(state)),
    date: now.toLocaleDateString(),
    drawingTitle: drawingTitleFor(plane, state),
  };
}

/**
 * The title block a sheet prints: model fields resolved ({@link resolveSheetTitleBlock}), then the Scale
 * field stated at the placed scale (`titleBlockWithEffectiveScale`). The preview, the export and the title
 * block editor all call this. `plane` overrides the cut the drawing on screen was generated at.
 */
export function printedTitleBlock(
  titleBlock: TitleBlockConfig,
  requestedScaleFactor: number,
  effectiveScaleFactor?: number,
  plane: Partial<{ axis: SectionPlaneAxis; position: number; custom?: unknown }> = {},
  state: PrintedTitleBlockState = useViewerStore.getState(),
): TitleBlockConfig {
  const filled = resolveSheetTitleBlock(titleBlock, sheetTitleBlockContext({ ...drawnSectionPlane(state), ...plane }, state));
  return titleBlockWithEffectiveScale(filled, requestedScaleFactor, effectiveScaleFactor);
}

/**
 * The fields `sheet` prints, for the title block editor. `printedTitleBlock`
 * reads the cut on screen, the loaded models, the anchor model and the
 * placement from the store, which a memo keyed on the sheet alone would not
 * see. The hook subscribes to exactly the state it then hands to
 * `printedTitleBlock`, so what it prints cannot depend on a value it did not
 * subscribe to.
 */
export function usePlacedTitleBlockFields(sheet: DrawingSheet | null): TitleBlockField[] {
  const inputs = usePrintedSheetState(sheet !== null);
  return useMemo(() => (sheet ? printedTitleBlock(sheet.titleBlock, sheet.scale.factor, undefined, {}, inputs).fields : []), [sheet, inputs]);
}

/**
 * The store state (and current local calendar date) a printed sheet reads (title block
 * and north arrow), subscribed: a caller that hands it to `printedTitleBlock` and
 * `sheetNorthArrow` re-renders when the anchor model, the models, the cut or the
 * local date change. With `enabled` false (no sheet shown) it subscribes to nothing
 * and returns `undefined`, which the resolvers read as `getState()`, so model streaming
 * and colour edits do not re-render the caller.
 */
export function usePrintedSheetState(enabled = true): PrintedTitleBlockState | undefined {
  const storeState = useViewerStore(useShallow((state: PrintedTitleBlockStoreState) => (enabled ? printedTitleBlockState(state) : undefined)));
  const date = useLocalCalendarDay(enabled);
  return useMemo(() => (storeState ? { ...storeState, date } : undefined), [storeState, date]);
}
