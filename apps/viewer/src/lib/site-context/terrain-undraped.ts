/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The way back from a draped image to the terrain (#14919).
 *
 * A terrain comes with texture coordinates over its own site. An image replaces them by its own, and
 * the next image is worked out from the terrain's again. The way between the two hangs on the
 * reference to the image, which goes along through cuts, alignments and copies of a mesh.
 */

import type { MeshData } from '@ifc-lite/geometry';

type TextureRef = NonNullable<MeshData['textureRef']>;
type MapUvs = (uvs: Float32Array) => Float32Array;

interface Undraped {
  /** The colour before the image. */
  color: MeshData['color'];
  /** Between the coordinates in the image and those of the terrain. None: they do not follow from each other. */
  uvs?: { toTerrain: MapUvs; toImage: MapUvs };
  /** The image was made to reach all the ground it is on, unlike an image file, which ends where it ends. */
  reachesAll?: true;
}

const undrapedBy = new WeakMap<TextureRef, Undraped>();

export function rememberUndraped(textureRef: TextureRef, undraped: Undraped): void {
  undrapedBy.set(textureRef, undraped);
}

/** `mesh` in one colour, without its image and with the texture coordinates of the terrain. */
export function stripTexture(mesh: MeshData, color: [number, number, number, number]): MeshData {
  const { textureRef, textureBitmap: _bitmap, texture: _texture, ...plain } = mesh;
  const undraped = textureRef && undrapedBy.get(textureRef);
  if (!undraped || !mesh.uvs) return { ...plain, color };
  const { uvs: image, ...rest } = plain;
  return { ...rest, color, ...(undraped.uvs && image ? { uvs: undraped.uvs.toTerrain(image) } : {}) };
}

/** `mesh` as it was before its image. A mesh without one is returned as it is; null when that is not known. */
export function undrapedMesh(mesh: MeshData): MeshData | null {
  if (!mesh.textureRef) return mesh;
  const undraped = undrapedBy.get(mesh.textureRef);
  return undraped ? stripTexture(mesh, undraped.color) : null;
}

/** Texture coordinates that were for `from`, for `to`: an image, or the terrain itself. Null when the way is not known. */
export function uvsFor(uvs: Float32Array, from: TextureRef | undefined, to: TextureRef | undefined): Float32Array | null {
  if (from === to) return uvs;
  const back = from && undrapedBy.get(from)?.uvs, on = to && undrapedBy.get(to)?.uvs;
  if ((from && !back) || (to && !on)) return null;
  const terrain = back ? back.toTerrain(uvs) : uvs;
  return on ? on.toImage(terrain) : terrain;
}

/** Whether the image of `mesh` was made to reach all of its ground, and does not. */
export function imageEndsShort(mesh: MeshData): boolean {
  return Boolean(mesh.uvs && mesh.textureRef && undrapedBy.get(mesh.textureRef)?.reachesAll && !liesInImage(mesh.uvs, mesh));
}

/** Whether all of `uvs` lie in the image of `shown`. Its outermost texel is a border in the colour of the ground. */
export function liesInImage(uvs: Float32Array, shown: MeshData): boolean {
  const size = shown.textureBitmap ?? shown.texture;
  const edge = [size?.width, size?.height].map((texels) => (texels ? 0.5 / texels : 0));
  return uvs.every((value, i) => value >= edge[i % 2]! && value <= 1 - edge[i % 2]!);
}

/** `ground` with the image of `shown` at `uvs`. Without the image it has its own colour again, not that of `shown`. */
export function withImageOf(shown: MeshData, ground: MeshData, uvs: Float32Array): MeshData {
  const { textureRef, textureBitmap, texture, color } = shown;
  const undraped = textureRef && undrapedBy.get(textureRef);
  const ref = undraped ? { ...textureRef } : textureRef;
  if (ref && undraped) undrapedBy.set(ref, { ...undraped, color: ground.color });
  return { ...ground, uvs, color, textureRef: ref, ...(textureBitmap ? { textureBitmap } : {}), ...(texture ? { texture } : {}) };
}

type Plane = (x: number, z: number) => number;

/** The plane `value = a·x + b·z + c` through all samples, or null when one is further off than `tolerance`. */
export function fitPlane(xs: Float64Array, zs: Float64Array, values: Float64Array, tolerance: number): (Plane & { a: number; b: number }) | null {
  const n = xs.length;
  if (n < 3) return null;
  let mx = 0, mz = 0, mv = 0;
  for (let i = 0; i < n; i += 1) { mx += xs[i]! / n; mz += zs[i]! / n; mv += values[i]! / n; }
  let xx = 0, xz = 0, zz = 0, xv = 0, zv = 0;
  for (let i = 0; i < n; i += 1) {
    const x = xs[i]! - mx, z = zs[i]! - mz, v = values[i]! - mv;
    xx += x * x; xz += x * z; zz += z * z; xv += x * v; zv += z * v;
  }
  const det = xx * zz - xz * xz;
  if (!(det > 1e-9 * (xx + zz) ** 2)) return null; // Points on one line do not say how the ground lies.
  const a = (xv * zz - zv * xz) / det, b = (zv * xx - xv * xz) / det;
  const at = (x: number, z: number) => a * (x - mx) + b * (z - mz) + mv;
  for (let i = 0; i < n; i += 1) if (!(Math.abs(at(xs[i]!, zs[i]!) - values[i]!) <= tolerance)) return null;
  return Object.assign(at, { a, b });
}

/** Terrain coordinates further off than this do not follow from the image: 6 cm on a site of 600 m. */
const TOLERANCE = 1e-4;

/**
 * The way between an image that was placed point by point and the terrain, from all points of the
 * draped ground. An image always is a plain stretch and turn of the ground (`drapeProjection`
 * refuses others), so there is none only when the terrain's own coordinates are not.
 */
export function fitUvs(points: ReadonlyArray<{ image: Float32Array; terrain: Float32Array }>): Undraped['uvs'] {
  const component = (of: 'image' | 'terrain', k: number) => {
    const out = new Float64Array(points.reduce((n, point) => n + point[of].length / 2, 0));
    let at = 0;
    for (const point of points) for (let i = k; i < point[of].length; i += 2) out[at++] = point[of][i]!;
    return out;
  };
  const [u, v, s, t] = [component('image', 0), component('image', 1), component('terrain', 0), component('terrain', 1)];
  const toS = fitPlane(u, v, s, TOLERANCE), toT = fitPlane(u, v, t, TOLERANCE);
  const det = toS && toT ? toS.a * toT.b - toS.b * toT.a : 0;
  if (!toS || !toT || !det) return undefined;
  return wayBetween(toS, toT, det);
}

/** Apart from `fitUvs`, so that the way, which lives as long as the image, does not hold on to the points. */
function wayBetween(toS: Plane & { a: number; b: number }, toT: Plane & { a: number; b: number }, det: number): Undraped['uvs'] {
  const [s0, t0] = [toS(0, 0), toT(0, 0)];
  const map = (to: (a: number, b: number) => [number, number]): MapUvs => (uvs) => {
    const out = new Float32Array(uvs.length);
    for (let i = 0; i < uvs.length; i += 2) out.set(to(uvs[i]!, uvs[i + 1]!), i);
    return out;
  };
  return {
    toTerrain: map((a, b) => [toS(a, b), toT(a, b)]),
    toImage: map((a, b) => [(toT.b * (a - s0) - toS.b * (b - t0)) / det, (toS.a * (b - t0) - toT.a * (a - s0)) / det]),
  };
}
