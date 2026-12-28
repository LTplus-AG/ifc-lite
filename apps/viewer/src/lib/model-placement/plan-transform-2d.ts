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

/** Matches `rust/core/src/limits.rs` `coord_is_large`: inside ±1000 m on every axis. */
export function isNearOrigin3D(x: number, y: number, z: number): boolean {
  return Math.abs(x) <= 1000 && Math.abs(y) <= 1000 && Math.abs(z) <= 1000;
}

/** Resolve a room point into STEP/RTC plan coordinates: prefer native unshifted/unaligned/unrotated points when RTC is known (or all XYZ components <= 1000 m), else cancel `originShift`. */
export function roomPointInPlanFrame(
  native: readonly [number, number, number] | undefined,
  displayed: readonly [number, number, number] | undefined,
  originShift: { readonly x: number; readonly y: number; readonly z: number } | undefined,
  rtcX: number,
  rtcY: number,
  knownRtc = true,
): readonly [number, number, number] | undefined {
  if (native && (knownRtc || isNearOrigin3D(native[0], native[1], native[2]))) {
    return [native[0] - rtcX, native[1], native[2] + rtcY];
  }
  if (!displayed) return undefined;
  return originShift && (originShift.x !== 0 || originShift.y !== 0 || originShift.z !== 0)
    ? [displayed[0] + originShift.x, displayed[1] + originShift.y, displayed[2] + originShift.z]
    : displayed;
}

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

export function applyPlanPoint(t: PlanTransform2D, x: number, y: number): [number, number] {
  return [t.m00 * x + t.m01 * y + t.tx, t.m10 * x + t.m11 * y + t.ty];
}

export interface PlanCarrierStep {
  readonly carrierId: number;
  readonly dx: number;
  readonly dy: number;
  readonly worldY: number;
  readonly angle: number;
  readonly pivot: readonly [number, number];
  /** Baseline STEP origin in plan frame (only when in the same frame as `point`). */
  readonly planBase: readonly [number, number] | null;
  /** Live CRDT placement point `[x, y_up, z]` (where `x = planX`, `z = planY`). */
  readonly point?: readonly [number, number, number];
  /** Per-carrier `[carrierId, yaw]` pairs baked when `point` was last replaced by remesh (#14913). */
  readonly pointCarrierYaws?: ReadonlyArray<readonly [number, number]> | null;
  readonly isOwner: boolean;
}

const PLAN_EPS = 1e-12;

function angleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

const CARRIER_YAW_EPS = 1e-4;

function sameCarrierYaws(
  recorded: ReadonlyArray<readonly [number, number]>,
  expected: ReadonlyArray<readonly [number, number]>,
): boolean {
  const rec = new Map<number, number>(), recSeen = new Set<number>();
  for (const [id, yaw] of recorded) {
    if (!Number.isInteger(id) || !Number.isFinite(yaw) || recSeen.has(id)) return false;
    recSeen.add(id);
    if (Math.abs(angleDiff(yaw, 0)) > CARRIER_YAW_EPS) rec.set(id, yaw);
  }
  const exp = new Map<number, number>(), expSeen = new Set<number>();
  for (const [id, yaw] of expected) {
    if (!Number.isInteger(id) || !Number.isFinite(yaw) || expSeen.has(id)) return false;
    expSeen.add(id);
    if (Math.abs(angleDiff(yaw, 0)) > CARRIER_YAW_EPS) exp.set(id, yaw);
  }
  if (rec.size !== exp.size) return false;
  for (const [id, yaw] of exp) {
    const got = rec.get(id);
    if (got === undefined || Math.abs(angleDiff(got, yaw)) > CARRIER_YAW_EPS) return false;
  }
  return true;
}

function remeshedMoveRelativeTo(
  base: readonly [number, number],
  pt: readonly [number, number, number],
  rot: PlanTransform2D,
  dx: number,
  dy: number,
  pointCarrierYaws?: ReadonlyArray<readonly [number, number]> | null,
  expectedCarrierYaws: ReadonlyArray<readonly [number, number]> = [],
): [number, number] | null {
  const [rx, ry] = applyPlanPoint(rot, base[0], base[1]);
  if (pointCarrierYaws !== undefined && pointCarrierYaws !== null) {
    // Remesh provenance records each individual turned ancestor `(carrierId, yaw)` baked into `pt`.
    // Trust `pt` iff every turned ancestor matches (even if net yaw is 0 or `pt` coincides with `base`).
    if (!sameCarrierYaws(pointCarrierYaws, expectedCarrierYaws)) return null;
  } else if (Math.hypot(pt[0] - base[0], pt[2] - base[1]) <= 1e-4 && Math.hypot(rx - base[0], ry - base[1]) > 1e-3) {
    // Legacy/unmarked rooms without remesh provenance: untouched baseline point means no remesh after the ancestor turned.
    return null;
  }
  return [pt[0] + dx - rx, pt[2] + dy - ry];
}

