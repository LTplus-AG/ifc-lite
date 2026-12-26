/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Entity placement on the Y.Doc — the canonical, IFCX-native way to sync
 * a move/rotate edit across a collab room.
 *
 * Placement rides as the standard IFCX `usd::xformop` attribute (a 4×4
 * row-major matrix). Because `snapshotToIfcx` copies every entity attribute
 * straight into the IFCX node, and `parseIfcxViewerModel` already reads
 * `usd::xformop` via its geometry extractor, placement round-trips with **no
 * change to the snapshot writer or the IFCX parser** — it is just another
 * attribute.
 *
 * The viewer's geometry-edit stack speaks a normalized local-placement
 * (`{location, axis, refDirection}`) — exactly an `IfcAxis2Placement3D`
 * (origin + local +Z + local +X). These helpers convert that shape ⇆ the
 * matrix so the legacy STEP edit math and the IFCX wire form stay in sync.
 * All coordinates are IFC storey-local, Z-up (the same frame the STEP
 * placement chain and `getNodeTransform` use — the Z-up→Y-up swap happens
 * later, in the renderer ingest).
 *
 * Matrix convention (must match `@ifc-lite/ifcx` `getNodeTransform` /
 * `applyTransform`): row-major `number[][]`, **row-vector** form `p' = [p 1]·M`,
 * so the basis vectors are the first three ROWS and the translation is ROW 3.
 */

import * as Y from 'yjs';
import { firstProjAxis } from '@ifc-lite/data';
import { ENTITY_KEY, entitiesMap } from './schema.js';

/** IFCX/USD transform attribute key (mirrors `@ifc-lite/ifcx` `ATTR.TRANSFORM`). */
export const USD_XFORMOP = 'usd::xformop';

/** 4×4 row-major matrix, row-vector convention. */
export type Mat4 = [
  [number, number, number, number],
  [number, number, number, number],
  [number, number, number, number],
  [number, number, number, number],
];

/** The IFCX `usd::xformop` attribute value shape. */
export interface UsdXformOp {
  transform: number[][];
}

/**
 * Normalized local placement — an `IfcAxis2Placement3D`:
 *   - `location`     storey-local origin (IFC Z-up)
 *   - `axis`         local +Z direction (defaults to world +Z)
 *   - `refDirection` local +X direction (defaults to `firstProjAxis(axis)`,
 *                    world +X for the default axis)
 */
export interface LocalPlacement {
  location: [number, number, number];
  axis?: [number, number, number];
  refDirection?: [number, number, number];
}

type Vec3 = [number, number, number];

