/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ray-culled GPU-instanced candidates for `RaycastEngine`. Extracted out of
 * `raycast-engine.ts` to keep that file under the ~400-line module-split
 * guideline; it holds no state of its own.
 */

import { isEntityVisible } from './entity-visibility.js';
import type { Ray } from './raycaster.js';
import type { RaycastScene } from './raycast-flat-index.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { PickOptions } from './types.js';

type Bounds = { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };

/** Slab ray-AABB test, used to cull instanced occurrences before materializing
 *  their (lazy) triangles. */
function rayHitsBounds(ray: Ray, b: Bounds): boolean {
    const o = [ray.origin.x, ray.origin.y, ray.origin.z];
    const d = [ray.direction.x, ray.direction.y, ray.direction.z];
    const mn = [b.min.x, b.min.y, b.min.z];
    const mx = [b.max.x, b.max.y, b.max.z];
    let tmin = -Infinity, tmax = Infinity;
    for (let i = 0; i < 3; i++) {
        if (Math.abs(d[i]) < 1e-12) {
            if (o[i] < mn[i] || o[i] > mx[i]) return false;
        } else {
            const inv = 1 / d[i];
            let t1 = (mn[i] - o[i]) * inv;
            let t2 = (mx[i] - o[i]) * inv;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            if (t1 > tmin) tmin = t1;
            if (t2 < tmax) tmax = t2;
            if (tmin > tmax) return false;
        }
    }
    return tmax >= Math.max(tmin, 0);
}

/**
 * Appends the visible instanced pieces whose occurrence the ray can hit to `out`.
 *
 * GPU-instanced occurrences live only in the shard, not meshDataMap. Their
 * per-occurrence triangles are materialized ON DEMAND so measure-snap /
 * section-face-pick work over them, but only for occurrences whose world AABB
 * the ray actually hits, so we never expand the whole instanced population per ray.
 */
export function pushInstancedPiecesOnRay(scene: RaycastScene, ray: Ray, options: PickOptions | undefined, out: MeshData[]): void {
    const seenInstancedKeys = new Set<string>();
    for (const eid of scene.getInstancedEntityIds(true)) {
        if (!isEntityVisible(eid, options?.hiddenIds, options?.isolatedIds)) continue;
        const bounds = scene.getInstancedEntityBounds(eid);
        if (!bounds || !rayHitsBounds(ray, bounds)) continue;
        const pieces = scene.getVisibleInstancedMeshDataPieces ? scene.getVisibleInstancedMeshDataPieces(eid) : scene.getInstancedMeshDataPieces(eid);
        if (!pieces) continue;
        // Key by piece INDEX, not buffer sizes: an entity can have several
        // sub-pieces with identical position/index lengths, which a
        // size-based key would collide → the later piece dropped → raycast
        // / snap silently misses part of the instance. (#1238 review)
        for (let p = 0; p < pieces.length; p++) {
            const piece = pieces[p];
            const key = `${piece.expressId}:inst:${p}`;
            if (seenInstancedKeys.has(key)) continue;
            seenInstancedKeys.add(key);
            out.push(piece);
        }
    }
}
