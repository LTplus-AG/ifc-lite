/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Store glue for the semantic source: the wall axes of one storey, in
 * storey-local metres (the storey workplane's local frame).
 *
 * `extractWallSegmentsForStorey` is the canonical overlay-aware reader (axis
 * representation or rectangle profile, composed into the storey frame and
 * unit-scaled). Source and created walls both include pending edits.
 */

import { derivedState } from '@/lib/derived-state';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractWallSegmentsForStorey } from '@ifc-lite/create';
import type { WallAxis } from './semantic.js';

const coldStoreyAxes = new WeakMap<IfcDataStore, Map<number, WallAxis[]>>();

function extractAxes(store: IfcDataStore, storeyId: number, view?: MutablePropertyView): WallAxis[] {
  const res = extractWallSegmentsForStorey(store, storeyId, view);
  return res.segments.map((seg, i) => ({
    expressId: res.contributingWallIds[i], a: seg.a, b: seg.b,
  }));
}

export function storeyWallAxes(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  storeyId: number,
): WallAxis[] {
  if (!view) {
    let byStorey = coldStoreyAxes.get(store);
    if (!byStorey) coldStoreyAxes.set(store, byStorey = new Map());
    let axes = byStorey.get(storeyId);
    if (!axes) {
      axes = extractAxes(store, storeyId);
      byStorey.set(storeyId, axes);
    }
    return axes;
  }
  return derivedState(store, view, `walls:${storeyId}`, tracked => extractAxes(store, storeyId, tracked));
}
