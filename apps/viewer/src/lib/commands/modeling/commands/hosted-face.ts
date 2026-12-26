/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SnapResult, Vec2 } from '@/lib/snap/types';
import { across, along, wallFaceFrame, type WallFace, type WallFrame } from '../../../../../../../packages/create/src/in-store/wall-face-frame.js';
import { fromHostLocal, toHostLocal, type HostHit } from './hosted-host.js';
import type { OpeningSize } from './hosted-place.js';

/** Resolve in file units, just as the writer does, then convert for the tool. */
export function faceFrame(host: HostHit, face: WallFace | undefined, size: OpeningSize, offset?: number): WallFrame | 'outside' | null {
  if (!host.anchor || !face) return null;
  const frame = wallFaceFrame(host.anchor, { ...size, Offset: offset, WallFace: face });
  if (!frame || frame === 'outside') return frame;
  const k = host.unitScale;
  return { axis: frame.axis, centre: [frame.centre[0] * k, frame.centre[1] * k], offset: frame.offset * k, thickness: frame.thickness * k };
}

export function pickedFace(host: HostHit, snap: SnapResult): WallFace | undefined {
  if (host.hostKind !== 'wall') return undefined;
  const point = toHostLocal(host, snap.cursor ?? snap.local);
  const n = snap.pointed?.expressId === host.expressId && snap.faceNormal;
  if (!n) return { point };
  const [x, y] = host.axisX;
  return { point, normal: [x * n[0] + y * n[1], x * n[1] - y * n[0]] };
}

export function faceOutline(host: HostHit, frame: WallFrame, width: number): Vec2[] {
  const v = across(frame.axis);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) =>
    fromHostLocal(host, along(along(frame.centre, frame.axis, a * width / 2), v, b * (frame.thickness / 2 + .01))));
}
