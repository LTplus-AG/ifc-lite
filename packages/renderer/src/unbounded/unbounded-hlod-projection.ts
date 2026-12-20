/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Conservative RTE screen-space projection and resident occlusion helpers for
 * multi-level octree HLOD cut selection (#13627).
 */

/** Conservative float32 relative rounding factor (8 * 2^-24 ≈ 4.77e-7) for f32 divide & depth32float ties. */
const F32_REL_ERR = 8 * 5.960464477539063e-8;
/** Minimum absolute floor for near-zero float32 clip/NDC XY intervals. */
const F32_ABS_FLOOR = 1e-12;
/** 24-bit UNORM depth-buffer quantization margin (2 / (2^24 - 1) ≈ 1.19e-7 per side) for depth24plus(-stencil8). */
const DEPTH24_QUANT_PAD = 2 / 16_777_215;
/**
 * Conservative float32 4-term inner-product error factor (16 * 2^-24 = 2^-20 ≈ 9.54e-7).
 * Exceeds the IEEE-754 binary32 Higham bound (gamma_4 ≈ 2.38e-7) by 4x, covering GPU
 * f32 multiply/add cancellation and FMA reordering in `rteViewProj * vec4<f32>(eyePos, 1.0)`.
 */
const F32_DOT_ERR = 16 * 5.960464477539063e-8;

export interface HlodBoundsBox {
  readonly boundsMin: readonly [number, number, number];
  readonly boundsMax: readonly [number, number, number];
  readonly hlodBoundsMin?: readonly [number, number, number];
  readonly hlodBoundsMax?: readonly [number, number, number];
  readonly originYup?: readonly [number, number, number];
}

export interface HlodCameraView {
  readonly eye: readonly [number, number, number];
  readonly fovYRadians: number;
  readonly viewportWidth?: number;
  readonly viewportHeight: number;
  readonly ortho?: boolean;
  readonly orthoHalfHeight?: number;
  /** True when a clip box or section plane is active (disables coarse color collapse so interior leaves are not clipped away). */
  readonly clipActive?: boolean;
  /** Column-major RTE view-projection matrix (`pos - eye -> clip`, WebGPU reverse-Z). */
  readonly viewProj?: ArrayLike<number> | null;
}

export interface ProjectedAabb {
  /** 'visible': all 8 corners behind near plane; 'straddles': crosses near plane; 'clipped': entirely clipped by near plane. */
  status: 'visible' | 'straddles' | 'clipped';
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface CachedHlodCamera {
  readonly eye: [number, number, number];
  readonly fovYRadians: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly ortho: boolean;
  readonly orthoHalfHeight: number;
  readonly clipActive: boolean;
  readonly viewProj: Float64Array | null;
}

export function hasValidViewProj(vp: ArrayLike<number> | null | undefined): vp is ArrayLike<number> {
  if (!vp || vp.length < 16) return false;
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(vp[i]!)) return false;
  }
  return true;
}

export function cloneCameraView(cam: HlodCameraView | null): CachedHlodCamera | null {
  if (!cam) return null;
  let vp: Float64Array | null = null;
  if (hasValidViewProj(cam.viewProj)) {
    vp = new Float64Array(16);
    for (let i = 0; i < 16; i++) vp[i] = cam.viewProj[i]!;
  }
  return {
    eye: [cam.eye[0], cam.eye[1], cam.eye[2]],
    fovYRadians: cam.fovYRadians,
    viewportWidth: cam.viewportWidth ?? cam.viewportHeight,
    viewportHeight: cam.viewportHeight,
    ortho: Boolean(cam.ortho),
    orthoHalfHeight: cam.orthoHalfHeight ?? 0,
    clipActive: Boolean(cam.clipActive),
    viewProj: vp,
  };
}

export function sameCameraView(prev: CachedHlodCamera | null, next: HlodCameraView | null): boolean {
  if (prev === null && next === null) return true;
  if (!prev || !next) return false;
  if (
    prev.eye[0] !== next.eye[0] || prev.eye[1] !== next.eye[1] || prev.eye[2] !== next.eye[2]
    || prev.fovYRadians !== next.fovYRadians
    || prev.viewportWidth !== (next.viewportWidth ?? next.viewportHeight)
    || prev.viewportHeight !== next.viewportHeight
    || prev.ortho !== Boolean(next.ortho)
    || prev.orthoHalfHeight !== (next.orthoHalfHeight ?? 0)
    || prev.clipActive !== Boolean(next.clipActive)
  ) return false;
  const nextVp = hasValidViewProj(next.viewProj) ? next.viewProj : null;
  if ((prev.viewProj === null) !== (nextVp === null)) return false;
  if (prev.viewProj && nextVp) {
    for (let i = 0; i < 16; i++) {
      if (prev.viewProj[i] !== nextVp[i]) return false;
    }
  }
  return true;
}

