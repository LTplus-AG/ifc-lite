/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The box over every occurrence of a GPU-instanced ("IFNS") shard, in the frame
 * of the flat meshes (WebGL Y-up).
 */

import { createEmptyBounds, MAX_REASONABLE_COORD, type BoundsScan } from './coordinate-bounds.js';
import type { AABB } from './coordinate-types.js';
import { INSTANCE_TRANSFORM_OFFSET, readInstancedShardTables } from './packed-instanced-decoder.js';

/**
 * How many placed vertices (template vertices times occurrences) one shard may
 * hold and still be measured exactly. Above it every occurrence counts by its
 * box corners: the box can then be a little larger than the geometry, and the
 * main thread stays responsive. Taken from the shard alone, not from the work
 * done so far, so the result does not depend on batch order.
 */
const EXACT_VERTEX_LIMIT = 50_000_000;

/** True when each output axis reads at most one input axis: a box then maps to a box exactly. */
function keepsBoxes(m: Float32Array, at: number): boolean {
    for (let r = at; r < at + 12; r += 4) {
        if ((m[r] !== 0 ? 1 : 0) + (m[r + 1] !== 0 ? 1 : 0) + (m[r + 2] !== 0 ? 1 : 0) > 1) return false;
    }
    return true;
}

/** The eight corners of a template's local box, as positions; all NaN when a vertex is not finite. */
function boxCorners(positions: Float32Array): Float32Array {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const corners = new Float32Array(24);
    for (let i = 0; i < positions.length; i++) {
        const v = positions[i], a = i % 3;
        if (!Number.isFinite(v)) return corners.fill(NaN);
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
    }
    for (let c = 0; c < 8; c++) {
        for (let a = 0; a < 3; a++) corners[c * 3 + a] = (c >> a) & 1 ? hi[a] : lo[a];
    }
    return corners;
}

/**
 * The box `known` grown by the shard's occurrences. Same rule as `scanBounds`:
 * vertices at or beyond `threshold`, or not finite, are left out and reported
 * through `dropped`.
 *
 * An occurrence whose box corners all land inside the box so far cannot grow
 * it, so its vertices are not read. This is exact, also in floating point: the
 * products and sums below never decrease when an operand grows, so no vertex
 * lands outside the corners. `known` must lie within `threshold`.
 *
 * A shard above {@link EXACT_VERTEX_LIMIT} counts by box corners only.
 */
export function scanInstancedShard(
    shard: ArrayBuffer,
    threshold: number = MAX_REASONABLE_COORD,
    known: AABB = createEmptyBounds(),
): BoundsScan {
    const { buffer, templates, instanceCount, instanceTableOffset, instanceRecordStride } = readInstancedShardTables(shard);
    // Read in place: a load can hold tens of thousands of occurrences, and this runs on the main thread.
    const wordCount = buffer.byteLength >> 2;
    const words = new Uint32Array(buffer, 0, wordCount), m = new Float32Array(buffer, 0, wordCount);
    const min = { ...known.min }, max = { ...known.max };
    let dropped = false;
    const corners: Float32Array[] = [];
    /** The box `place` measured last: min x, y, z, then max x, y, z. */
    const placed = new Float64Array(6);

    /** Measure `points` placed by the transform at `t`; false when one was out of range and left out. */
    const place = (points: Float32Array, o: readonly number[], t: number): boolean => {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        let complete = true;
        for (let i = 0; i < points.length; i += 3) {
            const px = points[i] + o[0], py = points[i + 1] + o[1], pz = points[i + 2] + o[2];
            // The shard is IFC Z-up; flat meshes are Y-up: (x, y, z) -> (x, z, -y).
            const x = m[t] * px + m[t + 1] * py + m[t + 2] * pz + m[t + 3];
            const z = 0 - (m[t + 4] * px + m[t + 5] * py + m[t + 6] * pz + m[t + 7]);
            const y = m[t + 8] * px + m[t + 9] * py + m[t + 10] * pz + m[t + 11];
            if (x > -threshold && x < threshold && y > -threshold && y < threshold && z > -threshold && z < threshold) {
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
                if (z < z0) z0 = z;
                if (z > z1) z1 = z;
            } else {
                complete = false;
            }
        }
        placed[0] = x0; placed[1] = y0; placed[2] = z0; placed[3] = x1; placed[4] = y1; placed[5] = z1;
        return complete;
    };

    let placedVertices = 0;
    for (let k = 0; k < instanceCount; k++) {
        const templateIndex = words[(instanceTableOffset + k * instanceRecordStride) / 4];
        if (templateIndex >= templates.length) {
            throw new Error(`Instanced shard instance ${k} references missing template ${templateIndex} (have ${templates.length})`);
        }
        placedVertices += templates[templateIndex].positions.length / 3;
    }
    const cornersOnly = placedVertices > EXACT_VERTEX_LIMIT;

    for (let k = 0; k < instanceCount; k++) {
        const record = (instanceTableOffset + k * instanceRecordStride) / 4;
        const templateIndex = words[record];
        const { positions, origin } = templates[templateIndex];
        if (positions.length === 0) continue;
        const transform = record + INSTANCE_TRANSFORM_OFFSET / 4;
        const inRange = place(corners[templateIndex] ??= boxCorners(positions), origin, transform);
        if (inRange && placed[0] >= min.x && placed[1] >= min.y && placed[2] >= min.z
            && placed[3] <= max.x && placed[4] <= max.y && placed[5] <= max.z) continue;
        if (cornersOnly) {
            if (!inRange) dropped = true;
        } else if (!(inRange && keepsBoxes(m, transform)) && !place(positions, origin, transform)) {
            dropped = true;
        }
        min.x = Math.min(min.x, placed[0]); min.y = Math.min(min.y, placed[1]); min.z = Math.min(min.z, placed[2]);
        max.x = Math.max(max.x, placed[3]); max.y = Math.max(max.y, placed[4]); max.z = Math.max(max.z, placed[5]);
    }
    return { bounds: { min, max }, dropped };
}
