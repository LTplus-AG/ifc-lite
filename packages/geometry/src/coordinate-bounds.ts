/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stateless AABB calculation, coordinate-threshold validation, and in-place
 * vertex shifting helpers used by {@link CoordinateHandler}.
 */

import type { MeshData } from './types.js';
import type { AABB, CoordinateInfo, Vec3 } from './coordinate-types.js';

/**
 * The "normal coordinate" ceiling, in metres: 10 km, a generous campus/site.
 *
 * Two separate rules are keyed off it, and they must stay the same number:
 * `CoordinateHandler` uses it to decide whether geometry still needs a shift to
 * the origin, and the viewer uses it as a per-vertex corruption filter when
 * computing bounds to fit the camera to (a vertex further than this from its
 * local origin is unshifted or garbage, and would blow the fit box out so the
 * model renders as a speck). It does not limit the bounds `CoordinateHandler`
 * reports: those use {@link RTC_LOCAL_LIMIT_M}.
 *
 * Exported because the viewer used to carry three unlinked copies of the
 * literal (`localParsingUtils`, `viewportUtils`, `useGeometryStreaming`), two of
 * them documented as "matches CoordinateHandler's NORMAL_COORD_THRESHOLD" with
 * nothing enforcing it. Raising all three to 250 km left the entire viewer suite
 * (5751 tests) green, so the agreement was prose only. Import this rather than
 * writing `10000` again.
 *
 * Until #4611 the class below read a private `THRESHOLD = 10000` instead, and
 * the viewer's map-absolute radius held a third copy. Both now read this one.
 */
export const NORMAL_COORD_THRESHOLD_M = 10000;

/**
 * Maximum reasonable coordinate (10,000 km covers any georeferenced building on Earth).
 * Values beyond this are treated as corrupted/garbage data.
 */
export const MAX_REASONABLE_COORD = 1e7;

/**
 * How far a vertex may lie from the origin of a model the WASM already moved
 * there, in metres: 100 km.
 *
 * Such a model can hold stray vertices that missed the move and still sit at
 * their map coordinates, mostly hundreds of kilometres out, while the longest
 * real models, roads and railways, reach some tens of kilometres. The limit
 * cannot tell the two apart for certain: the move already starts at 1 km, so a
 * stray can also lie nearer than this and is then kept, and a real part further
 * out is left out. One fixed limit for every batch keeps the box the same in
 * every batch order (#14443); it used to be 10 km for the first batch only.
 */
export const RTC_LOCAL_LIMIT_M = 100_000;

/** A box over some geometry, and whether a vertex was left out of it. */
export interface BoundsScan {
    bounds: AABB;
    dropped: boolean;
}

/** Package-internal fast hook allowing `compact-shell.ts` to feed `CoordinateHandler` without stand-in allocations. */
export type CompactBoundsConsumer = (
    scan: (limit: number) => BoundsScan,
    majority: (threshold: number) => number,
    inferLocal: (threshold: number) => boolean,
) => boolean;

const compactBoundsHandlers = new WeakMap<object, CompactBoundsConsumer>();

/** Register a `CoordinateHandler` instance for zero-allocation compact batch bounds scanning. */
export function registerCompactBoundsHandler(handler: object, consumer: CompactBoundsConsumer): void {
    compactBoundsHandlers.set(handler, consumer);
}

/** Look up the zero-allocation compact bounds consumer for `handler`, if registered. */
export function getCompactBoundsHandler(handler: object): CompactBoundsConsumer | undefined {
    return compactBoundsHandlers.get(handler);
}

/** An AABB holding no point; expanding it by any box gives that box. */
export function createEmptyBounds(): AABB {
    return {
        min: { x: Infinity, y: Infinity, z: Infinity },
        max: { x: -Infinity, y: -Infinity, z: -Infinity },
    };
}

/** True when `bounds` contains at least one finite point. */
export function hasValidBounds(bounds: AABB): boolean {
    return bounds.min.x !== Infinity && bounds.max.x !== -Infinity;
}

