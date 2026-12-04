/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The north arrow a drawing sheet prints (#12571), for the on-screen preview
 * (`Drawing2DCanvas.tsx`) and the exported SVG (`useDrawingExport.ts`) alike:
 * both call {@link sheetNorthArrow}, so they cannot disagree.
 *
 * A plan follows the anchor model's IfcGeometricRepresentationContext
 * TrueNorth (read by `@ifc-lite/georef-check`); sections and elevations keep
 * the stored arrow; a rotation the user set wins (`resolveNorthArrow`).
 */

import { resolveNorthArrow, type NorthArrowConfig } from '@ifc-lite/drawing-2d';
import { readModelTrueNorth } from '@ifc-lite/georef-check';
import type { IfcDataStore } from '@ifc-lite/parser';
import { drawnSectionPlane, isPlanCut } from '@/lib/drawing/drawn-section-plane';
import { useViewerStore } from '@/store';
import type { SectionPlaneAxis } from '@/store/types';

interface Vec2 { x: number; y: number }

/** The context is re-read only when the store object changes, not on every canvas draw. */
const trueNorthByStore = new WeakMap<IfcDataStore, Vec2 | null>();

function trueNorthOf(store: IfcDataStore | null | undefined): Vec2 | null {
  if (!store) return null;
  let north = trueNorthByStore.get(store);
  if (north === undefined) {
    north = readModelTrueNorth(store) ?? null;
    trueNorthByStore.set(store, north);
  }
  return north;
}

export interface SheetNorthState {
  models: ReadonlyMap<string, { ifcDataStore: IfcDataStore | null }>;
  anchorModelIdOverride: string | null;
  ifcDataStore: IfcDataStore | null;
  /** The cut the drawing on screen was generated at, and the live one (see `drawnSectionPlane`). */
  drawing2DPlane: ReturnType<typeof useViewerStore.getState>['drawing2DPlane'];
  sectionPlane: ReturnType<typeof useViewerStore.getState>['sectionPlane'];
}

/** The federation's anchor model (the override, else the first model), else the single loaded store. */
function anchorStore(state: SheetNorthState): IfcDataStore | null {
  const anchored = state.anchorModelIdOverride ? state.models.get(state.anchorModelIdOverride)?.ifcDataStore : undefined;
  if (anchored) return anchored;
  for (const model of state.models.values()) if (model.ifcDataStore) return model.ifcDataStore;
  return state.ifcDataStore;
}

/**
 * The north arrow to print for the cut. `plane` overrides fields of the cut on screen, as in
 * `printedTitleBlock`; a plan is `isPlanCut`, so a custom plane that carries axis `down` is a section.
 */
export function sheetNorthArrow(
  arrow: NorthArrowConfig,
  plane: Partial<{ axis: SectionPlaneAxis; custom?: unknown }> = {},
  state: SheetNorthState = useViewerStore.getState(),
): NorthArrowConfig {
  const isPlan = isPlanCut({ ...drawnSectionPlane(state), ...plane });
  return resolveNorthArrow(arrow, { isPlan, trueNorth: isPlan ? trueNorthOf(anchorStore(state)) : null });
}
