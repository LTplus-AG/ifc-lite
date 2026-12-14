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
 * `CoordinateHandler` uses it as the validation threshold once WASM RTC has
 * already shifted the model, and the viewer uses it as a per-vertex corruption
 * filter when computing bounds to fit the camera to (a vertex further than this
 * from its local origin is unshifted or garbage, and would blow the fit box out
 * so the model renders as a speck).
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

/** Check if a coordinate value is finite and within the reasonable coordinate limit. */
export function isReasonableValue(value: number, maxCoord: number = MAX_REASONABLE_COORD): boolean {
    return Number.isFinite(value) && Math.abs(value) < maxCoord;
}

/**
 * #5210: the fast path samples without the per-vertex filter, so its
 * per-batch result is checked once instead. A bound outside
 * MAX_REASONABLE_COORD (or non-finite) means a sampled vertex was garbage;
 * only a batch empty on EVERY axis is clean (a one-axis NaN is not empty).
 */
export function isBoundsPoisoned(bounds: AABB, maxCoord: number = MAX_REASONABLE_COORD): boolean {
    if (bounds.min.x > bounds.max.x && bounds.min.y > bounds.max.y && bounds.min.z > bounds.max.z) {
        return false;
    }
    return ![bounds.min.x, bounds.min.y, bounds.min.z, bounds.max.x, bounds.max.y, bounds.max.z]
        .every((v) => isReasonableValue(v, maxCoord));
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

/** True when all six coordinates of `bounds` lie within `NORMAL_COORD_THRESHOLD_M`. */
export function boundsWithinNormalThreshold(bounds: AABB): boolean {
    return [
        bounds.min.x, bounds.min.y, bounds.min.z,
        bounds.max.x, bounds.max.y, bounds.max.z,
    ].every((value) => Math.abs(value) < NORMAL_COORD_THRESHOLD_M);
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
 * Calculate bounding box across all vertices of `meshes`, folding per-mesh
 * local origins into world coordinates and filtering out non-finite or
 * outlier vertices beyond `threshold`.
 */
export function calculateBoundsFiltered(
    meshes: MeshData[],
    threshold: number = MAX_REASONABLE_COORD,
): AABB {
    const bounds: AABB = {
        min: { x: Infinity, y: Infinity, z: Infinity },
        max: { x: -Infinity, y: -Infinity, z: -Infinity },
    };

    for (const mesh of meshes) {
        const positions = mesh.positions;
        // world = origin + position (per-element local frame); without folding
        // the origin, bounds collapse to each element's local frame near 0.
        const o = mesh.origin;
        const ox = o ? o[0] : 0;
        const oy = o ? o[1] : 0;
        const oz = o ? o[2] : 0;
        for (let i = 0; i < positions.length; i += 3) {
            const x = positions[i] + ox;
            const y = positions[i + 1] + oy;
            const z = positions[i + 2] + oz;

            const coordsFinite = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
            const withinThreshold = coordsFinite &&
                Math.abs(x) < threshold && Math.abs(y) < threshold && Math.abs(z) < threshold;

            if (withinThreshold) {
                bounds.min.x = Math.min(bounds.min.x, x);
                bounds.min.y = Math.min(bounds.min.y, y);
                bounds.min.z = Math.min(bounds.min.z, z);
                bounds.max.x = Math.max(bounds.max.x, x);
                bounds.max.y = Math.max(bounds.max.y, y);
                bounds.max.z = Math.max(bounds.max.z, z);
            }
        }
    }

    return bounds;
}

/**
 * Fast bounds calculation sampling only the first and last vertex of each mesh.
 */
export function calculateBoundsFast(meshes: MeshData[]): AABB {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (const mesh of meshes) {
        const positions = mesh.positions;
        const len = positions.length;
        if (len < 3) continue;
        // world = origin + position (per-element local frame); without the
        // origin every element's sampled verts sit near 0 -> bounds collapse.
        const o = mesh.origin;
        const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;

        // Sample first vertex
        const x0 = positions[0] + ox;
        const y0 = positions[1] + oy;
        const z0 = positions[2] + oz;
        if (x0 < minX) minX = x0;
        if (y0 < minY) minY = y0;
        if (z0 < minZ) minZ = z0;
        if (x0 > maxX) maxX = x0;
        if (y0 > maxY) maxY = y0;
        if (z0 > maxZ) maxZ = z0;

        // Sample last vertex (if different from first)
        if (len >= 6) {
            const x1 = positions[len - 3] + ox;
            const y1 = positions[len - 2] + oy;
            const z1 = positions[len - 1] + oz;
            if (x1 < minX) minX = x1;
            if (y1 < minY) minY = y1;
            if (z1 < minZ) minZ = z1;
            if (x1 > maxX) maxX = x1;
            if (y1 > maxY) maxY = y1;
            if (z1 > maxZ) maxZ = z1;
        }
    }

    return {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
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
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i];
        const y = positions[i + 1];
        const z = positions[i + 2];

        const coordsValid = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) &&
            Math.abs(x) < maxCoord && Math.abs(y) < maxCoord && Math.abs(z) < maxCoord;

        if (coordsValid) {
            positions[i] = x - shift.x;
            positions[i + 1] = y - shift.y;
            positions[i + 2] = z - shift.z;
        } else {
            positions[i] = 0;
            positions[i + 1] = 0;
            positions[i + 2] = 0;
        }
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