/** Construct a zeroed AABB placeholder for empty models. */
export function createZeroBounds(): AABB {
    return {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 0, y: 0, z: 0 },
    };
}

/** Expand `target` in place to enclose `addition`. */
export function expandBoundsInPlace(target: AABB, addition: AABB): void {
    target.min.x = Math.min(target.min.x, addition.min.x);
    target.min.y = Math.min(target.min.y, addition.min.y);
    target.min.z = Math.min(target.min.z, addition.min.z);
    target.max.x = Math.max(target.max.x, addition.max.x);
    target.max.y = Math.max(target.max.y, addition.max.y);
    target.max.z = Math.max(target.max.z, addition.max.z);
}

/** True when all six coordinates of `bounds` lie within `limit`. */
export function boundsWithin(bounds: AABB, limit: number): boolean {
    const { min, max } = bounds;
    return Math.abs(min.x) < limit
        && Math.abs(min.y) < limit
        && Math.abs(min.z) < limit
        && Math.abs(max.x) < limit
        && Math.abs(max.y) < limit
        && Math.abs(max.z) < limit;
}

/** True when `bounds` centroid distance or extent exceeds `NORMAL_COORD_THRESHOLD_M`. */
export function boundsRequireIncrementalShift(bounds: AABB, centroid: Vec3): boolean {
    const maxSize = Math.max(
        bounds.max.x - bounds.min.x,
        bounds.max.y - bounds.min.y,
        bounds.max.z - bounds.min.z,
    );
    const distanceFromOrigin = Math.sqrt(
        centroid.x ** 2 + centroid.y ** 2 + centroid.z ** 2,
    );
    return distanceFromOrigin > NORMAL_COORD_THRESHOLD_M || maxSize > NORMAL_COORD_THRESHOLD_M;
}

/** Translate `pos` by `+delta` (`sign === 1`) or `-delta` (`sign === -1`). */
export function offsetVec3(pos: Vec3, delta: Vec3, sign: 1 | -1): Vec3 {
    return sign === 1
        ? { x: pos.x + delta.x, y: pos.y + delta.y, z: pos.z + delta.z }
        : { x: pos.x - delta.x, y: pos.y - delta.y, z: pos.z - delta.z };
}

/** Build a complete `CoordinateInfo` record with defensive copies of `originShift` and `originalBounds`. */
export function buildCoordinateInfo(
    originShift: Vec3,
    originalBounds: AABB,
    shiftedBounds: AABB,
    hasLargeCoordinates: boolean,
    boundsRecoveryFallbackCount: number,
    metadata: Pick<CoordinateInfo, 'wasmRtcOffset' | 'wasmRtcFrame' | 'lengthUnitScale' | 'siteOrigin'>,
): CoordinateInfo {
    return {
        originShift: { ...originShift },
        originalBounds: { ...originalBounds },
        shiftedBounds,
        hasLargeCoordinates,
        boundsRecoveryFallbackCount,
        ...metadata,
    };
}

/**
 * Bounding box over every vertex of `meshes`, folding per-mesh local origins
 * into world coordinates. A vertex with a non-finite component, or one at or
 * beyond `threshold`, is left out and reported through `dropped`.
 *
 * Every vertex is read on purpose: sampling the first and last vertex of a mesh
 * made a model's bounds depend on which batch arrived first (#14443). The loop
 * runs on the main thread for every streamed batch, so it keeps its state in
 * locals and tests a vertex with plain comparisons (all false for NaN).
 */
export function scanBounds(
    meshes: MeshData[],
    threshold: number = MAX_REASONABLE_COORD,
): BoundsScan {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let dropped = false;
    const negThreshold = -threshold;

    for (let m = 0; m < meshes.length; m++) {
        const mesh = meshes[m];
        const positions = mesh.positions;
        // world = origin + position (per-element local frame); without folding
        // the origin, bounds collapse to each element's local frame near 0.
        const o = mesh.origin;
        const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
        const len = positions.length;
        for (let i = 0; i < len; i += 3) {
            const x = positions[i] + ox;
            const y = positions[i + 1] + oy;
            const z = positions[i + 2] + oz;
            if (x > negThreshold && x < threshold && y > negThreshold && y < threshold && z > negThreshold && z < threshold) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                if (z < minZ) minZ = z;
                if (z > maxZ) maxZ = z;
            } else {
                dropped = true;
            }
        }
    }

    return {
        bounds: { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } },
        dropped,
    };
}

