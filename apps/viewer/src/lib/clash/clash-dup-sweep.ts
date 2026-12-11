/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Off-thread exact one-axis sort-and-sweep duplicate finder matching
 * `packages/clash/src/duplicates.ts` & `duplicate-metric.ts` operation for
 * operation over flat `Float64Array` AABBs (6 numbers per element).
 */

function boxesTouch(aabbs: Float64Array, oa: number, ob: number): boolean {
  return (
    Math.min(aabbs[oa + 3], aabbs[ob + 3]) >= Math.max(aabbs[oa], aabbs[ob])
    && Math.min(aabbs[oa + 4], aabbs[ob + 4]) >= Math.max(aabbs[oa + 1], aabbs[ob + 1])
    && Math.min(aabbs[oa + 5], aabbs[ob + 5]) >= Math.max(aabbs[oa + 2], aabbs[ob + 2])
  );
}

function boxDistance(aabbs: Float64Array, oa: number, ob: number): number {
  const dx = Math.max(Math.abs(aabbs[oa] - aabbs[ob]), Math.abs(aabbs[oa + 3] - aabbs[ob + 3]));
  const dy = Math.max(Math.abs(aabbs[oa + 1] - aabbs[ob + 1]), Math.abs(aabbs[oa + 4] - aabbs[ob + 4]));
  const dz = Math.max(Math.abs(aabbs[oa + 2] - aabbs[ob + 2]), Math.abs(aabbs[oa + 5] - aabbs[ob + 5]));
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function aabbVolume(aabbs: Float64Array, o: number): number {
  return (
    Math.max(0, aabbs[o + 3] - aabbs[o])
    * Math.max(0, aabbs[o + 4] - aabbs[o + 1])
    * Math.max(0, aabbs[o + 5] - aabbs[o + 2])
  );
}

function legacySimilarity(aabbs: Float64Array, oa: number, ob: number, tol: number): number {
  const ox = Math.min(aabbs[oa + 3], aabbs[ob + 3]) - Math.max(aabbs[oa], aabbs[ob]);
  const oy = Math.min(aabbs[oa + 4], aabbs[ob + 4]) - Math.max(aabbs[oa + 1], aabbs[ob + 1]);
  const oz = Math.min(aabbs[oa + 5], aabbs[ob + 5]) - Math.max(aabbs[oa + 2], aabbs[ob + 2]);
  if (ox > 0 && oy > 0 && oz > 0) {
    const inter = ox * oy * oz;
    const union = aabbVolume(aabbs, oa) + aabbVolume(aabbs, ob) - inter;
    if (union > 0) return inter / union;
  }
  if (aabbVolume(aabbs, oa) <= 0 || aabbVolume(aabbs, ob) <= 0) {
    for (let i = 0; i < 3; i += 1) {
      if (Math.abs(aabbs[oa + i] - aabbs[ob + i]) > tol) return 0;
      if (Math.abs(aabbs[oa + 3 + i] - aabbs[ob + 3 + i]) > tol) return 0;
    }
    return 1;
  }
  return 0;
}

/**
 * Exact `duplicates.ts` sort-and-sweep over flat `f64` AABBs (6 per element).
 * Returns packed `[i0, j0, boxExact0, ...]` where `boxExact` is `1` when the
 * box gate qualifies for the `major` shape-signature check and `0` for `minor`.
 */
export function findDuplicateCandidatesF64(
  aabbsF64: Float64Array,
  objectIds: Uint32Array | undefined,
  positionTolerance: number,
  exactTolerance: number,
  legacyIou: boolean,
  iouThreshold: number,
  exactThreshold: number,
): Uint32Array<ArrayBuffer> {
  const n = Math.floor(aabbsF64.length / 6);
  if (n < 2) return new Uint32Array(0);

  let axis = 0, bestSpread = -Infinity;
  for (let a = 0; a < 3; a += 1) {
    let lo = Infinity, hi = -Infinity;
    for (let e = 0; e < n; e += 1) {
      const v = aabbsF64[e * 6 + a];
      if (!Number.isFinite(v)) continue;
      if (v < lo) lo = v; if (v > hi) hi = v;
    }
    const spread = hi - lo;
    if (spread > bestSpread) { bestSpread = spread; axis = a; }
  }

  const keys = new Float64Array(n);
  let order = new Uint32Array(n);
  let tmp = new Uint32Array(n);
  for (let e = 0; e < n; e += 1) {
    const v = aabbsF64[e * 6 + axis];
    keys[e] = Number.isFinite(v) ? v : Number.POSITIVE_INFINITY;
    order[e] = e;
  }

  for (let width = 1; width < n; width <<= 1) {
    for (let left = 0; left < n; left += width * 2) {
      const mid = Math.min(left + width, n), right = Math.min(left + width * 2, n);
      let i = left, j = mid, dst = left;
      while (i < mid && j < right) tmp[dst++] = keys[order[i]] <= keys[order[j]] ? order[i++] : order[j++];
      while (i < mid) tmp[dst++] = order[i++];
      while (j < right) tmp[dst++] = order[j++];
    }
    const swap = order; order = tmp; tmp = swap;
  }

  const objLen = objectIds ? objectIds.length : 0;
  const active: number[] = [];
  let out = new Uint32Array(192);
  let outLen = 0;

  for (let s = 0; s < n; s += 1) {
    const idx = order[s], minA = aabbsF64[idx * 6 + axis];
    if (!Number.isFinite(minA)) break;
    if (!Number.isFinite(aabbsF64[idx * 6 + 3 + axis])) continue;
    for (let k = active.length - 1; k >= 0; k -= 1) {
      if (!(aabbsF64[active[k] * 6 + 3 + axis] >= minA)) {
        active[k] = active[active.length - 1]; active.pop();
      }
    }
    for (let k = 0; k < active.length; k += 1) {
      const other = active[k];
      const i = idx < other ? idx : other;
      const j = idx < other ? other : idx;
      if (i >= j) continue;
      if ((objectIds && i < objLen ? objectIds[i] : i) === (objectIds && j < objLen ? objectIds[j] : j)) continue;
      const oa = i * 6, ob = j * 6;
      let boxExact: boolean;
      if (legacyIou) {
        const sim = legacySimilarity(aabbsF64, oa, ob, positionTolerance);
        if (sim < iouThreshold) continue;
        boxExact = sim >= exactThreshold;
      } else {
        if (!boxesTouch(aabbsF64, oa, ob)) continue;
        const dist = boxDistance(aabbsF64, oa, ob);
        if (!(dist <= positionTolerance)) continue;
        boxExact = dist <= exactTolerance;
      }
      if (outLen + 3 > out.length) {
        const grown = new Uint32Array(out.length * 2);
        grown.set(out);
        out = grown;
      }
      out[outLen++] = i;
      out[outLen++] = j;
      out[outLen++] = boxExact ? 1 : 0;
    }
    active.push(idx);
  }

  return outLen === 0 ? new Uint32Array(0) : out.slice(0, outLen);
}
