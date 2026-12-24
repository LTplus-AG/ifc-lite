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
 * hold and still be measured exactly. Above it an occurrence whose box corners
 * all lie within the limit counts by those corners, and the box can then be a
 * little larger than the geometry. Occurrences that reach across the limit are
 * always read, so this does not bound the total work. It counts per shard: a
 * count over the load would make the result depend on batch order.
 */
const EXACT_VERTEX_LIMIT = 50_000_000;

/** True when each output axis reads at most one input axis: a box then maps to a box exactly. */
function keepsBoxes(m: Float32Array, at: number): boolean {
    for (let r = at; r < at + 12; r += 4) {
        if ((m[r] !== 0 ? 1 : 0) + (m[r + 1] !== 0 ? 1 : 0) + (m[r + 2] !== 0 ? 1 : 0) > 1) return false;
    }
    return true;
}

/** The eight corners of a template's local box, as positions. `complete` is false when a vertex is not finite and left out. */
interface TemplateBox { corners: Float32Array; complete: boolean }

function templateBox(positions: Float32Array): TemplateBox {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let complete = true;
    // Runs over every template vertex on the main thread, hence locals and plain
    // comparisons (all false for NaN), as in `scanBounds`.
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i], y = positions[i + 1], z = positions[i + 2];
        if (x > -Infinity && x < Infinity && y > -Infinity && y < Infinity && z > -Infinity && z < Infinity) {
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
    const corners = new Float32Array(24);
    for (let c = 0; c < 8; c++) {
        corners[c * 3] = c & 1 ? x1 : x0;
        corners[c * 3 + 1] = c & 2 ? y1 : y0;
        corners[c * 3 + 2] = c & 4 ? z1 : z0;
    }
    return { corners, complete };
}

/**
 * The box `known` grown by the shard's occurrences. Same rule as `scanBounds`:
 * vertices at or beyond `threshold`, or not finite, are left out and reported
 * through `dropped`. `known` must lie within `threshold`.
 *
 * The box corners of an occurrence decide whether its vertices are read. No
 * vertex lies outside them, also in floating point: the products and sums below
 * are monotone in each operand. So an occurrence whose corners
 * - all land inside the box so far cannot grow it,
 * - all lie beyond `threshold` on one side has no vertex to count,
 * - reach across `threshold` is always read: some corner lying within says
 *   nothing about the vertices.
 *
 * In a shard above {@link EXACT_VERTEX_LIMIT} the remaining occurrences, those
 * wholly within `threshold`, count by their corners.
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
    const boxes: TemplateBox[] = [];
    /** The box `place` measured last: min x, y, z, then max x, y, z. */
    const placed = new Float64Array(6);

    /** Measure `points` placed by the transform at `t`; false when one was at or beyond `limit`, or not finite, and left out. */
    const place = (points: Float32Array, o: readonly number[], t: number, limit: number): boolean => {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        let complete = true;
        for (let i = 0; i < points.length; i += 3) {
            const px = points[i] + o[0], py = points[i + 1] + o[1], pz = points[i + 2] + o[2];
            // The shard is IFC Z-up; flat meshes are Y-up: (x, y, z) -> (x, z, -y).
            const x = m[t] * px + m[t + 1] * py + m[t + 2] * pz + m[t + 3];
            const z = 0 - (m[t + 4] * px + m[t + 5] * py + m[t + 6] * pz + m[t + 7]);
            const y = m[t + 8] * px + m[t + 9] * py + m[t + 10] * pz + m[t + 11];
            if (x > -limit && x < limit && y > -limit && y < limit && z > -limit && z < limit) {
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
        const box = boxes[templateIndex] ??= templateBox(positions);
        const complete = place(box.corners, origin, transform, Infinity) && box.complete;
        // Beyond the limit on one side, or without any finite corner (the box is then empty).
        if (!(placed[0] < threshold && placed[1] < threshold && placed[2] < threshold
            && placed[3] > -threshold && placed[4] > -threshold && placed[5] > -threshold)) {
            dropped = true;
            continue;
        }
        const within = placed[0] > -threshold && placed[1] > -threshold && placed[2] > -threshold
            && placed[3] < threshold && placed[4] < threshold && placed[5] < threshold;
        const cornersHold = within && (cornersOnly || complete);
        if (cornersHold && !complete) dropped = true;
        if (cornersHold && placed[0] >= min.x && placed[1] >= min.y && placed[2] >= min.z
            && placed[3] <= max.x && placed[4] <= max.y && placed[5] <= max.z) continue;
        const cornersDo = cornersHold && (cornersOnly || keepsBoxes(m, transform));
        if (!cornersDo && !place(positions, origin, transform, threshold)) dropped = true;
        min.x = Math.min(min.x, placed[0]); min.y = Math.min(min.y, placed[1]); min.z = Math.min(min.z, placed[2]);
        max.x = Math.max(max.x, placed[3]); max.y = Math.max(max.y, placed[4]); max.z = Math.max(max.z, placed[5]);
    }
    return { bounds: { min, max }, dropped };
}