const EPS = 1e-9;

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < EPS) return [0, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * Build a 4×4 (row-vector) matrix from a normalized local placement.
 * Rows 0/1/2 carry the orthonormal local X/Y/Z basis; row 3 the origin.
 */
export function placementToMatrix(p: LocalPlacement): Mat4 {
  const z = normalize((p.axis ?? [0, 0, 1]) as Vec3);
  const zAxis: Vec3 = z[0] === 0 && z[1] === 0 && z[2] === 0 ? [0, 0, 1] : z;
  // An absent refDirection takes the renderer's fill for a `$` (#5922).
  const refRaw = (p.refDirection ?? firstProjAxis(zAxis)) as Vec3;
  // Gram–Schmidt: project refDirection off the Z axis so X ⟂ Z.
  const d = dot(refRaw, zAxis);
  let x = normalize([refRaw[0] - d * zAxis[0], refRaw[1] - d * zAxis[1], refRaw[2] - d * zAxis[2]]);
  if (x[0] === 0 && x[1] === 0 && x[2] === 0) {
    // refDirection was parallel to Z — fall back to a stable perpendicular.
    x = Math.abs(zAxis[0]) < 0.9 ? normalize(cross([1, 0, 0], zAxis)) : normalize(cross([0, 1, 0], zAxis));
  }
  const y = cross(zAxis, x);
  const [lx, ly, lz] = p.location;
  return [
    [x[0], x[1], x[2], 0],
    [y[0], y[1], y[2], 0],
    [zAxis[0], zAxis[1], zAxis[2], 0],
    [lx, ly, lz, 1],
  ];
}

/** Decompose a (row-vector) matrix back to a normalized local placement. */
export function matrixToPlacement(m: number[][]): LocalPlacement {
  return {
    location: [m[3]?.[0] ?? 0, m[3]?.[1] ?? 0, m[3]?.[2] ?? 0],
    axis: [m[2]?.[0] ?? 0, m[2]?.[1] ?? 0, m[2]?.[2] ?? 1],
    refDirection: [m[0]?.[0] ?? 1, m[0]?.[1] ?? 0, m[0]?.[2] ?? 0],
  };
}

/* ------------------------------------------------------------------ */
/* Y.Doc accessors                                                     */
/* ------------------------------------------------------------------ */

function getEntity(doc: Y.Doc, path: string): Y.Map<unknown> | undefined {
  return entitiesMap(doc).get(path) as Y.Map<unknown> | undefined;
}

/**
 * Write an entity's local placement as the `usd::xformop` attribute. Stored as
 * a plain JSON matrix (replaced atomically — a placement has no meaningful
 * partial update at the IFC level). No-op if the entity is missing.
 */
export function setEntityPlacement(doc: Y.Doc, path: string, placement: LocalPlacement): void {
  const entity = getEntity(doc, path);
  if (!entity) return;
  const attrs = entity.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  if (!attrs) return;
  const matrix = placementToMatrix(placement);
  attrs.set(USD_XFORMOP, { transform: matrix.map((row) => [...row]) } satisfies UsdXformOp);
}

/** Read an entity's local placement from `usd::xformop`, or null if absent. */
export function getEntityPlacement(doc: Y.Doc, path: string): LocalPlacement | null {
  const attrs = getEntity(doc, path)?.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  const xform = attrs?.get(USD_XFORMOP) as UsdXformOp | undefined;
  if (!xform || !Array.isArray(xform.transform)) return null;
  return matrixToPlacement(xform.transform);
}

/**
 * `meta.placementBaseline` key — the `usd::xformop` value an entity's geometry
 * blob was baked at. Lives in the entity's `meta` map, which is **room-only**:
 * `snapshotToIfcx` emits attributes/children/inherits but not `meta`, so this
 * never pollutes the IFCX wire. Every client renders `blob + (current xformop
 * relative to this baseline)`, so a late joiner that hydrates a blob baked at
 * M₀ while `usd::xformop` already reads M₁ still places it correctly.
 */
export const PLACEMENT_BASELINE_META = 'placementBaseline';

/**
 * Record the placement an entity's geometry blob was baked at (the value of
 * `usd::xformop` when the blob was seeded — identity for legacy STEP models
 * whose geometry is baked world-absolute). Idempotent: only the first write
 * sticks, so re-seeding never moves the baseline out from under live edits.
 */
export function setPlacementBaseline(doc: Y.Doc, path: string, placement: LocalPlacement): void {
  const entity = getEntity(doc, path);
  if (!entity) return;
  const meta = entity.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  if (!meta || meta.has(PLACEMENT_BASELINE_META)) return;
  const matrix = placementToMatrix(placement);
  meta.set(PLACEMENT_BASELINE_META, { transform: matrix.map((row) => [...row]) } satisfies UsdXformOp);
}

/** Read the baked-baseline placement, or null if none was recorded. */
export function getPlacementBaseline(doc: Y.Doc, path: string): LocalPlacement | null {
  const meta = getEntity(doc, path)?.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  const xform = meta?.get(PLACEMENT_BASELINE_META) as UsdXformOp | undefined;
  if (!xform || !Array.isArray(xform.transform)) return null;
  return matrixToPlacement(xform.transform);
}

/** `meta.placementPoint` key. Room-only, as the baseline above. */
const PLACEMENT_POINT_META = 'placementPoint';

/**
 * Record the point that turns of this entity go about: where its own placement
 * stands before any move, in the coordinates of its geometry blobs. An IFC file
 * turns an element about that point, and a client without the file cannot know
 * it. Unlike the baseline it can change, with new geometry made after an edit.
 */
export function setPlacementPoint(doc: Y.Doc, path: string, point: readonly [number, number, number]): void {
  const meta = getEntity(doc, path)?.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  if (!meta || !point.every(Number.isFinite)) return;
  const before = getPlacementPoint(doc, path);
  if (!before?.every((value, i) => value === point[i])) meta.set(PLACEMENT_POINT_META, [...point]);
}

/** Read the point turns go about, or null if none was recorded. */
export function getPlacementPoint(doc: Y.Doc, path: string): [number, number, number] | null {
  const meta = getEntity(doc, path)?.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  const point = meta?.get(PLACEMENT_POINT_META);
  return Array.isArray(point) && point.length === 3 && point.every((value) => Number.isFinite(value)) ? point as [number, number, number] : null;
}

/**
 * `meta.placementMoveFrame` key — records the framed net move (`framedMove`,
 * relative to baseline in IFC metres, or `null` when an earlier foreign edit
 * under a turned carrier made the frame permanently unknown) alongside the
 * total ancestor `carrierYaw` (radians, model `+Z` CCW) in effect when that
 * move was written. Bound to `usd::xformop` (which always holds the plain sum
 * for 3D, old viewers, and typed positions) by exact `location` and the Yjs
 * write clock (`[client, clock]`). Room-only (`meta` is never emitted by
 * `snapshotToIfcx`), so it never appears on the IFCX wire (#14913).
 */
export const PLACEMENT_MOVE_FRAME_META = 'placementMoveFrame';

/** Carrier frame bound to one `usd::xformop` translation write. */
export interface PlacementMoveFrame {
  readonly location: readonly [number, number, number];
  /** Framed net move in `carrierYaw` frame (IFC metres), or `null` when unknown must stay unknown. */
  readonly framedMove: readonly [number, number, number] | null;
  readonly carrierYaw: number;
  readonly xformClock: readonly [number, number];
}

function xformClockOf(attrs: Y.Map<unknown>): [number, number] | null {
  const item = attrs._map.get(USD_XFORMOP);
  if (!item || item.deleted) return null;
  return [item.id.client, item.id.clock];
}

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/**
 * Record the ancestor `carrierYaw` and `framedMove` (or `null` for the sticky
 * unknown sentinel) for the entity's current `usd::xformop` write. When
 * `framedMove` is omitted, defaults to the plain net move relative to
 * `placementBaseline`. Must be called in the same `Y.Doc` transaction after
 * `setEntityPlacement`.
 */
export function setPlacementMoveFrame(
  doc: Y.Doc,
  path: string,
  carrierYaw: number,
  framedMove?: readonly [number, number, number] | null,
): boolean {
  if (!Number.isFinite(carrierYaw)) return false;
  const entity = getEntity(doc, path);
  if (!entity) return false;
  const attrs = entity.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  const meta = entity.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  if (!attrs || !meta) return false;
  const placement = getEntityPlacement(doc, path);
  const clock = xformClockOf(attrs);
  if (!placement || !clock || !placement.location.every(Number.isFinite)) return false;
  let resolvedFramed: [number, number, number] | null;
  if (framedMove === null) {
    resolvedFramed = null;
  } else if (framedMove !== undefined) {
    if (!isFiniteVec3(framedMove)) return false;
    resolvedFramed = [framedMove[0], framedMove[1], framedMove[2]];
  } else {
    const base = getPlacementBaseline(doc, path)?.location ?? [0, 0, 0];
    resolvedFramed = [
      placement.location[0] - base[0],
      placement.location[1] - base[1],
      placement.location[2] - base[2],
    ];
  }
  meta.set(PLACEMENT_MOVE_FRAME_META, {
    location: [...placement.location],
    framedMove: resolvedFramed,
    carrierYaw,
    xformClock: clock,
  });
  return true;
}

/** Clear any stored `meta.placementMoveFrame` on `path`. */
export function clearPlacementMoveFrame(doc: Y.Doc, path: string): void {
  const meta = getEntity(doc, path)?.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  if (meta?.has(PLACEMENT_MOVE_FRAME_META)) meta.delete(PLACEMENT_MOVE_FRAME_META);
}

/**
 * Read the validated carrier move frame for `path`, or `null` when absent or
 * invalidated (e.g. an older client overwrote `usd::xformop` — including an
 * ABA move back to the same coordinates — a concurrent write mismatched the
 * note, or the entity was copied into a fresh `Y.Doc` with new item IDs).
 * Pass `{ includeInvalid: true }` to read the last recorded well-formed note
 * even after a foreign overwrite invalidated its location/clock binding.
 */
export function getPlacementMoveFrame(
  doc: Y.Doc,
  path: string,
  options?: { includeInvalid?: boolean },
): PlacementMoveFrame | null {
  const entity = getEntity(doc, path);
  if (!entity) return null;
  const attrs = entity.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  const meta = entity.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  if (!attrs || !meta) return null;
  const raw = meta.get(PLACEMENT_MOVE_FRAME_META) as Partial<PlacementMoveFrame> | undefined;
  if (!raw || typeof raw.carrierYaw !== 'number' || !Number.isFinite(raw.carrierYaw)) return null;
  if (!isFiniteVec3(raw.location)) return null;
  if (raw.framedMove !== null && !isFiniteVec3(raw.framedMove)) return null;
  if (!Array.isArray(raw.xformClock) || raw.xformClock.length !== 2 || !raw.xformClock.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  if (!options?.includeInvalid) {
    const placement = getEntityPlacement(doc, path);
    const clock = xformClockOf(attrs);
    if (!placement || !clock) return null;
    if (
      raw.location[0] !== placement.location[0]
      || raw.location[1] !== placement.location[1]
      || raw.location[2] !== placement.location[2]
    ) return null;
    if (raw.xformClock[0] !== clock[0] || raw.xformClock[1] !== clock[1]) return null;
  }
  return {
    location: [raw.location[0], raw.location[1], raw.location[2]],
    framedMove: raw.framedMove === null ? null : [raw.framedMove[0], raw.framedMove[1], raw.framedMove[2]],
    carrierYaw: raw.carrierYaw,
    xformClock: [raw.xformClock[0], raw.xformClock[1]],
  };
}

/**
 * Reports whether `path` holds a `meta.placementMoveFrame` note that was
 * invalidated by a foreign/old overwrite, split write, or copied `Y.Doc`:
 * - `false`: absent or valid.
 * - `'unknown'`: invalidated note that recorded sticky `framedMove: null`
 *   (evidence in the room that move order was already ambiguous before the overwrite).
 * - `'turned'`: invalidated note that recorded a nonzero `carrierYaw`, malformed
 *   fields, or a framed move that diverged from `location - baseline`
 *   (e.g. parent turned and later turned back to `0°`, #14913).
 * - `'plain'`: invalidated note that recorded `carrierYaw === 0` with `framedMove`
 *   matching `location - baseline` within a coordinate-scaled tolerance.
 */
export function placementMoveFrameInvalid(doc: Y.Doc, path: string): 'unknown' | 'turned' | 'plain' | false {
  const meta = getEntity(doc, path)?.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  if (!meta?.has(PLACEMENT_MOVE_FRAME_META)) return false;
  if (getPlacementMoveFrame(doc, path) !== null) return false;
  const raw = meta.get(PLACEMENT_MOVE_FRAME_META) as Partial<PlacementMoveFrame> | undefined;
  if (raw && raw.framedMove === null) return 'unknown';
  if (!raw || !isFiniteVec3(raw.framedMove) || !isFiniteVec3(raw.location)) {
    return 'turned';
  }
  if (typeof raw.carrierYaw === 'number' && Math.abs(raw.carrierYaw) > 1e-9) {
    return 'turned';
  }
  const base = getPlacementBaseline(doc, path)?.location ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const tol = Math.max(1e-6, 1e-12 * Math.max(Math.abs(raw.location[i]!), Math.abs(base[i]!)));
    if (Math.abs(raw.framedMove[i]! - (raw.location[i]! - base[i]!)) > tol) return 'turned';
  }
  return 'plain';
}
