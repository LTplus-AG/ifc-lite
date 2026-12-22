/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The box over every occurrence of a GPU-instanced ("IFNS") shard, in the frame
 * of the flat meshes (WebGL Y-up).
 */

import { createEmptyBounds, MAX_REASONABLE_COORD, type BoundsScan } from './coordinate-bounds.js';
import { INSTANCE_TRANSFORM_OFFSET, readInstancedShardTables } from './packed-instanced-decoder.js';

/** True when each output axis reads at most one input axis: a box then maps to a box exactly. */
function keepsBoxes(m: Float32Array, at: number): boolean {
    for (let r = at; r < at + 12; r += 4) {
        if ((m[r] !== 0 ? 1 : 0) + (m[r + 1] !== 0 ? 1 : 0) + (m[r + 2] !== 0 ? 1 : 0) > 1) return false;
    }
    return true;
}

/** The eight corners of a template's local box, as positions. */
function boxCorners(positions: Float32Array): Float32Array {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
        const v = positions[i], a = i % 3;
        // A vertex that is not a number fails both tests, so it is looked for here.
        if (!Number.isFinite(v)) return positions;
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
    }
    const corners = new Float32Array(24);
    for (let c = 0; c < 8; c++) {
        for (let a = 0; a < 3; a++) corners[c * 3 + a] = (c >> a) & 1 ? hi[a] : lo[a];
    }
    return corners;
}

/**
 * Same contract as `scanBounds`: vertices at or beyond `threshold`, or not
 * finite, are left out and reported through `dropped`.
 */
export function scanInstancedShard(shard: ArrayBuffer, threshold: number = MAX_REASONABLE_COORD): BoundsScan {
    const { buffer, templates, instanceCount, instanceTableOffset, instanceRecordStride } = readInstancedShardTables(shard);
    // Read in place: a load can hold tens of thousands of occurrences, and this runs on the main thread.
    const wordCount = buffer.byteLength >> 2;
    const words = new Uint32Array(buffer, 0, wordCount), m = new Float32Array(buffer, 0, wordCount);
    const { min, max } = createEmptyBounds();
    let dropped = false;
    const corners: Float32Array[] = [];

    /** Fold `points` placed by the transform at `t` into the box; false (box untouched) when `strict` and one is out of range. */
    const fold = (points: Float32Array, o: readonly number[], t: number, strict: boolean): boolean => {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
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
            } else if (strict) {
                return false;
            } else {
                dropped = true;
            }
        }
        min.x = Math.min(min.x, x0); min.y = Math.min(min.y, y0); min.z = Math.min(min.z, z0);
        max.x = Math.max(max.x, x1); max.y = Math.max(max.y, y1); max.z = Math.max(max.z, z1);
        return true;
    };

    for (let k = 0; k < instanceCount; k++) {
        const record = (instanceTableOffset + k * instanceRecordStride) / 4;
        const templateIndex = words[record];
        if (templateIndex >= templates.length) {
            throw new Error(`Instanced shard instance ${k} references missing template ${templateIndex} (have ${templates.length})`);
        }
        const { positions, origin } = templates[templateIndex];
        if (positions.length === 0) continue;
        const transform = record + INSTANCE_TRANSFORM_OFFSET / 4;
        if (keepsBoxes(m, transform)
            && fold(corners[templateIndex] ??= boxCorners(positions), origin, transform, true)) continue;
        fold(positions, origin, transform, false);
    }
    return { bounds: { min, max }, dropped };
}
