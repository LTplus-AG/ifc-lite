/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact-order ear-clipping for simple (and hole-bridged) 2D polygons.
 *
 * Returns the same triangles in the same order as the plain loop in
 * `fill-ear-clip-small.ts`, which `earClip` uses for small rings. Keeps a
 * circular doubly-linked list over initial post-winding-normalisation ranks,
 * two-level bitsets for O(1) lowest-rank candidate/zero-area lookup, intrusive
 * blocker waitlists (a rejected vertex is re-tested only when a neighbour is
 * clipped or its blocking reflex vertex leaves the reflex set), and a bounded
 * direct-indexed 2D grid over reflex vertices (`cellCount <= reflexCount`,
 * max 128x128, no hashing) when coordinates are finite and safely bounded.
 * Every state buffer is local to one call; nothing is cached across calls.
 */

import {
  AABB_MAX_ABS,
  AABB_MIN_SPAN,
  AABB_PAD_REL,
  FILL_REL_EPS,
  orientCoords,
  type Pt,
} from './fill-predicates.js';

const GRID_MIN_REFLEX = 32;
const GRID_MAX_DIM = 128;

export function pointInTriangleCoords(
  px: number, pz: number, ax: number, az: number, bx: number, bz: number, cx: number, cz: number,
): boolean {
  const s1 = (px - cx) * (az - cz) - (ax - cx) * (pz - cz);
  const s2 = (px - ax) * (bz - az) - (bx - ax) * (pz - az);
  const s3 = (px - bx) * (cz - bz) - (cx - bx) * (pz - bz);
  return !((s1 < 0 || s2 < 0 || s3 < 0) && (s1 > 0 || s2 > 0 || s3 > 0));
}

/** Two-level bitset over `[0, n)` returning the lowest set index in O(1). */
class MinBitset {
  private readonly w0: Uint32Array;
  private readonly w1: Uint32Array;
  private readonly w1Len: number;
  private minW1: number;

  constructor(n: number) {
    const w0Len = (n + 31) >>> 5;
    this.w1Len = (w0Len + 31) >>> 5;
    this.w0 = new Uint32Array(w0Len);
    this.w1 = new Uint32Array(this.w1Len);
    this.minW1 = this.w1Len;
  }

  add(i: number): void {
    const i0 = i >>> 5;
    const prev = this.w0[i0];
    this.w0[i0] = prev | (1 << (i & 31));
    if (prev === 0) {
      const i1 = i0 >>> 5;
      this.w1[i1] |= 1 << (i0 & 31);
      if (i1 < this.minW1) this.minW1 = i1;
    }
  }

  del(i: number): void {
    const i0 = i >>> 5;
    const next = this.w0[i0] & ~(1 << (i & 31));
    this.w0[i0] = next;
    if (next === 0) this.w1[i0 >>> 5] &= ~(1 << (i0 & 31));
  }

  min(): number {
    while (this.minW1 < this.w1Len && this.w1[this.minW1] === 0) this.minW1++;
    if (this.minW1 >= this.w1Len) return -1;
    const m1 = this.w1[this.minW1];
    const i0 = (this.minW1 << 5) | (31 - Math.clz32((m1 & -m1) >>> 0));
    const m0 = this.w0[i0];
    return (i0 << 5) | (31 - Math.clz32((m0 & -m0) >>> 0));
  }
}

function clampCell(coord: number, min: number, invSpan: number, dim: number): number {
  const c = Math.floor((coord - min) * invSpan);
  return c < 0 ? 0 : c >= dim ? dim - 1 : c;
}

/**
 * Exact-order ear-clipping implementation for rings of any size `n >= 3`.
 * Exported package-internally so tests can exercise it across small rings too.
 */