/** Lower/upper bounds across all WGSL f32 reassociations of `(local + dHi) + dLo` and exact sum. */
function rteMin(local: number, dHi: number, dLo: number): number {
  const exact = local + dHi + dLo;
  return Math.min(Math.fround(Math.fround(local + dHi) + dLo), Math.fround(local + Math.fround(dHi + dLo)), Math.fround(Math.fround(local + dLo) + dHi), Math.fround(exact), exact);
}
function rteMax(local: number, dHi: number, dLo: number): number {
  const exact = local + dHi + dLo;
  return Math.max(Math.fround(Math.fround(local + dHi) + dLo), Math.fround(local + Math.fround(dHi + dLo)), Math.fround(Math.fround(local + dLo) + dHi), Math.fround(exact), exact);
}

/**
 * Project a world-space AABB through a column-major RTE WebGPU reverse-Z
 * view-projection matrix (`near -> ndcZ = 1`, `far -> ndcZ = 0`).
 * When `origin` is provided, encloses the GPU's origin-relative f32 vertex
 * packing + all valid WGSL reassociations of `(worldPos + dHi) + dLo`
 * (`unbounded-shaders.ts:231–232`) before projection.
 * Writes into `out` to avoid per-node allocations.
 */
export function projectRteAabb(
  m: ArrayLike<number>,
  ex: number, ey: number, ez: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  out: ProjectedAabb,
  origin?: readonly [number, number, number],
): ProjectedAabb {
  const m0 = Math.fround(m[0]!), m1 = Math.fround(m[1]!), m2 = Math.fround(m[2]!), m3 = Math.fround(m[3]!);
  const m4 = Math.fround(m[4]!), m5 = Math.fround(m[5]!), m6 = Math.fround(m[6]!), m7 = Math.fround(m[7]!);
  const m8 = Math.fround(m[8]!), m9 = Math.fround(m[9]!), m10 = Math.fround(m[10]!), m11 = Math.fround(m[11]!);
  const m12 = Math.fround(m[12]!), m13 = Math.fround(m[13]!), m14 = Math.fround(m[14]!), m15 = Math.fround(m[15]!);
  let x0: number, x1: number, y0: number, y1: number, z0: number, z1: number;
  if (origin) {
    const [ox, oy, oz] = origin;
    const dHiX = Math.fround(ox - ex), dLoX = Math.fround((ox - ex) - dHiX);
    const dHiY = Math.fround(oy - ey), dLoY = Math.fround((oy - ey) - dHiY);
    const dHiZ = Math.fround(oz - ez), dLoZ = Math.fround((oz - ez) - dHiZ);
    x0 = rteMin(Math.fround(minX - ox), dHiX, dLoX);
    x1 = rteMax(Math.fround(maxX - ox), dHiX, dLoX);
    y0 = rteMin(Math.fround(minY - oy), dHiY, dLoY);
    y1 = rteMax(Math.fround(maxY - oy), dHiY, dLoY);
    z0 = rteMin(Math.fround(minZ - oz), dHiZ, dLoZ);
    z1 = rteMax(Math.fround(maxZ - oz), dHiZ, dLoZ);
  } else {
    x0 = minX - ex; x1 = maxX - ex;
    y0 = minY - ey; y1 = maxY - ey;
    z0 = minZ - ez; z1 = maxZ - ez;
  }

  let inNearCount = 0;
  let nearUncertain = false;
  let pMinX = Infinity, pMaxX = -Infinity;
  let pMinY = Infinity, pMaxY = -Infinity;
  let pMinZ = Infinity, pMaxZ = -Infinity;

  for (let c = 0; c < 8; c++) {
    const dx = (c & 1) ? x1 : x0;
    const dy = (c & 2) ? y1 : y0;
    const dz = (c & 4) ? z1 : z0;
    const cw = m3 * dx + m7 * dy + m11 * dz + m15;
    const errW = F32_DOT_ERR * (Math.abs(m3 * dx) + Math.abs(m7 * dy) + Math.abs(m11 * dz) + Math.abs(m15));
    const cwLo = cw - errW;
    const cwHi = cw + errW;
    if (cwHi < -1e-6) continue;
    if (cwLo <= 1e-6) {
      nearUncertain = true;
      continue;
    }
    const cz = m2 * dx + m6 * dy + m10 * dz + m14;
    const errZ = F32_DOT_ERR * (Math.abs(m2 * dx) + Math.abs(m6 * dy) + Math.abs(m10 * dz) + Math.abs(m14));
    const nearTol = errZ + errW + F32_REL_ERR * Math.max(1, cwHi);
    if (Math.abs(cz - cw) <= nearTol) nearUncertain = true;
    if (cz <= cw + nearTol) {
      inNearCount++;
      const cx = m0 * dx + m4 * dy + m8 * dz + m12;
      const cy = m1 * dx + m5 * dy + m9 * dz + m13;
      const errX = F32_DOT_ERR * (Math.abs(m0 * dx) + Math.abs(m4 * dy) + Math.abs(m8 * dz) + Math.abs(m12));
      const errY = F32_DOT_ERR * (Math.abs(m1 * dx) + Math.abs(m5 * dy) + Math.abs(m9 * dz) + Math.abs(m13));
      const cxLo = cx - errX, cxHi = cx + errX;
      const cyLo = cy - errY, cyHi = cy + errY;
      const czLo = cz - errZ, czHi = cz + errZ;
      const invWLo = 1 / cwHi;
      const invWHi = 1 / cwLo;
      const nxRawLo = cxLo >= 0 ? cxLo * invWLo : cxLo * invWHi;
      const nxRawHi = cxHi >= 0 ? cxHi * invWHi : cxHi * invWLo;
      const nyRawLo = cyLo >= 0 ? cyLo * invWLo : cyLo * invWHi;
      const nyRawHi = cyHi >= 0 ? cyHi * invWHi : cyHi * invWLo;
      const nzRawLo = czLo >= 0 ? czLo * invWLo : czLo * invWHi;
      const nzRawHi = czHi >= 0 ? czHi * invWHi : czHi * invWLo;
      const nxPad = F32_REL_ERR * Math.max(Math.abs(nxRawLo), Math.abs(nxRawHi)) + F32_ABS_FLOOR;
      const nyPad = F32_REL_ERR * Math.max(Math.abs(nyRawLo), Math.abs(nyRawHi)) + F32_ABS_FLOOR;
      const nzPad = F32_REL_ERR * Math.max(Math.abs(nzRawLo), Math.abs(nzRawHi)) + DEPTH24_QUANT_PAD;
      const nxLo = nxRawLo - nxPad, nxHi = nxRawHi + nxPad;
      const nyLo = nyRawLo - nyPad, nyHi = nyRawHi + nyPad;
      const nzLo = nzRawLo - nzPad, nzHi = nzRawHi + nzPad;
      if (
        !Number.isFinite(nxLo) || !Number.isFinite(nxHi)
        || !Number.isFinite(nyLo) || !Number.isFinite(nyHi)
        || !Number.isFinite(nzLo) || !Number.isFinite(nzHi)
      ) {
        nearUncertain = true;
        continue;
      }
      if (nxLo < pMinX) pMinX = nxLo; if (nxHi > pMaxX) pMaxX = nxHi;
      if (nyLo < pMinY) pMinY = nyLo; if (nyHi > pMaxY) pMaxY = nyHi;
      if (nzLo < pMinZ) pMinZ = nzLo; if (nzHi > pMaxZ) pMaxZ = nzHi;
    }
  }

  out.minX = pMinX; out.maxX = pMaxX;
  out.minY = pMinY; out.maxY = pMaxY;
  out.minZ = pMinZ; out.maxZ = pMaxZ;
  out.status = nearUncertain ? 'straddles' : (inNearCount === 8 ? 'visible' : (inNearCount === 0 ? 'clipped' : 'straddles'));
  return out;
}

