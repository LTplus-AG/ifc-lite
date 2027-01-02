/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CollabSession } from '@ifc-lite/collab';
import type { FilePlacement } from './session-attempt';
import type { Vec3 } from './placement-point';

// The displayed target array is replaced on each translation and dropped on
// rehydration. Keep the last accepted carry with that exact displayed revision:
// a refused move and its reversal must never shift a child's rotation pivot.
interface GuestCarry {
  // A yaw-only write remembers the requested target even if its displacement
  // was below the writer threshold. Only actual translations affect pivots.
  target: Vec3;
  yaw: number;
  translated: Vec3;
  children: ReadonlySet<number>;
}
export const guestCarries = new WeakMap<Vec3, GuestCarry>();

type Doc = CollabSession['doc'];
interface Metadata {
  get(key: string): unknown;
  set(key: string, value: number[]): void;
  delete(key: string): void;
}

// Like placementPoint, this is room-only information. An incoming guest has
// the final transform but cannot reconstruct the last accepted one from it.
export const CARRY_KEY = 'acceptedPlacementCarry';
function metadata(doc: Doc, path: string): Metadata | undefined {
  const entity = doc.getMap?.('entities')?.get(path) as Pick<Metadata, 'get'> | undefined;
  const meta = entity?.get?.('meta') as Metadata | undefined;
  return typeof meta?.get === 'function' && typeof meta.set === 'function' && typeof meta.delete === 'function'
    ? meta : undefined;
}

export function rememberCarry(
  doc: Doc, path: string, target: Vec3, yaw: number, accepted?: FilePlacement,
): void {
  const meta = metadata(doc, path);
  if (!meta) return;
  const current = meta.get(CARRY_KEY);
  // Even a return to identity can combine several accepted small turns.
  // A guest receiving only the final update may reject their combined yaw.
  if (!accepted) {
    if (current !== undefined) meta.delete(CARRY_KEY);
    return;
  }
  const values = [...target, yaw, ...accepted.move, accepted.yaw, ...(accepted.reference ?? accepted.move)];
  if (Array.isArray(current) && current.length === values.length && values.every((v, i) => v === current[i])) return;
  meta.set(CARRY_KEY, values);
}

/** Never reuse a carry for a different room transform. The caller also
 * checks that the accepted translation is writable in the guest's graph. */
export function savedCarry(doc: Doc, path: string, target: Vec3, yaw: number): FilePlacement | null {
  const v = metadata(doc, path)?.get(CARRY_KEY);
  if (!Array.isArray(v) || v.length !== 11 || !v.every(Number.isFinite)) return null;
  if (target.some((value, i) => value !== v[i]) || Math.abs(v[3] - yaw) > 1e-12) return null;
  return { move: [v[4], v[5], v[6]], yaw: v[7], reference: [v[8], v[9], v[10]] };
}

/** A root may already be drawn at its target (including identity) while the
 * accepted offset on its descendants has yet to be restored. */
export function carryDrift(doc: Doc, path: string, target: Vec3, yaw: number, displayed?: Vec3): boolean {
  const saved = savedCarry(doc, path, target, yaw);
  if (!saved) return false;
  const last = displayed && guestCarries.get(displayed);
  return !last || saved.yaw !== last.yaw || saved.move.some((v, i) => v !== last.translated[i])
    || (saved.reference ?? saved.move).some((v, i) => v !== last.target[i]);
}

/** Room-only remesh provenance: per-carrier `[expressId, yaw]` pairs baked when `meta.placementPoint` was last replaced (#14913). */
export const POINT_CARRIER_YAWS_KEY = 'placementPointCarrierYaws';
const CARRIER_YAW_EPS = 1e-4;

export function rememberPlacementPointCarrierYaws(
  doc: Doc, path: string, carrierYaws: readonly (readonly [number, number])[],
): void {
  const meta = metadata(doc, path);
  if (!meta) return;
  const pairs: Array<[number, number]> = [];
  const seen = new Set<number>();
  for (const [id, yaw] of carrierYaws) {
    if (!Number.isInteger(id) || !Number.isFinite(yaw) || seen.has(id)) continue;
    seen.add(id);
    if (Math.abs(Math.atan2(Math.sin(yaw), Math.cos(yaw))) > CARRIER_YAW_EPS) {
      pairs.push([id, yaw]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const flat: number[] = [];
  for (const [id, yaw] of pairs) flat.push(id, yaw);
  const current = meta.get(POINT_CARRIER_YAWS_KEY);
  if (Array.isArray(current) && current.length === flat.length && flat.every((v, i) => v === current[i])) return;
  meta.set(POINT_CARRIER_YAWS_KEY, flat);
}

export function savedPlacementPointCarrierYaws(doc: Doc, path: string): ReadonlyArray<readonly [number, number]> | null {
  const v = metadata(doc, path)?.get(POINT_CARRIER_YAWS_KEY);
  if (!Array.isArray(v) || v.length % 2 !== 0 || !v.every(Number.isFinite)) return null;
  const out: Array<[number, number]> = [];
  const seen = new Set<number>();
  for (let i = 0; i < v.length; i += 2) {
    const id = v[i]!;
    if (!Number.isInteger(id) || seen.has(id)) return null;
    seen.add(id);
    out.push([id, v[i + 1]!]);
  }
  return out;
}

/** Room-only remesh provenance: native unshifted, unaligned, unrotated model-metre Y-up point stripped of room moves (#14913). */
export const POINT_NATIVE_KEY = 'placementPointNative';

export function rememberPlacementPointNative(doc: Doc, path: string, point: Readonly<Vec3>): void {
  const meta = metadata(doc, path);
  if (!meta || !point.every(Number.isFinite)) return;
  const current = meta.get(POINT_NATIVE_KEY);
  if (Array.isArray(current) && current.length === 3 && point.every((v, i) => v === current[i])) return;
  meta.set(POINT_NATIVE_KEY, [point[0], point[1], point[2]]);
}

export function savedPlacementPointNative(doc: Doc, path: string): Vec3 | null {
  const v = metadata(doc, path)?.get(POINT_NATIVE_KEY);
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [v[0]!, v[1]!, v[2]!] : null;
}

export function savedPlacementPointProvenance(doc: Doc, path: string): {
  carrierYaws: ReadonlyArray<readonly [number, number]> | null;
  nativePoint: Vec3 | null;
} {
  return {
    carrierYaws: savedPlacementPointCarrierYaws(doc, path),
    nativePoint: savedPlacementPointNative(doc, path),
  };
}
