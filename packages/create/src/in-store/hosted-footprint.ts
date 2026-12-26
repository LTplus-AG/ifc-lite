/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { HostBounds } from './anchor.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { localBodyExtent } from './resolve-host.js';
import { applyFrame, axis3d, refId } from './host-geometry-frame.js';
import { across, type WallFrame } from './wall-face-frame.js';

export function frameBounds({ axis: [x, y], centre: [cx, cy], thickness }: WallFrame, width: number, z: number, height: number): HostBounds {
  const dx = (Math.abs(x) * width + Math.abs(y) * thickness) / 2;
  const dy = (Math.abs(y) * width + Math.abs(x) * thickness) / 2;
  return { min: [cx - dx, cy - dy, z], max: [cx + dx, cy + dy, z + height] };
}

/** The axis-aligned boxes of adjacent cuts can overlap on a diagonal wall.
 * Test for separation on the proposed and existing cut axes in plan. */
export function footprintOverlap(store: IfcDataStore, view: MutablePropertyView, id: number, frame: WallFrame, width: number, eps: number): boolean {
  const reader = new AnchorEntityReader(store, view);
  const placement = refId(reader.entity(id)?.attributes[5]);
  const other = placement === null ? null : axis3d(reader, reader.entity(placement)?.attributes[1]);
  const box = localBodyExtent(store, id, view);
  if (!other || !box) return true;
  const { axis: u, centre: c, thickness } = frame, v = across(u);
  const points = [];
  for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) {
    for (const z of [box.min[2], box.max[2]]) points.push(applyFrame(other, [x, y, z]));
  }
  for (const [x, y] of [u, v, other.x, other.y, other.z]) {
    const len = Math.hypot(x, y);
    if (len < 1e-10) continue;
    const half = (width * Math.abs(x * u[0] + y * u[1]) + thickness * Math.abs(x * v[0] + y * v[1])) / 2;
    const distances = points.map(p => x * (p[0] - c[0]) + y * (p[1] - c[1]));
    if (Math.min(...distances) >= half - eps * len || Math.max(...distances) <= -half + eps * len) return false;
  }
  return true;
}