/** Compose child-to-ancestor carrier rotations and translations, resolving move-before-ancestor-turn via remeshed points. */
export function composeCarrierPlanTransform(
  steps: readonly PlanCarrierStep[],
  ownerFallback?: {
    readonly planBase: readonly [number, number] | null;
    readonly point?: readonly [number, number, number];
    readonly pointCarrierYaws?: ReadonlyArray<readonly [number, number]> | null;
    readonly dx: number;
    readonly dy: number;
  },
): PlanTransform2D | null {
  if (steps.length === 0) return null;
  let transform = IDENTITY_PLAN;
  const rotations: Array<PlanTransform2D | null> = new Array(steps.length).fill(null);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (Math.abs(step.angle) > PLAN_EPS) {
      const rot = rotationTransform2D(step.pivot[0], step.pivot[1], step.angle);
      rotations[i] = rot;
      transform = composePlanTransform2D(rot, transform);
    }
  }
  let ancRot = IDENTITY_PLAN;
  let ancTurned = false;
  const ancYaws: Array<[number, number]> = [];
  let moveX = 0, moveY = 0, moveWorldY = 0;
  let rawAncX = 0, rawAncY = 0;
  let unresolvedMovedAncestor = false;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!;
    moveWorldY += step.worldY;
    const hasMove = Math.abs(step.dx) > PLAN_EPS || Math.abs(step.dy) > PLAN_EPS;
    const hasProvenance = step.pointCarrierYaws !== undefined && step.pointCarrierYaws !== null;
    if (hasMove || (hasProvenance && step.planBase && step.point)) {
      let effX = step.dx, effY = step.dy;
      if (ancTurned || hasProvenance) {
        // `runMirrorEntityGeometry` strips `ownMove + sum(ancestorMoves)` from `point` (#15394),
        // so `point + ownDelta + rawAnc` recovers the exact post-remesh world position even when
        // raw deltas or ancestor turns return to 0 after a non-commuting edit sequence.
        const rel = step.planBase && step.point
          ? remeshedMoveRelativeTo(step.planBase, step.point, ancRot, step.dx + rawAncX, step.dy + rawAncY, step.pointCarrierYaws, ancYaws)
          : null;
        if (rel) { effX = rel[0] - moveX; effY = rel[1] - moveY; }
        else if (hasMove && ancTurned && !step.isOwner) unresolvedMovedAncestor = true;
      }
      moveX += effX;
      moveY += effY;
      rawAncX += step.dx;
      rawAncY += step.dy;
    }
    const rot = rotations[i];
    if (rot) {
      ancRot = composePlanTransform2D(ancRot, rot);
      ancTurned = true;
      if (!step.isOwner) ancYaws.push([step.carrierId, step.angle]);
    }
  }
  const ownerHandled = Boolean(steps[0]?.isOwner && steps[0].pointCarrierYaws !== undefined && steps[0].pointCarrierYaws !== null);
  const useOwnerFallback = unresolvedMovedAncestor
    || (!ownerHandled && ownerFallback?.pointCarrierYaws !== undefined && ownerFallback.pointCarrierYaws !== null);
  if (useOwnerFallback && ownerFallback?.planBase && ownerFallback.point) {
    const rel = remeshedMoveRelativeTo(
      ownerFallback.planBase, ownerFallback.point, transform, rawAncX, rawAncY, ownerFallback.pointCarrierYaws, ancYaws,
    );
    if (rel) { moveX = rel[0]; moveY = rel[1]; }
  }
  transform = { ...transform, tx: transform.tx + moveX, ty: transform.ty + moveY, worldY: transform.worldY + moveWorldY };
  return isFinitePlan(transform) && !isIdentityPlan(transform) ? transform : null;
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