/** Check if coordinate shift is needed based on `NORMAL_COORD_THRESHOLD_M`. */
export function boundsNeedsShift(bounds: AABB): boolean {
    const maxCoord = Math.max(
        Math.abs(bounds.min.x), Math.abs(bounds.max.x),
        Math.abs(bounds.min.y), Math.abs(bounds.max.y),
        Math.abs(bounds.min.z), Math.abs(bounds.max.z)
    );
    return maxCoord > NORMAL_COORD_THRESHOLD_M;
}

/** Calculate centroid (center point) from bounds. */
export function calculateBoundsCentroid(bounds: AABB): Vec3 {
    return {
        x: (bounds.min.x + bounds.max.x) / 2,
        y: (bounds.min.y + bounds.max.y) / 2,
        z: (bounds.min.z + bounds.max.z) / 2,
    };
}

/**
 * Shift positions in-place by subtracting `shift`.
 * Corrupted or outlier vertices are set to 0 (center of shifted coordinate space).
 */
export function shiftPositionsInPlace(
    positions: Float32Array,
    shift: Vec3,
    maxCoord: number = MAX_REASONABLE_COORD,
): void {
    const sx = shift.x, sy = shift.y, sz = shift.z;
    const negMax = -maxCoord;
    const len = positions.length;
    // Only skip stores when every shift component is +0 (`-0 - (-0)` flips to `+0`, so `-0` shifts take the full loop).
    if (Object.is(sx, 0) && Object.is(sy, 0) && Object.is(sz, 0)) {
        for (let i = 0; i < len; i += 3) {
            const x = positions[i];
            const y = positions[i + 1];
            const z = positions[i + 2];
            if (!(x > negMax && x < maxCoord && y > negMax && y < maxCoord && z > negMax && z < maxCoord)) {
                positions[i] = 0;
                positions[i + 1] = 0;
                positions[i + 2] = 0;
            }
        }
        return;
    }
    for (let i = 0; i < len; i += 3) {
        const x = positions[i];
        const y = positions[i + 1];
        const z = positions[i + 2];
        if (x > negMax && x < maxCoord && y > negMax && y < maxCoord && z > negMax && z < maxCoord) {
            positions[i] = x - sx;
            positions[i + 1] = y - sy;
            positions[i + 2] = z - sz;
        } else {
            positions[i] = 0;
            positions[i + 1] = 0;
            positions[i + 2] = 0;
        }
    }
}

const NO_SHIFT: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Move one mesh by `-shift`, in place. A mesh with its own `origin` moves in that
 * origin, which is f64: its f32 vertices are small and stay exact, where a shift of
 * hundreds of kilometres would round them to centimetres (#15633). They still pass
 * `shiftPositions`, which sets unusable vertices to the mesh's local zero.
 */
export function shiftMeshInPlace(
    mesh: Pick<MeshData, 'positions' | 'origin'>,
    shift: Vec3,
    shiftPositions: (positions: Float32Array, shift: Vec3) => void,
): void {
    const origin = mesh.origin;
    shiftPositions(mesh.positions, origin ? NO_SHIFT : shift);
    if (origin && (shift.x !== 0 || shift.y !== 0 || shift.z !== 0)) {
        mesh.origin = [origin[0] - shift.x, origin[1] - shift.y, origin[2] - shift.z];
    }
}

/** Shift bounds by subtracting `shift`. */
export function shiftBoundsBy(bounds: AABB, shift: Vec3): AABB {
    return {
        min: {
            x: bounds.min.x - shift.x,
            y: bounds.min.y - shift.y,
            z: bounds.min.z - shift.z,
        },
        max: {
            x: bounds.max.x - shift.x,
            y: bounds.max.y - shift.y,
            z: bounds.max.z - shift.z,
        },
    };
}