export function isProjectedOffScreen(p: ProjectedAabb): boolean {
  return p.status === 'clipped'
    || (p.status === 'visible' && (
      p.maxX < -1 || p.minX > 1
      || p.maxY < -1 || p.minY > 1
      || p.maxZ < 0
    ));
}

/**
 * Conservatively expand a tile's world-space AABB for an instanced group,
 * enclosing GPU f32 FMA/dot-product rounding in `dot(row_k.xyz, pos) + row_k.w`
 * (`unbounded-shaders.ts:178–182`) relative to separate CPU/Rust f32 bounds.
 */
export function expandBoundsForInstancedGroup(
  boundsMin: [number, number, number],
  boundsMax: [number, number, number],
  originYup: readonly [number, number, number],
  protoLocalBounds: readonly [number, number, number, number, number, number],
  instanceBytes: Uint8Array,
  instanceCount: number,
  instanceStride: number,
): void {
  const [lx0, ly0, lz0, lx1, ly1, lz1] = protoLocalBounds;
  if (
    !Number.isFinite(lx0) || !Number.isFinite(ly0) || !Number.isFinite(lz0)
    || !Number.isFinite(lx1) || !Number.isFinite(ly1) || !Number.isFinite(lz1)
    || lx0 > lx1 || ly0 > ly1 || lz0 > lz1
  ) return;
  const maxAbsX = Math.max(Math.abs(lx0), Math.abs(lx1));
  const maxAbsY = Math.max(Math.abs(ly0), Math.abs(ly1));
  const maxAbsZ = Math.max(Math.abs(lz0), Math.abs(lz1));
  const dv = new DataView(instanceBytes.buffer, instanceBytes.byteOffset, instanceBytes.byteLength);
  for (let i = 0; i < instanceCount; i++) {
    const base = i * instanceStride;
    for (let axis = 0; axis < 3; axis++) {
      const rowOff = base + axis * 16;
      const r0 = dv.getFloat32(rowOff, true);
      const r1 = dv.getFloat32(rowOff + 4, true);
      const r2 = dv.getFloat32(rowOff + 8, true);
      const r3 = dv.getFloat32(rowOff + 12, true);
      if (!Number.isFinite(r0) || !Number.isFinite(r1) || !Number.isFinite(r2) || !Number.isFinite(r3)) continue;
      const p0a = r0 * lx0, p0b = r0 * lx1;
      const p1a = r1 * ly0, p1b = r1 * ly1;
      const p2a = r2 * lz0, p2b = r2 * lz1;
      const lo = Math.min(p0a, p0b) + Math.min(p1a, p1b) + Math.min(p2a, p2b) + r3;
      const hi = Math.max(p0a, p0b) + Math.max(p1a, p1b) + Math.max(p2a, p2b) + r3;
      const err = F32_DOT_ERR * (Math.abs(r0) * maxAbsX + Math.abs(r1) * maxAbsY + Math.abs(r2) * maxAbsZ + Math.abs(r3))
        + F32_REL_ERR * Math.max(Math.abs(lo), Math.abs(hi)) + F32_ABS_FLOOR;
      const wLo = originYup[axis]! + (lo - err);
      const wHi = originYup[axis]! + (hi + err);
      if (wLo < boundsMin[axis]!) boundsMin[axis] = wLo;
      if (wHi > boundsMax[axis]!) boundsMax[axis] = wHi;
    }
  }
}

