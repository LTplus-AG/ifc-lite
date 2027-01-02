/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Display-frame projection for parts whose copy-on-write split hung a new
 * `IfcLocalPlacement` below their original shared placement (#15403).
 *
 * Keeps `readEntityPosition`, `setEntityPosition`, `translateEntity`,
 * `readEntityRotation`, `rotateEntity`, and `GeometryEditCard` in the entity's
 * pre-split parent axes and origin for the entire session — derived purely from
 * the original `dataStore` (or creation body for session-created products) and
 * current `view` with zero hidden history. Supports both 3D and 2D placements.
 */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { firstProjAxis } from '@ifc-lite/data';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { refusal, type Refusal } from '@/lib/refusal';
// Keep imports narrow so parent-axes stays off the heavy placement-edit bundle.
import { readPlacementAttributes } from '../../../../../packages/create/src/in-store/edit/placement-read.js';
import { asExpressIdRef } from '../../../../../packages/create/src/in-store/edit/placement-reference.js';
import {
  directionInLocalFrame,
  extractLocalFrame,
  pointInLocalFrame,
  type LocalFrame3,
  type Vec3,
} from '../../../../../packages/create/src/in-store/edit/placement-ownership-frame.js';

export { directionInLocalFrame, pointInLocalFrame };

export interface HungDisplayFrame {
  readonly curLp: number;
  readonly curParent: number;
  readonly origParentLp: number | null;
  /** Frame of `curParent` expressed in `origParentLp`'s native coordinates. */
  readonly parentFrame: LocalFrame3;
  /** Frame of `curLp` expressed in `origParentLp`'s native coordinates. */
  readonly curFrame: LocalFrame3;
}

const IDENTITY_LOCAL_FRAME: LocalFrame3 = {
  o: [0, 0, 0],
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
  isIdentityAxes: true,
};

function realNumber(value: unknown): number {
  return Number(typeof value === 'object' && value !== null && 'real' in value && !('typed' in value) && !('literal' in value)
    ? (value as { real: unknown }).real
    : value);
}

function asRatios(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const nums = value.map(realNumber);
  return nums.every(Number.isFinite) ? nums : null;
}

function asOrigin(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const x = realNumber(value[0]);
  const y = realNumber(value[1]);
  const z = value.length >= 3 ? realNumber(value[2]) : 0;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
}

function isUnitAxis(v: Vec3, ax: number, ay: number, az: number): boolean {
  return Math.abs(v[0] - ax) <= 1e-12 && Math.abs(v[1] - ay) <= 1e-12 && Math.abs(v[2] - az) <= 1e-12;
}

/** Transform a direction vector from `frame`'s local basis into `frame`'s parent basis. */
export function applyFrameDirection(frame: LocalFrame3, v: Vec3): [number, number, number] {
  if (frame.isIdentityAxes) return [v[0], v[1], v[2]];
  return [
    frame.x[0] * v[0] + frame.y[0] * v[1] + frame.z[0] * v[2],
    frame.x[1] * v[0] + frame.y[1] * v[1] + frame.z[1] * v[2],
    frame.x[2] * v[0] + frame.y[2] * v[1] + frame.z[2] * v[2],
  ];
}

/** Compute `frame`'s origin plus `localNative` transformed into `frame`'s parent basis, or `null` on overflow. */
export function composedDisplayOrigin(frame: LocalFrame3, localNative: Vec3): [number, number, number] | null {
  const dO = applyFrameDirection(frame, localNative);
  const o: [number, number, number] = [frame.o[0] + dO[0], frame.o[1] + dO[1], frame.o[2] + dO[2]];
  return o.every(Number.isFinite) ? o : null;
}

function composeFrames(parent: LocalFrame3, child: LocalFrame3): LocalFrame3 | null {
  const o = composedDisplayOrigin(parent, child.o);
  const x = applyFrameDirection(parent, child.x);
  const y = applyFrameDirection(parent, child.y);
  const z = applyFrameDirection(parent, child.z);
  if (!o || !x.every(Number.isFinite) || !y.every(Number.isFinite) || !z.every(Number.isFinite)) return null;
  const isIdentityAxes = isUnitAxis(x, 1, 0, 0) && isUnitAxis(y, 0, 1, 0) && isUnitAxis(z, 0, 0, 1);
  return { o, x, y, z, isIdentityAxes };
}

function readSourceAttributes(dataStore: IfcDataStore, expressId: number): unknown[] | null {
  if (!dataStore.source) return null;
  // @raw-entity-enumeration-ok point lookup of entity's original pre-split placement in the immutable source file
  const byId = dataStore.entityIndex?.byId;
  if (!byId) return null;
  const ref = byId.get(expressId) ?? dataStore.deferredEntityIndex?.get(expressId);
  if (!ref) return null;
  return new EntityExtractor(dataStore.source).extractEntity(ref)?.attributes ?? null;
}

function entityTypeOf(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  id: number,
): string {
  return (
    view.getEntityTypeMutation?.(id)?.newType
    ?? view.readNewEntity?.(id)?.type
    ?? view.getNewEntity(id)?.type
    ?? dataStore.getEntity(id)?.type
    ?? dataStore.sharedFile?.records.get(id)?.type
    ?? ''
  ).toUpperCase();
}

/** Extract the orthonormal 3D local frame of an `IfcAxis2Placement3D` or `IfcAxis2Placement2D` (2- or 3-number point). */
export function extractAxisPlacementFrame(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor | MutablePropertyView,
  axisRef: unknown,
): LocalFrame3 | null {
  const axisId = asExpressIdRef(axisRef);
  if (axisId === null) return null;
  const axisType = entityTypeOf(dataStore, view, axisId);
  const is2D = axisType === 'IFCAXIS2PLACEMENT2D';
  if (!is2D && axisType !== 'IFCAXIS2PLACEMENT3D') return null;
  const axisAttrs = readPlacementAttributes(dataStore, view, editor, axisId);
  if (!axisAttrs) return null;
  const ptId = asExpressIdRef(axisAttrs[0]);
  if (ptId === null) return null;
  const origin = asOrigin(readPlacementAttributes(dataStore, view, editor, ptId)?.[0]);
  if (!origin) return null;
  const axisDirId = is2D ? null : asExpressIdRef(axisAttrs[1]);
  const refDirId = is2D ? asExpressIdRef(axisAttrs[1]) : asExpressIdRef(axisAttrs[2]);
  const axisRatios = axisDirId !== null ? asRatios(readPlacementAttributes(dataStore, view, editor, axisDirId)?.[0]) : null;
  if (axisDirId !== null && !axisRatios) return null;
  const refRatios = refDirId !== null ? asRatios(readPlacementAttributes(dataStore, view, editor, refDirId)?.[0]) : null;
  if (refDirId !== null && !refRatios) return null;
  return extractLocalFrame(is2D, origin, axisRatios, refRatios);
}

/** Compose local frames (3D or 2D) along `PlacementRelTo` from `lpId` up to `ancestorLpId`. */
function composePlacementInAncestor(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor | MutablePropertyView,
  lpId: number,
  ancestorLpId: number | null,
): LocalFrame3 | null {
  const chain: number[] = [];
  const seen = new Set<number>();
  let cur: number | null = lpId;
  while (cur !== ancestorLpId) {
    if (cur === null || seen.has(cur)) return null;
    seen.add(cur);
    chain.push(cur);
    const lpAttrs = readPlacementAttributes(dataStore, view, editor, cur);
    if (!lpAttrs) return null;
    cur = asExpressIdRef(lpAttrs[0]);
  }
  let acc = IDENTITY_LOCAL_FRAME;
  for (let i = chain.length - 1; i >= 0; i--) {
    const lpAttrs = readPlacementAttributes(dataStore, view, editor, chain[i]!);
    if (!lpAttrs) return null;
    const local = extractAxisPlacementFrame(dataStore, view, editor, lpAttrs[1]);
    if (!local) return null;
    const next = composeFrames(acc, local);
    if (!next) return null;
    acc = next;
  }
  return acc;
}

/**
 * When a session split hung `expressId`'s new placement below its original
 * shared placement (directly or via later owner splits), return the frames
 * mapping between `curParent` and `origParentLp` (all in native file units).
 * Works for both source-file and session-created products, and for both 3D
 * and 2D placements.
 */
export function resolveHungDisplayFrame(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor | MutablePropertyView,
  expressId: number,
  curLpOverride?: number,
): HungDisplayFrame | null {
  const curLp = curLpOverride ?? asExpressIdRef(readPlacementAttributes(dataStore, view, editor, expressId)?.[5]);
  if (curLp === null || !view.hasNewEntity(curLp)) return null;
  const creationAttrs = view.readNewEntity?.(expressId)?.attributes ?? view.getNewEntity(expressId)?.attributes;
  const origLp = asExpressIdRef((creationAttrs ?? readSourceAttributes(dataStore, expressId))?.[5]);
  if (origLp === null || origLp === curLp) return null;
  const origLpAttrs = readPlacementAttributes(dataStore, view, editor, origLp) ?? readSourceAttributes(dataStore, origLp);
  const origParentLp = asExpressIdRef(origLpAttrs?.[0]);
  const curParent = asExpressIdRef(readPlacementAttributes(dataStore, view, editor, curLp)?.[0]);
  if (curParent === null || curParent === origParentLp) return null;

  // Verify `curParent` sits inside a session split-hang chain terminating at `origParentLp`:
  // every intermediate LP before `origParentLp` must be `origLp` or a session-created LP.
  let p: number | null = curParent;
  const seen = new Set<number>([curLp]);
  while (p !== origParentLp) {
    if (p === null || seen.has(p)) return null;
    if (p !== origLp && !view.hasNewEntity(p)) return null;
    seen.add(p);
    p = asExpressIdRef(readPlacementAttributes(dataStore, view, editor, p)?.[0]);
  }

  const parentFrame = composePlacementInAncestor(dataStore, view, editor, curParent, origParentLp);
  const curFrame = composePlacementInAncestor(dataStore, view, editor, curLp, origParentLp);
  if (!parentFrame || !curFrame) return null;
  return { curLp, curParent, origParentLp, parentFrame, curFrame };
}

function isUnturnedHangAxis(
  axisAttrs: readonly unknown[],
  is2D: boolean,
  rawRef: readonly number[],
  readAttrs: (id: number) => readonly unknown[] | null,
): boolean {
  const rx = rawRef[0] ?? 0, ry = rawRef[1] ?? 0, rz = is2D ? 0 : (rawRef[2] ?? 0);
  const refLen = Math.hypot(rx, ry, rz);
  if (!(refLen > 1e-12) || rx <= 0 || Math.hypot(ry, rz) > 1e-12 * refLen) return false;
  if (is2D) return true;
  const axisDirId = asExpressIdRef(axisAttrs[1]);
  if (axisDirId === null) return true;
  const axisRatios = asRatios(readAttrs(axisDirId)?.[0]);
  if (!axisRatios) return false;
  const ax = axisRatios[0] ?? 0, ay = axisRatios[1] ?? 0, az = axisRatios[2] ?? 0;
  const axisLen = Math.hypot(ax, ay, az);
  return axisLen > 1e-12 && az > 0 && Math.hypot(ax, ay) <= 1e-12 * axisLen;
}

/**
 * Recover the entity's effective `RefDirection` in `hung.origParentLp`'s axes.
 *
 * When `curLp` has a non-identity `RefDirection`, transforms it through
 * `hung.parentFrame` so tilted/flipped turns invert cleanly to machine epsilon.
 * When `curLp` is still unturned (`$` or identity `(0,0,1)/(1,0,0)` after a
 * pure move), walks past it up the hung chain to the nearest turned or owner
 * `RefDirection` so a pure move on a tilted owner never shifts the shown angle.
 */
export function resolveHungRotationRef(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor | MutablePropertyView,
  hung: HungDisplayFrame,
): [number, number, number] {
  const readAttrs = (id: number) => readPlacementAttributes(dataStore, view, editor, id);
  let lp: number | null = hung.curLp;
  const seen = new Set<number>();
  while (lp !== null && lp !== hung.origParentLp && !seen.has(lp)) {
    seen.add(lp);
    const lpAttrs = readAttrs(lp);
    const parentLp = asExpressIdRef(lpAttrs?.[0]);
    const axisId = asExpressIdRef(lpAttrs?.[1]);
    const axisType = axisId !== null ? entityTypeOf(dataStore, view, axisId) : '';
    const is2D = axisType === 'IFCAXIS2PLACEMENT2D';
    const axisAttrs = axisId !== null ? readAttrs(axisId) : null;
    const refDirId = axisAttrs ? asExpressIdRef(is2D ? axisAttrs[1] : axisAttrs[2]) : null;
    if (axisAttrs && refDirId !== null) {
      const raw = asRatios(readAttrs(refDirId)?.[0]);
      if (raw) {
        if (parentLp !== hung.origParentLp && isUnturnedHangAxis(axisAttrs, is2D, raw, readAttrs)) {
          lp = parentLp;
          continue;
        }
        const vec: [number, number, number] = [raw[0] ?? 1, raw[1] ?? 0, is2D ? 0 : (raw[2] ?? 0)];
        if (parentLp === hung.origParentLp) return vec;
        const parentFrame = parentLp === hung.curParent
          ? hung.parentFrame
          : (parentLp !== null ? composePlacementInAncestor(dataStore, view, editor, parentLp, hung.origParentLp) : null);
        if (parentFrame) return applyFrameDirection(parentFrame, vec);
      }
    }
    lp = parentLp;
  }
  const fill = firstProjAxis([hung.curFrame.z[0], hung.curFrame.z[1], hung.curFrame.z[2]]);
  return [fill[0], fill[1], fill[2]];
}

export type HungRotationPlan =
  | { readonly ok: true; readonly localRef: [number, number, number]; readonly newDisplayYaw: number }
  | ({ readonly ok: false } & Refusal);

/**
 * Plan a rotation by `deltaYaw` about `hung.origParentLp`'s Z axis and convert
 * the resulting `RefDirection` into `hung.curParent`'s local basis, refusing
 * vertical display directions, non-finite overflow, or directions collinear
 * with a tilted owner's local Z before any write.
 */
export function planHungRotation(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor | MutablePropertyView,
  hung: HungDisplayFrame,
  deltaYaw: number,
): HungRotationPlan {
  const origRef = resolveHungRotationRef(dataStore, view, editor, hung);
  const origInPlane = Math.hypot(origRef[0], origRef[1]);
  const origNorm = Math.hypot(origRef[0], origRef[1], origRef[2]);
  if (origInPlane <= 1e-9 * origNorm) {
    return { ok: false, ...refusal('notices.edit.rotationVertical') };
  }
  const newDisplayYaw = Math.atan2(origRef[1], origRef[0]) + deltaYaw;
  const newOrigRef: [number, number, number] = [
    origInPlane * Math.cos(newDisplayYaw),
    origInPlane * Math.sin(newDisplayYaw),
    origRef[2],
  ];
  if (!Number.isFinite(newDisplayYaw) || !newOrigRef.every(Number.isFinite)) {
    return { ok: false, ...refusal('notices.edit.rotationOverflow') };
  }
  const localRef = directionInLocalFrame(hung.parentFrame, newOrigRef);
  if (!localRef.every(Number.isFinite)) {
    return { ok: false, ...refusal('notices.edit.rotationOverflow') };
  }
  const localNorm = Math.hypot(localRef[0], localRef[1], localRef[2]);
  if (Math.hypot(localRef[0], localRef[1]) <= 1e-9 * localNorm) {
    console.warn(`[placement] Cannot split shared IfcLocalPlacement #${hung.curParent}: rotated direction is parallel to the owner's tilted axis`);
    return { ok: false, ...refusal('notices.edit.sharedPlacementRotate') };
  }
  return { ok: true, localRef, newDisplayYaw };
}