export function earClipExact(ring: ReadonlyArray<Pt>): number[][] {
  const n = ring.length;
  if (n < 3) return [];

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let allFinite = true, maxAbs = 0, area2 = 0;

  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[i + 1 < n ? i + 1 : 0];
    const ax = a.x, az = a.z;
    if (ax < minX) minX = ax;
    if (ax > maxX) maxX = ax;
    if (az < minZ) minZ = az;
    if (az > maxZ) maxZ = az;
    if (!Number.isFinite(ax) || !Number.isFinite(az)) {
      allFinite = false;
    } else {
      const aax = ax < 0 ? -ax : ax;
      const aaz = az < 0 ? -az : az;
      if (aax > maxAbs) maxAbs = aax;
      if (aaz > maxAbs) maxAbs = aaz;
    }
    area2 += ax * b.z - b.x * az;
  }

  const spanX = maxX - minX, spanZ = maxZ - minZ;
  const extent = spanX > spanZ ? spanX : spanZ;
  const scale = Number.isFinite(extent) && extent > 0 ? extent : 1;
  const tol = FILL_REL_EPS * scale;
  const aabbSafe = allFinite && maxAbs <= AABB_MAX_ABS && scale >= AABB_MIN_SPAN;
  const aabbPad = AABB_PAD_REL * scale;

  const ccw = area2 > 0;
  const ringIdx = new Int32Array(n);
  const xs = new Float64Array(n);
  const zs = new Float64Array(n);
  const prev = new Int32Array(n);
  const next = new Int32Array(n);

  for (let pos = 0; pos < n; pos++) {
    const ri = ccw ? pos : n - 1 - pos;
    ringIdx[pos] = ri;
    xs[pos] = ring[ri].x;
    zs[pos] = ring[ri].z;
    prev[pos] = pos === 0 ? n - 1 : pos - 1;
    next[pos] = pos + 1 === n ? 0 : pos + 1;
  }

  const reflexList = new Int32Array(n);
  const reflexPos = new Int32Array(n).fill(-1);
  let reflexCount = 0;

  const waitHead = new Int32Array(n).fill(-1);
  const waitPrev = new Int32Array(n).fill(-1);
  const waitNext = new Int32Array(n).fill(-1);
  const blockedBy = new Int32Array(n).fill(-1);

  const cand = new MinBitset(n);
  const zero = new MinBitset(n);

  for (let v = 0; v < n; v++) {
    const p = prev[v], nx = next[v];
    const o = orientCoords(xs[p], zs[p], xs[v], zs[v], xs[nx], zs[nx]);
    if (o > 0) {
      cand.add(v);
    } else {
      reflexPos[v] = reflexCount;
      reflexList[reflexCount++] = v;
      if (o === 0) zero.add(v);
    }
  }

  const useGrid =
    aabbSafe && reflexCount >= GRID_MIN_REFLEX && spanX >= AABB_MIN_SPAN && spanZ >= AABB_MIN_SPAN;
  const gridDim = useGrid
    ? Math.min(GRID_MAX_DIM, Math.max(4, Math.floor(Math.sqrt(reflexCount))))
    : 0;
  const invSpanX = useGrid ? gridDim / spanX : 0;
  const invSpanZ = useGrid ? gridDim / spanZ : 0;
  const cellHead = useGrid ? new Int32Array(gridDim * gridDim).fill(-1) : null;
  const cellPrev = useGrid ? new Int32Array(n).fill(-1) : null;
  const cellNext = useGrid ? new Int32Array(n).fill(-1) : null;
  const cellOf = useGrid ? new Int32Array(n).fill(-1) : null;

  const insertGrid = (v: number): void => {
    if (!cellHead || !cellPrev || !cellNext || !cellOf) return;
    const cell =
      clampCell(zs[v], minZ, invSpanZ, gridDim) * gridDim +
      clampCell(xs[v], minX, invSpanX, gridDim);
    cellOf[v] = cell;
    const old = cellHead[cell];
    cellPrev[v] = -1;
    cellNext[v] = old;
    if (old !== -1) cellPrev[old] = v;
    cellHead[cell] = v;
  };
  if (cellHead) {
    for (let r = 0; r < reflexCount; r++) insertGrid(reflexList[r]);
  }

  const addReflex = (v: number): void => {
    if (reflexPos[v] !== -1) return;
    reflexPos[v] = reflexCount;
    reflexList[reflexCount++] = v;
    if (cellHead) insertGrid(v);
  };

  const removeReflex = (v: number): void => {
    const rp = reflexPos[v];
    if (rp === -1) return;
    const last = reflexList[--reflexCount];
    if (rp !== reflexCount) {
      reflexList[rp] = last;
      reflexPos[last] = rp;
    }
    reflexPos[v] = -1;
    if (cellHead && cellPrev && cellNext && cellOf) {
      const cell = cellOf[v];
      if (cell !== -1) {
        const cp = cellPrev[v], cn = cellNext[v];
        if (cp !== -1) cellNext[cp] = cn;
        else cellHead[cell] = cn;
        if (cn !== -1) cellPrev[cn] = cp;
        cellPrev[v] = cellNext[v] = cellOf[v] = -1;
      }
    }
  };

  const attachWait = (v: number, u: number): void => {
    const oldHead = waitHead[u];
    blockedBy[v] = u;
    waitPrev[v] = -1;
    waitNext[v] = oldHead;
    if (oldHead !== -1) waitPrev[oldHead] = v;
    waitHead[u] = v;
  };

  const detachWait = (v: number): void => {
    const u = blockedBy[v];
    if (u === -1) return;
    const wp = waitPrev[v], wn = waitNext[v];
    if (wp !== -1) waitNext[wp] = wn;
    else waitHead[u] = wn;
    if (wn !== -1) waitPrev[wn] = wp;
    waitPrev[v] = waitNext[v] = blockedBy[v] = -1;
  };

  const wakeWaitlist = (u: number): void => {
    let w = waitHead[u];
    waitHead[u] = -1;
    while (w !== -1) {
      const wn = waitNext[w];
      waitPrev[w] = waitNext[w] = blockedBy[w] = -1;
      cand.add(w);
      w = wn;
    }
  };

  const isBlocker = (
    u: number, ax: number, az: number, bx: number, bz: number, cx: number, cz: number,
  ): boolean => {
    const px = xs[u], pz = zs[u];
    if (
      (Math.abs(px - ax) <= tol && Math.abs(pz - az) <= tol) ||
      (Math.abs(px - bx) <= tol && Math.abs(pz - bz) <= tol) ||
      (Math.abs(px - cx) <= tol && Math.abs(pz - cz) <= tol)
    ) {
      return false;
    }
    return pointInTriangleCoords(px, pz, ax, az, bx, bz, cx, cz);
  };

  const findBlocker = (ib: number): number => {
    if (reflexCount === 0) return -1;
    const ia = prev[ib], ic = next[ib];
    const ax = xs[ia], az = zs[ia], bx = xs[ib], bz = zs[ib], cx = xs[ic], cz = zs[ic];
    const tMinX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
    const tMaxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
    const tMinZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
    const tMaxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
    // The exact test allows FILL_REL_EPS of slack on each side, so it can accept
    // a point outside the triangle, and the thinner the ear the further out: at
    // most 4 * FILL_REL_EPS * side / thinness. Pad the box by that much, and
    // test every reflex vertex when the ear is too thin for a box to help.
    const side = tMaxX - tMinX + (tMaxZ - tMinZ);
    const thinness = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) / (side * side);
    const sliverPad = (5 * FILL_REL_EPS * side) / thinness;
    const useAabb = aabbSafe && tMaxX - tMinX >= AABB_MIN_SPAN && tMaxZ - tMinZ >= AABB_MIN_SPAN
      && sliverPad <= side;
    const pad = sliverPad > aabbPad ? sliverPad : aabbPad;
    const loX = tMinX - pad, hiX = tMaxX + pad;
    const loZ = tMinZ - pad, hiZ = tMaxZ + pad;

    if (useAabb && cellHead && cellNext) {
      const gx0 = clampCell(loX, minX, invSpanX, gridDim);
      const gx1 = clampCell(hiX, minX, invSpanX, gridDim);
      const gz0 = clampCell(loZ, minZ, invSpanZ, gridDim);
      const gz1 = clampCell(hiZ, minZ, invSpanZ, gridDim);
      if ((gx1 - gx0 + 1) * (gz1 - gz0 + 1) <= reflexCount >>> 1) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const row = gz * gridDim;
          for (let gx = gx0; gx <= gx1; gx++) {
            for (let u = cellHead[row + gx]; u !== -1; u = cellNext[u]) {
              if (u === ia || u === ib || u === ic) continue;
              const px = xs[u], pz = zs[u];
              if (px < loX || px > hiX || pz < loZ || pz > hiZ) continue;
              if (isBlocker(u, ax, az, bx, bz, cx, cz)) return u;
            }
          }
        }
        return -1;
      }
    }

    for (let r = 0; r < reflexCount; r++) {
      const u = reflexList[r];
      if (u === ia || u === ib || u === ic) continue;
      if (useAabb) {
        const px = xs[u], pz = zs[u];
        if (px < loX || px > hiX || pz < loZ || pz > hiZ) continue;
      }
      if (isBlocker(u, ax, az, bx, bz, cx, cz)) return u;
    }
    return -1;
  };

  const reclassifyNeighbour = (v: number): void => {
    const vp = prev[v], vn = next[v];
    const o = orientCoords(xs[vp], zs[vp], xs[v], zs[v], xs[vn], zs[vn]);
    if (o === 0) zero.add(v);
    else zero.del(v);
    if (o > 0) {
      if (reflexPos[v] !== -1) {
        removeReflex(v);
        wakeWaitlist(v);
      }
      cand.add(v);
    } else {
      addReflex(v);
      cand.del(v);
    }
  };

  let head = 0, remaining = n, safety = n * n;
  const triangles: number[][] = [];

  const removeVertex = (x: number): void => {
    const p = prev[x], q = next[x];
    next[p] = q;
    prev[q] = p;
    if (x === head) head = q;
    remaining--;
    detachWait(x);
    detachWait(p);
    detachWait(q);
    cand.del(x);
    zero.del(x);
    if (reflexPos[x] !== -1) {
      removeReflex(x);
      wakeWaitlist(x);
    }
    reclassifyNeighbour(p);
    reclassifyNeighbour(q);
  };

  while (remaining > 3 && safety-- > 0) {
    let clipped = false;
    while (true) {
      const v = cand.min();
      if (v === -1) break;
      const blocker = findBlocker(v);
      if (blocker === -1) {
        triangles.push([ringIdx[prev[v]], ringIdx[v], ringIdx[next[v]]]);
        removeVertex(v);
        clipped = true;
        break;
      }
      cand.del(v);
      attachWait(v, blocker);
    }
    if (clipped) continue;
    const deg = zero.min();
    if (deg === -1) break;
    removeVertex(deg);
  }

  if (remaining === 3) {
    const a = head, b = next[a], c = next[b];
    triangles.push([ringIdx[a], ringIdx[b], ringIdx[c]]);
  }
  return triangles;
}