/**
 * Reusable 3D AABB and projected screen-space footprint + reverse-Z depth
 * guard for resident tiles, preventing collapsed color proxies from overlapping
 * resident bounds in 3D or hiding pickable resident geometry through gaps along
 * the camera ray.
 */
export class ResidentScreenGuard {
  private readonly worldBoxes: number[] = [];
  private readonly worldOrigins: (readonly [number, number, number] | undefined)[] = [];
  private readonly screenBoxes: number[] = [];
  private readonly scratch: ProjectedAabb = { status: 'clipped', minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  private wMinX = Infinity; private wMinY = Infinity; private wMinZ = Infinity;
  private wMaxX = -Infinity; private wMaxY = -Infinity; private wMaxZ = -Infinity;
  private uMinX = Infinity; private uMaxX = -Infinity;
  private uMinY = Infinity; private uMaxY = -Infinity;
  private uMinZ = Infinity;

  clear(): void {
    this.worldBoxes.length = 0;
    this.worldOrigins.length = 0;
    this.screenBoxes.length = 0;
    this.wMinX = Infinity; this.wMinY = Infinity; this.wMinZ = Infinity;
    this.wMaxX = -Infinity; this.wMaxY = -Infinity; this.wMaxZ = -Infinity;
    this.uMinX = Infinity; this.uMaxX = -Infinity;
    this.uMinY = Infinity; this.uMaxY = -Infinity;
    this.uMinZ = Infinity;
  }

  addWorldBox(
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number,
    origin?: readonly [number, number, number],
  ): void {
    if (
      !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ)
      || !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ)
      || minX > maxX || minY > maxY || minZ > maxZ
    ) return;
    const validOrigin = origin
      && Number.isFinite(origin[0]) && Number.isFinite(origin[1]) && Number.isFinite(origin[2])
      ? origin : undefined;
    const qMinX = validOrigin ? validOrigin[0] + Math.fround(minX - validOrigin[0]) : minX;
    const qMinY = validOrigin ? validOrigin[1] + Math.fround(minY - validOrigin[1]) : minY;
    const qMinZ = validOrigin ? validOrigin[2] + Math.fround(minZ - validOrigin[2]) : minZ;
    const qMaxX = validOrigin ? validOrigin[0] + Math.fround(maxX - validOrigin[0]) : maxX;
    const qMaxY = validOrigin ? validOrigin[1] + Math.fround(maxY - validOrigin[1]) : maxY;
    const qMaxZ = validOrigin ? validOrigin[2] + Math.fround(maxZ - validOrigin[2]) : maxZ;
    this.worldBoxes.push(qMinX, qMinY, qMinZ, qMaxX, qMaxY, qMaxZ);
    this.worldOrigins.push(validOrigin);
    if (qMinX < this.wMinX) this.wMinX = qMinX; if (qMinY < this.wMinY) this.wMinY = qMinY; if (qMinZ < this.wMinZ) this.wMinZ = qMinZ;
    if (qMaxX > this.wMaxX) this.wMaxX = qMaxX; if (qMaxY > this.wMaxY) this.wMaxY = qMaxY; if (qMaxZ > this.wMaxZ) this.wMaxZ = qMaxZ;
  }

  projectAll(vp: ArrayLike<number> | null, ex: number, ey: number, ez: number): void {
    this.screenBoxes.length = 0;
    this.uMinX = Infinity; this.uMaxX = -Infinity;
    this.uMinY = Infinity; this.uMaxY = -Infinity;
    this.uMinZ = Infinity;
    const wb = this.worldBoxes;
    if (!vp || wb.length === 0) return;
    const s = this.scratch;
    for (let i = 0, oi = 0; i < wb.length; i += 6, oi++) {
      projectRteAabb(vp, ex, ey, ez, wb[i]!, wb[i + 1]!, wb[i + 2]!, wb[i + 3]!, wb[i + 4]!, wb[i + 5]!, s, this.worldOrigins[oi]);
      if (isProjectedOffScreen(s)) continue;
      const rMinX = s.status === 'straddles' ? -1 : Math.max(-1, s.minX);
      const rMaxX = s.status === 'straddles' ? 1 : Math.min(1, s.maxX);
      const rMinY = s.status === 'straddles' ? -1 : Math.max(-1, s.minY);
      const rMaxY = s.status === 'straddles' ? 1 : Math.min(1, s.maxY);
      const rMinZ = Number.isFinite(s.minZ) ? Math.max(0, s.minZ) : 0;
      this.screenBoxes.push(rMinX, rMaxX, rMinY, rMaxY, rMinZ);
      if (rMinX < this.uMinX) this.uMinX = rMinX; if (rMaxX > this.uMaxX) this.uMaxX = rMaxX;
      if (rMinY < this.uMinY) this.uMinY = rMinY; if (rMaxY > this.uMaxY) this.uMaxY = rMaxY;
      if (rMinZ < this.uMinZ) this.uMinZ = rMinZ;
    }
  }

  overlaps3D(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
    const wb = this.worldBoxes;
    if (wb.length === 0 || maxX < this.wMinX || minX > this.wMaxX || maxY < this.wMinY || minY > this.wMaxY || maxZ < this.wMinZ || minZ > this.wMaxZ) {
      return false;
    }
    for (let i = 0; i < wb.length; i += 6) {
      if (
        minX <= wb[i + 3]! && maxX >= wb[i]!
        && minY <= wb[i + 4]! && maxY >= wb[i + 1]!
        && minZ <= wb[i + 5]! && maxZ >= wb[i + 2]!
      ) return true;
    }
    return false;
  }

  couldHideResident(p: ProjectedAabb): boolean {
    const b = this.screenBoxes;
    if (b.length === 0 || p.maxX < this.uMinX || p.minX > this.uMaxX || p.maxY < this.uMinY || p.minY > this.uMaxY || p.maxZ < this.uMinZ) {
      return false;
    }
    for (let i = 0; i < b.length; i += 5) {
      if (
        p.minX <= b[i + 1]! && p.maxX >= b[i]!
        && p.minY <= b[i + 3]! && p.maxY >= b[i + 2]!
        && p.maxZ >= b[i + 4]!
      ) return true;
    }
    return false;
  }
}
