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

/** A template's local box. `complete` is false when a vertex is not finite and left out. */
interface TemplateBox {
    x0: number; y0: number; z0: number;
    x1: number; y1: number; z1: number;
    complete: boolean;
    corners?: Float32Array;
}

function templateCorners(box: TemplateBox): Float32Array {
    if (box.corners) return box.corners;
    const corners = new Float32Array(24);
    for (let c = 0; c < 8; c++) {
        corners[c * 3] = c & 1 ? box.x1 : box.x0;
        corners[c * 3 + 1] = c & 2 ? box.y1 : box.y0;
        corners[c * 3 + 2] = c & 4 ? box.z1 : box.z0;
    }
    box.corners = corners;
    return corners;
}

function templateBox(positions: Float32Array): TemplateBox {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let complete = true;
    // Runs over every template vertex on the main thread, hence locals and plain
    // comparisons (all false for NaN), as in `scanBounds`.
    const len = positions.length;
    for (let i = 0; i < len; i += 3) {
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
    return { x0, y0, z0, x1, y1, z1, complete };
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
    const wordCount = Math.floor(buffer.byteLength / 4);
    const words = new Uint32Array(buffer, 0, wordCount), m = new Float32Array(buffer, 0, wordCount);
    const tableWord = instanceTableOffset / 4;
    const strideWords = instanceRecordStride / 4;
    const transformWordOffset = INSTANCE_TRANSFORM_OFFSET / 4;
    const negThreshold = -threshold;
    let minX = known.min.x, minY = known.min.y, minZ = known.min.z;
    let maxX = known.max.x, maxY = known.max.y, maxZ = known.max.z;
    let dropped = false;
    const boxes = new Array<TemplateBox | undefined>(templates.length);
    /** The box measured last: min x, y, z, then max x, y, z. */
    let pMinX = Infinity, pMinY = Infinity, pMinZ = Infinity;
    let pMaxX = -Infinity, pMaxY = -Infinity, pMaxZ = -Infinity;

    /** Measure `points` placed by the transform at `t`; false when one was at or beyond `limit`, or not finite, and left out. */
    const place = (points: Float32Array, o: readonly number[], t: number, limit: number): boolean => {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        let complete = true;
        const negLimit = -limit;
        const ox = o[0], oy = o[1], oz = o[2];
        const m0 = m[t], m1 = m[t + 1], m2 = m[t + 2], m3 = m[t + 3];
        const m4 = m[t + 4], m5 = m[t + 5], m6 = m[t + 6], m7 = m[t + 7];
        const m8 = m[t + 8], m9 = m[t + 9], m10 = m[t + 10], m11 = m[t + 11];
        const len = points.length;
        for (let i = 0; i < len; i += 3) {
            const px = points[i] + ox, py = points[i + 1] + oy, pz = points[i + 2] + oz;
            // The shard is IFC Z-up; flat meshes are Y-up: (x, y, z) -> (x, z, -y).
            const x = m0 * px + m1 * py + m2 * pz + m3;
            const z = 0 - (m4 * px + m5 * py + m6 * pz + m7);
            const y = m8 * px + m9 * py + m10 * pz + m11;
            if (x > negLimit && x < limit && y > negLimit && y < limit && z > negLimit && z < limit) {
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
        pMinX = x0; pMinY = y0; pMinZ = z0; pMaxX = x1; pMaxY = y1; pMaxZ = z1;
        return complete;
    };

    /** Closed-form affine projection of `box` (monotone in IEEE-754); falls back to 8 corners on zero or non-finite extrema. */
    const placeBox = (box: TemplateBox, o: readonly number[], t: number): boolean => {
        if (box.x0 === Infinity) {
            pMinX = Infinity; pMinY = Infinity; pMinZ = Infinity;
            pMaxX = -Infinity; pMaxY = -Infinity; pMaxZ = -Infinity;
            return false;
        }
        const m0 = m[t], m1 = m[t + 1], m2 = m[t + 2], m3 = m[t + 3];
        const m4 = m[t + 4], m5 = m[t + 5], m6 = m[t + 6], m7 = m[t + 7];
        const m8 = m[t + 8], m9 = m[t + 9], m10 = m[t + 10], m11 = m[t + 11];
        const px0 = box.x0 + o[0], px1 = box.x1 + o[0];
        const py0 = box.y0 + o[1], py1 = box.y1 + o[1];
        const pz0 = box.z0 + o[2], pz1 = box.z1 + o[2];
        const x0 = (m0 < 0 ? m0 * px1 : m0 * px0) + (m1 < 0 ? m1 * py1 : m1 * py0) + (m2 < 0 ? m2 * pz1 : m2 * pz0) + m3;
        const x1 = (m0 > 0 ? m0 * px1 : m0 * px0) + (m1 > 0 ? m1 * py1 : m1 * py0) + (m2 > 0 ? m2 * pz1 : m2 * pz0) + m3;
        const r1Min = (m4 < 0 ? m4 * px1 : m4 * px0) + (m5 < 0 ? m5 * py1 : m5 * py0) + (m6 < 0 ? m6 * pz1 : m6 * pz0) + m7;
        const r1Max = (m4 > 0 ? m4 * px1 : m4 * px0) + (m5 > 0 ? m5 * py1 : m5 * py0) + (m6 > 0 ? m6 * pz1 : m6 * pz0) + m7;
        const z0 = 0 - r1Max;
        const z1 = 0 - r1Min;
        const y0 = (m8 < 0 ? m8 * px1 : m8 * px0) + (m9 < 0 ? m9 * py1 : m9 * py0) + (m10 < 0 ? m10 * pz1 : m10 * pz0) + m11;
        const y1 = (m8 > 0 ? m8 * px1 : m8 * px0) + (m9 > 0 ? m9 * py1 : m9 * py0) + (m10 > 0 ? m10 * pz1 : m10 * pz0) + m11;
        // Exact signed-zero parity: nonzero finite extrema have a unique IEEE-754 representation,
        // while zero or non-finite extrema fall back to the exact 8-corner loop.
        if (x0 > -Infinity && x1 < Infinity && y0 > -Infinity && y1 < Infinity && z0 > -Infinity && z1 < Infinity
            && x0 !== 0 && x1 !== 0 && y0 !== 0 && y1 !== 0 && z0 !== 0 && z1 !== 0) {
            pMinX = x0; pMinY = y0; pMinZ = z0; pMaxX = x1; pMaxY = y1; pMaxZ = z1;
            return box.complete;
        }
        return place(templateCorners(box), o, t, Infinity) && box.complete;
    };

    let placedVertices = 0;
    const templateCount = templates.length;
    for (let k = 0; k < instanceCount; k++) {
        const templateIndex = words[tableWord + k * strideWords];
        if (templateIndex >= templateCount) {
            throw new Error(`Instanced shard instance ${k} references missing template ${templateIndex} (have ${templateCount})`);
        }
        placedVertices += templates[templateIndex].positions.length / 3;
    }
    const cornersOnly = placedVertices > EXACT_VERTEX_LIMIT;

    for (let k = 0; k < instanceCount; k++) {
        const record = tableWord + k * strideWords;
        const templateIndex = words[record];
        const { positions, origin } = templates[templateIndex];
        if (positions.length === 0) continue;
        const transform = record + transformWordOffset;
        const box = boxes[templateIndex] ?? (boxes[templateIndex] = templateBox(positions));
        const complete = placeBox(box, origin, transform);
        // Beyond the limit on one side, or without any finite corner (the box is then empty).
        if (!(pMinX < threshold && pMinY < threshold && pMinZ < threshold
            && pMaxX > negThreshold && pMaxY > negThreshold && pMaxZ > negThreshold)) {
            dropped = true;
            continue;
        }
        const within = pMinX > negThreshold && pMinY > negThreshold && pMinZ > negThreshold
            && pMaxX < threshold && pMaxY < threshold && pMaxZ < threshold;
        const cornersHold = within && (cornersOnly || complete);
        if (cornersHold && !complete) dropped = true;
        if (cornersHold && pMinX >= minX && pMinY >= minY && pMinZ >= minZ
            && pMaxX <= maxX && pMaxY <= maxY && pMaxZ <= maxZ) continue;
        const cornersDo = cornersHold && (cornersOnly || keepsBoxes(m, transform));
        if (!cornersDo && !place(positions, origin, transform, threshold)) dropped = true;
        minX = Math.min(minX, pMinX);
        minY = Math.min(minY, pMinY);
        minZ = Math.min(minZ, pMinZ);
        maxX = Math.max(maxX, pMaxX);
        maxY = Math.max(maxY, pMaxY);
        maxZ = Math.max(maxZ, pMaxZ);
    }
    return { bounds: { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } }, dropped };
}
