/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure 2D planar transforms over a flattened symbolic stream (`FlatSymbolic`).
 *
 * Drawing coordinates follow the viewer's plan frame (`x = ifcX`, `y = -ifcY`,
 * `worldY = ifcZ`). A positive IFC CCW yaw `angle` rotates drawing vectors by
 * `(dx * cos + dy * sin, -dx * sin + dy * cos)` and shifts drawing arc angles
 * by `-angle`.
 */

import type { FlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';

/** Planar affine transform in drawing coordinates (`x = ifcX`, `y = -ifcY`, `worldY = ifcZ`). */
export interface PlanTransform2D {
  m00: number; m01: number; tx: number;
  m10: number; m11: number; ty: number;
  worldY: number;
  /** Net IFC CCW yaw change (radians); drawing arc angles shift by `-angle`. */
  angle: number;
}

export const IDENTITY_PLAN: PlanTransform2D = {
  m00: 1, m01: 0, tx: 0,
  m10: 0, m11: 1, ty: 0,
  worldY: 0,
  angle: 0,
};

export function rotationTransform2D(px: number, py: number, angle: number): PlanTransform2D {
  const c = Math.cos(angle), s = Math.sin(angle);
  return {
    m00: c, m01: s, tx: px - px * c - py * s,
    m10: -s, m11: c, ty: py + px * s - py * c,
    worldY: 0,
    angle,
  };
}

/** Compose `outer ∘ inner` (apply `inner` first, then `outer`). */
export function composePlanTransform2D(outer: PlanTransform2D, inner: PlanTransform2D): PlanTransform2D {
  return {
    m00: outer.m00 * inner.m00 + outer.m01 * inner.m10,
    m01: outer.m00 * inner.m01 + outer.m01 * inner.m11,
    tx: outer.m00 * inner.tx + outer.m01 * inner.ty + outer.tx,
    m10: outer.m10 * inner.m00 + outer.m11 * inner.m10,
    m11: outer.m10 * inner.m01 + outer.m11 * inner.m11,
    ty: outer.m10 * inner.tx + outer.m11 * inner.ty + outer.ty,
    worldY: outer.worldY + inner.worldY,
    angle: outer.angle + inner.angle,
  };
}

export function isIdentityPlan(t: PlanTransform2D): boolean {
  return Math.abs(t.m00 - 1) <= 1e-9 && Math.abs(t.m01) <= 1e-9 && Math.abs(t.tx) <= 1e-9
    && Math.abs(t.m10) <= 1e-9 && Math.abs(t.m11 - 1) <= 1e-9 && Math.abs(t.ty) <= 1e-9
    && Math.abs(t.worldY) <= 1e-9 && Math.abs(t.angle) <= 1e-9;
}

export function isFinitePlan(t: PlanTransform2D): boolean {
  return Number.isFinite(t.m00) && Number.isFinite(t.m01) && Number.isFinite(t.tx)
    && Number.isFinite(t.m10) && Number.isFinite(t.m11) && Number.isFinite(t.ty)
    && Number.isFinite(t.worldY) && Number.isFinite(t.angle);
}

/** Collect every non-zero owner in `flat` with its 2D bounding box `[minX, minY, maxX, maxY]`. */
/** Inverse of an orthonormal rigid 4x4 (handles det = ±1, including inverted storeys). */
export function invertRigid4x4(m: readonly number[]): number[] {
  const tx = m[3]!, ty = m[7]!, tz = m[11]!;
  return [
    m[0]!, m[4]!, m[8]!, -(m[0]! * tx + m[4]! * ty + m[8]! * tz),
    m[1]!, m[5]!, m[9]!, -(m[1]! * tx + m[5]! * ty + m[9]! * tz),
    m[2]!, m[6]!, m[10]!, -(m[2]! * tx + m[6]! * ty + m[10]! * tz),
    0, 0, 0, 1,
  ];
}

export function shiftTranslation(m: readonly number[], unitScale: number, rx: number, ry: number, rz: number): number[] {
  const out = m.slice();
  out[3] = m[3]! * unitScale - rx;
  out[7] = m[7]! * unitScale - ry;
  out[11] = m[11]! * unitScale - rz;
  return out;
}

export function planTransformToIfcDelta(t: PlanTransform2D, dx: number, dy: number, scale: number): number[] {
  return [
    t.m00, -t.m01, 0, (t.tx + (t.m00 - 1) * dx - t.m01 * dy) / scale,
    -t.m10, t.m11, 0, (-t.ty - t.m10 * dx + (t.m11 - 1) * dy) / scale,
    0, 0, 1, t.worldY / scale,
    0, 0, 0, 1,
  ];
}

export function mergeBounds(
  map: Map<number, [number, number, number, number]>,
  id: number,
  b: readonly [number, number, number, number],
): void {
  const e = map.get(id);
  if (!e) { map.set(id, [b[0], b[1], b[2], b[3]]); return; }
  if (b[0] < e[0]) e[0] = b[0];
  if (b[1] < e[1]) e[1] = b[1];
  if (b[2] > e[2]) e[2] = b[2];
  if (b[3] > e[3]) e[3] = b[3];
}

export function collectOwnersAndBounds(flat: FlatSymbolic): Map<number, [number, number, number, number]> {
  const bounds = new Map<number, [number, number, number, number]>();
  const include = (owner: number, x: number, y: number) => {
    if (owner === 0) return;
    const b = bounds.get(owner) ?? [x, y, x, y];
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    bounds.set(owner, b);
  };
  // Polyline starts count points (×2 floats). Fill starts count individual floats.
  for (let i = 0; i < flat.polyOwner.length; i++) {
    for (let p = flat.polyStart[i]! * 2; p < flat.polyStart[i + 1]! * 2; p += 2) {
      include(flat.polyOwner[i]!, flat.polyPoints[p]!, flat.polyPoints[p + 1]!);
    }
  }
  for (let i = 0; i < flat.fillOwner.length; i++) {
    for (let p = flat.fillPointStart[i]!; p < flat.fillPointStart[i + 1]!; p += 2) {
      include(flat.fillOwner[i]!, flat.fillPoints[p]!, flat.fillPoints[p + 1]!);
    }
  }
  for (let i = 0; i < flat.circleOwner.length; i++) {
    const r = flat.circleRadius[i]!;
    include(flat.circleOwner[i]!, flat.circleCenterX[i]! - r, flat.circleCenterY[i]! - r);
    include(flat.circleOwner[i]!, flat.circleCenterX[i]! + r, flat.circleCenterY[i]! + r);
  }
  for (let i = 0; i < flat.textOwner.length; i++) {
    include(flat.textOwner[i]!, flat.textX[i]!, flat.textY[i]!);
  }
  return bounds;
}

/** Apply one composed planar transform per owner to every primitive in `flat`. */
export function applyPlanTransforms(
  flat: FlatSymbolic,
  transforms: ReadonlyMap<number, PlanTransform2D>,
): FlatSymbolic {
  if (transforms.size === 0) return flat;
  const mapPoint = (owner: number, x: number, y: number): [number, number] => {
    const t = transforms.get(owner);
    if (!t) return [x, y];
    return [t.m00 * x + t.m01 * y + t.tx, t.m10 * x + t.m11 * y + t.ty];
  };
  const mapArray = (input: Float32Array, starts: Uint32Array, owners: Uint32Array, stride: 1 | 2) => {
    const out = input.slice();
    for (let i = 0; i < owners.length; i++) {
      const t = transforms.get(owners[i]!);
      if (!t) continue;
      for (let p = starts[i]! * stride; p < starts[i + 1]! * stride; p += 2) {
        const x = out[p]!, y = out[p + 1]!;
        out[p] = t.m00 * x + t.m01 * y + t.tx;
        out[p + 1] = t.m10 * x + t.m11 * y + t.ty;
      }
    }
    return out;
  };
  const mapWorld = (input: Float32Array, owners: Uint32Array) => {
    const out = input.slice();
    for (let i = 0; i < out.length; i++) {
      const t = transforms.get(owners[i]!);
      if (t && Number.isFinite(out[i])) out[i]! += t.worldY;
    }
    return out;
  };
  const fillHatch = flat.fillHatch.slice();
  for (let i = 0; i < flat.fillOwner.length; i++) {
    const t = transforms.get(flat.fillOwner[i]!);
    if (!t || Math.abs(t.angle) <= 1e-12) continue;
    const base = i * 4;
    if (base + 2 < fillHatch.length) {
      if (Number.isFinite(fillHatch[base + 1])) fillHatch[base + 1]! -= t.angle;
      if (Number.isFinite(fillHatch[base + 2])) fillHatch[base + 2]! -= t.angle;
    }
  }
  const circleX = flat.circleCenterX.slice(), circleY = flat.circleCenterY.slice();
  const circleStart = flat.circleStartAngle.slice(), circleEnd = flat.circleEndAngle.slice();
  for (let i = 0; i < flat.circleOwner.length; i++) {
    const owner = flat.circleOwner[i]!;
    const t = transforms.get(owner);
    if (!t) continue;
    [circleX[i], circleY[i]] = mapPoint(owner, circleX[i]!, circleY[i]!);
    circleStart[i]! -= t.angle;
    circleEnd[i]! -= t.angle;
  }
  const textX = flat.textX.slice(), textY = flat.textY.slice();
  const textDirX = flat.textDirX.slice(), textDirY = flat.textDirY.slice();
  for (let i = 0; i < flat.textOwner.length; i++) {
    const owner = flat.textOwner[i]!;
    const t = transforms.get(owner);
    if (!t) continue;
    [textX[i], textY[i]] = mapPoint(owner, textX[i]!, textY[i]!);
    const dx = textDirX[i]!, dy = textDirY[i]!;
    textDirX[i] = t.m00 * dx + t.m01 * dy;
    textDirY[i] = t.m10 * dx + t.m11 * dy;
  }
  return {
    ...flat,
    polyPoints: mapArray(flat.polyPoints, flat.polyStart, flat.polyOwner, 2),
    polyWorldY: mapWorld(flat.polyWorldY, flat.polyOwner),
    fillPoints: mapArray(flat.fillPoints, flat.fillPointStart, flat.fillOwner, 1),
    fillHatch,
    fillWorldY: mapWorld(flat.fillWorldY, flat.fillOwner),
    circleCenterX: circleX,
    circleCenterY: circleY,
    circleStartAngle: circleStart,
    circleEndAngle: circleEnd,
    circleWorldY: mapWorld(flat.circleWorldY, flat.circleOwner),
    textX,
    textY,
    textDirX,
    textDirY,
    textWorldY: mapWorld(flat.textWorldY, flat.textOwner),
  };
}
