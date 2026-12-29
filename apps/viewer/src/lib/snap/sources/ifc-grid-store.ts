/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Store glue for the design-grid source: the axes of the IfcGrids that apply
 * to one storey, in storey-local metres (the storey workplane's local frame).
 * `extractGridAxesForStorey` is the canonical overlay-aware reader, so grids
 * from the file and grids authored this session both count. It reads straight
 * axes only: `skippedAxes` counts the curved and unreadable ones, which nothing
 * snaps to, for the command bar to say so (#14579).
 */

import { derivedState } from '@/lib/derived-state';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractGridAxesForStorey, type GridAxisSegment, type StoreyGridAxes } from '@ifc-lite/create';

const coldStoreyGrids = new WeakMap<IfcDataStore, Map<number, StoreyGridAxes>>();

export function storeyGrids(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  storeyId: number,
): StoreyGridAxes {
  if (!view) {
    let byStorey = coldStoreyGrids.get(store);
    if (!byStorey) coldStoreyGrids.set(store, byStorey = new Map());
    let grids = byStorey.get(storeyId);
    if (!grids) {
      grids = extractGridAxesForStorey(store, storeyId);
      byStorey.set(storeyId, grids);
    }
    return grids;
  }
  return derivedState(store, view, `grids:${storeyId}`,
    tracked => extractGridAxesForStorey(store, storeyId, tracked));
}

export function storeyGridAxes(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  storeyId: number,
): GridAxisSegment[] {
  return storeyGrids(store, view, storeyId).axes;
}
