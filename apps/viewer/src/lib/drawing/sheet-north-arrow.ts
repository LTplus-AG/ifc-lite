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

import { resolveNorthArrow, type Drawing2D, type NorthArrowConfig } from '@ifc-lite/drawing-2d';
import { readModelTrueNorth } from '@ifc-lite/georef-check';
import type { IfcDataStore } from '@ifc-lite/parser';
import { drawnSectionPlane, isPlanCut } from '@/lib/drawing/drawn-section-plane';
import { rotateWorkspacePoint, ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { placementFor } from '@/lib/model-placement/state';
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
  modelPlacement: ReturnType<typeof useViewerStore.getState>['modelPlacement'];
  /** The cut the drawing on screen was generated at, and the live one (see `drawnSectionPlane`). */
  drawing2DPlane: ReturnType<typeof useViewerStore.getState>['drawing2DPlane'];
  sectionPlane: ReturnType<typeof useViewerStore.getState>['sectionPlane'];
}

function placedTrueNorth(state: SheetNorthState, modelId: string, store: IfcDataStore): Vec2 | null {
  const north = trueNorthOf(store);
  if (!north) return null;
  const { angle } = placementFor(state.modelPlacement, modelId).rotation;
  // TrueNorth is a direction in IFC XY. Rotate about zero so the placement
  // pivot and translation cannot affect it.
  const [x, y] = rotateWorkspacePoint([north.x, north.y, 0], { ...ZERO_ROTATION, angle });
  return { x, y };
}

/** Use the TrueNorth and heading of the same model. */
function anchorTrueNorth(state: SheetNorthState): Vec2 | null {
  const override = state.anchorModelIdOverride;
  const anchored = override ? state.models.get(override)?.ifcDataStore : undefined;
  if (override && anchored) return placedTrueNorth(state, override, anchored);
  for (const [modelId, model] of state.models) {
    if (model.ifcDataStore) return placedTrueNorth(state, modelId, model.ifcDataStore);
  }
  return trueNorthOf(state.ifcDataStore);
}

// Keep the placed direction with the source cut, including a known absence of TrueNorth.
const generatedTrueNorth = new WeakMap<Drawing2D, Vec2 | null>();

export function captureDrawingTrueNorth() {
  const north = anchorTrueNorth(useViewerStore.getState());
  return (drawing: Drawing2D): void => { generatedTrueNorth.set(drawing, north); };
}

/**
 * The north arrow to print for the cut. `plane` overrides fields of the cut on screen, as in
 * `printedTitleBlock`; a plan is `isPlanCut`, so a custom plane that carries axis `down` is a section.
 */
export function sheetNorthArrow(
  drawing: Drawing2D,
  arrow: NorthArrowConfig,
  plane: Partial<{ axis: SectionPlaneAxis; custom?: unknown }> = {},
  state: SheetNorthState = useViewerStore.getState(),
): NorthArrowConfig {
  const isPlan = isPlanCut({ ...drawnSectionPlane(state), ...plane });
  const generated = generatedTrueNorth.get(drawing);
  const trueNorth = isPlan && generated === undefined ? anchorTrueNorth(state) : generated;
  return resolveNorthArrow(arrow, { isPlan, trueNorth: trueNorth ?? null });
}
