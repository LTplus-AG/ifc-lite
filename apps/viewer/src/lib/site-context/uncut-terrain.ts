/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ground of each cut terrain as it was before its first building pad (#14745).
 *
 * A pad cut starts from here instead of from the ground with the holes, so the hole of a pad that
 * moved closes. The terrain can be coloured, draped and aligned again between two cuts. All of
 * these keep the index buffer of a surface, which tells it from other ground, and an alignment
 * shows in the vertices of the last cut, which are compared with today's.
 */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { ContextVisualStyle } from './context-lookdev';
import { registerSiteContextCleanup } from './session-cleanup';
import type { TerrainTriangle } from './terrain-replacement-geometry';
import { stripTexture, terrainInStyle } from './terrain-style';

type Vec3 = [number, number, number];

export interface Pad { marginMetres: number; mask: TerrainTriangle[] }

/** A piece of ground to cut. */
export interface GroundPiece {
  mesh: MeshData;
  /** Its place in the uncut ground. */
  piece: number;
  /** The surface that shows it today; none when a pad covered it whole. */
  shown?: number;
  /** `mesh` is the uncut ground, not ground with holes in it. */
  whole: boolean;
}

interface CutRecord {
  piece: number; whole: boolean; indices: Uint32Array; positions: Float32Array; origin: Vec3;
  uvs?: Float32Array; textureRef?: MeshData['textureRef'];
}

interface KeptTerrain {
  /** With its image only where a pad covered a piece whole: else the image is taken from what is shown. */
  uncut: MeshData[];
  cut: CutRecord[];
  /** The pads in the ground as it is shown, by the model each was cut for. */
  pads: Map<string, Pad>;
  frame: GeometryResult['coordinateInfo'];
  /** From the ground before the alignment to the ground as it is shown. */
  shift: Vec3;
}

const kept = new Map<string, KeptTerrain>();

/** A model left, or all did. A removed building takes its pads out of the record, so the next cut closes them. */
registerSiteContextCleanup('uncut-terrain', (modelId) => {
  if (modelId === undefined) kept.clear();
  else {
    kept.delete(modelId);
    for (const terrain of kept.values()) terrain.pads.delete(modelId);
  }
});

/** The images were switched off: ground that a pad covered whole comes back without the one it had (#14906). */
export function forgetCoveredImages(modelId: string): void {
  const terrain = kept.get(modelId);
  if (terrain) terrain.uncut = terrain.uncut.map((mesh) => (mesh.textureRef ? stripTexture(mesh, mesh.color) : mesh));
}

/** The uncut ground held at the moment, for the account of geometry memory. */
export function* uncutTerrainMeshes(): Generator<readonly MeshData[]> {
  for (const { uncut, cut } of kept.values()) {
    yield uncut;
    yield cut.map(({ indices, positions, uvs }) => ({ expressId: 0, positions, normals: new Float32Array(0), indices, color: [0, 0, 0, 0], ...(uvs ? { uvs } : {}) }));
  }
}

const originOf = (mesh: Pick<MeshData, 'origin'>): Vec3 => [mesh.origin?.[0] ?? 0, mesh.origin?.[1] ?? 0, mesh.origin?.[2] ?? 0];

type Plane = (x: number, z: number) => number;

/** The plane `value = a·x + b·z + c` through all samples, or null when one is further off than `tolerance`. */
function fitPlane(xs: Float64Array, zs: Float64Array, values: Float64Array, tolerance: number): (Plane & { a: number; b: number }) | null {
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

/** One coordinate of all vertices, origin included. */
function coordinates(meshes: ReadonlyArray<Pick<MeshData, 'positions' | 'origin'>>, axis: number): Float64Array {
  const out = new Float64Array(meshes.reduce((n, mesh) => n + mesh.positions.length / 3, 0));
  let at = 0;
  for (const mesh of meshes) {
    const origin = mesh.origin?.[axis] ?? 0;
    for (let i = axis; i < mesh.positions.length; i += 3) out[at++] = mesh.positions[i]! + origin;
  }
  return out;
}

/** Moves uncut pieces to where the terrain is today. */
type Placing = (mesh: MeshData, origin: Vec3) => Pick<MeshData, 'positions' | 'normals' | 'origin'>;

/** How the ground has moved since the last cut, or null when today's vertices are not that ground. */
function placing(cut: readonly CutRecord[], surfaces: readonly MeshData[]): Placing | null {
  if (surfaces.some((mesh, i) => mesh.positions.length !== cut[i]!.positions.length)) return null;
  const shift = surfaces.length ? originOf(surfaces[0]!).map((value, axis) => value - cut[0]!.origin[axis]!) : [0, 0, 0];
  if (surfaces.every((mesh, i) => mesh.positions === cut[i]!.positions
    && originOf(mesh).every((value, axis) => Math.abs(value - cut[i]!.origin[axis]! - shift[axis]!) < 1e-6))) {
    return ({ positions, normals, origin }) => ({
      positions, normals,
      ...(origin || shift.some((value) => value !== 0) ? { origin: originOf({ origin }).map((value, axis) => value + shift[axis]!) as Vec3 } : {}),
    });
  }
  const [xs, ys, zs] = [0, 1, 2].map((axis) => coordinates(cut, axis)) as [Float64Array, Float64Array, Float64Array];
  // Stored values are rounded at their own size, which is centimetres far from the origin.
  let size = 0;
  for (const { positions } of [...cut, ...surfaces]) for (const value of positions) size = Math.max(size, Math.abs(value));
  const tolerance = Math.max(0.002, size * 2 ** -21);
  const x = fitPlane(xs, zs, coordinates(surfaces, 0), tolerance);
  const z = fitPlane(xs, zs, coordinates(surfaces, 2), tolerance);
  // Heights are not scaled by an alignment, only shifted, and by a little more on one side at most.
  const rise = fitPlane(xs, zs, coordinates(surfaces, 1).map((value, i) => value - ys[i]!), tolerance);
  if (!x || !z || !rise || !(x.a * z.b - x.b * z.a > 0)) return null;
  // Pieces can share their vertices.
  const done = new Map<Float32Array, { positions: Float32Array; normals: Float32Array; from: Vec3; origin: Vec3 }>();
  return (mesh, origin) => {
    const from = originOf(mesh);
    let placed = done.get(mesh.positions);
    if (!placed || String([placed.from, placed.origin]) !== String([from, origin])) {
      const positions = new Float32Array(mesh.positions.length);
      const normals = new Float32Array(mesh.normals.length);
      for (let i = 0; i < positions.length; i += 3) {
        const px = mesh.positions[i]! + from[0], pz = mesh.positions[i + 2]! + from[2];
        positions[i] = x(px, pz) - origin[0];
        positions[i + 1] = mesh.positions[i + 1]! + from[1] + rise(px, pz) - origin[1];
        positions[i + 2] = z(px, pz) - origin[2];
        const nx = mesh.normals[i]!, ny = mesh.normals[i + 1]!, nz = mesh.normals[i + 2]!;
        const turned = [
          z.b * nx - (rise.a * z.b - rise.b * z.a) * ny - z.a * nz,
          (x.a * z.b - x.b * z.a) * ny,
          -x.b * nx - (x.a * rise.b - x.b * rise.a) * ny + x.a * nz,
        ];
        const length = Math.hypot(...turned) || 1;
        normals.set(turned.map((value) => value / length), i);
      }
      placed = { positions, normals, from, origin };
      done.set(mesh.positions, placed);
    }
    return { positions: placed.positions, normals: placed.normals, origin };
  };
}

/** Where the image of a surface lies in plan, also beyond the ground it has today. */
function imagePlacing(mesh: MeshData): ((x: number, z: number) => [number, number]) | null {
  if (!mesh.uvs) return null;
  const xs = coordinates([mesh], 0), zs = coordinates([mesh], 2);
  const [u, v] = [0, 1].map((k) => fitPlane(xs, zs, Float64Array.from(xs, (_, i) => mesh.uvs![i * 2 + k]!), 1e-4));
  return u && v ? (x, z) => [u(x, z), v(x, z)] : null;
}

function placeImage(mesh: MeshData, at: (x: number, z: number) => [number, number]): Float32Array {
  const [ox, , oz] = originOf(mesh);
  const uvs = new Float32Array(mesh.positions.length / 3 * 2);
  for (let i = 0; i < uvs.length / 2; i += 1) uvs.set(at(mesh.positions[i * 3]! + ox, mesh.positions[i * 3 + 2]! + oz), i * 2);
  return uvs;
}

/**
 * The look of a piece that a pad covered whole: its own image if the terrain still shows the images
 * it had then (`sameImages`), else one that reaches there, else the colour of the style.
 */
function lookOfCovered(mesh: MeshData, surfaces: readonly MeshData[], style: ContextVisualStyle, sameImages: boolean): MeshData {
  if (mesh.textureRef && sameImages) return mesh;
  for (const other of surfaces) {
    const at = other.textureRef && mesh.uvs ? imagePlacing(other) : null;
    const uvs = at && placeImage(mesh, at);
    if (!uvs?.every((value) => value > -1e-3 && value < 1 + 1e-3)) continue;
    const { textureRef, textureBitmap, texture, color } = other;
    return { ...mesh, uvs, color, textureRef, ...(textureBitmap ? { textureBitmap } : {}), ...(texture ? { texture } : {}) };
  }
  const { color } = terrainInStyle([mesh], style === 'topographic-elevation' ? 'architectural-clay' : style)[0]!;
  return stripTexture(mesh, color);
}

/**
 * The uncut ground of a terrain that shows `surfaces`, in today's place and look, with the pads in
 * it. Null when there was no cut, or when this is other ground than the last cut left: loaded again
 * under the same id, edited, or moved in a way that does not carry over.
 */
export function uncutTerrain(
  modelId: string, surfaces: readonly MeshData[], frame: GeometryResult['coordinateInfo'], style: ContextVisualStyle,
): { uncut: GroundPiece[]; today: GroundPiece[]; pads: ReadonlyMap<string, Pad>; shift: Vec3 } | null {
  const last = kept.get(modelId);
  if (!last || last.cut.length !== surfaces.length || surfaces.some((mesh, i) => mesh.indices !== last.cut[i]!.indices)) return null;
  // With nothing left of the ground, only the frame can tell whether it was moved.
  if (!surfaces.length && frame !== last.frame) return null;
  const place = placing(last.cut, surfaces);
  if (!place) return null;
  const shownBy = new Map(last.cut.map(({ piece }, shown) => [piece, shown]));
  const sameImages = surfaces.every((mesh, i) => mesh.textureRef === last.cut[i]!.textureRef);
  const pieces: GroundPiece[] = [];
  for (const [piece, uncut] of last.uncut.entries()) {
    const shown = shownBy.get(piece);
    if (shown === undefined) {
      const { geometryAabb: _box, ...rest } = uncut;
      const mesh: MeshData = { ...rest, ...place(uncut, surfaces[0] ? originOf(surfaces[0]) : originOf(uncut)) };
      pieces.push({ mesh: lookOfCovered(mesh, surfaces, style, sameImages), piece, whole: true });
      continue;
    }
    const today = surfaces[shown]!;
    const record = last.cut[shown]!;
    if (record.whole) { pieces.push({ mesh: today, piece, shown, whole: true }); continue; }
    const { uvs: shownUvs, ...look } = today;
    const mesh: MeshData = { ...look, ...place(uncut, originOf(today)), indices: uncut.indices };
    let uvs = shownUvs && uncut.uvs;
    if (shownUvs && shownUvs !== record.uvs) {
      const at = imagePlacing(today);
      if (!at) return null;
      uvs = placeImage(mesh, at);
    }
    pieces.push({ mesh: uvs ? { ...mesh, uvs } : mesh, piece, shown, whole: true });
  }
  const today = surfaces.map((mesh, shown): GroundPiece => ({ mesh, shown, piece: last.cut[shown]!.piece, whole: last.cut[shown]!.whole }));
  return { uncut: pieces, today, pads: last.pads, shift: last.shift };
}

/** Keep the ground a cut started from. Called once the cut is what the viewer shows. */
export function keepUncutTerrain(
  modelId: string, ground: readonly GroundPiece[], cut: readonly GroundPiece[], pads: Map<string, Pad>,
  frame: GeometryResult['coordinateInfo'], shift: Vec3,
): void {
  const uncut: MeshData[] = [];
  const shown = new Set(cut.map(({ piece }) => piece));
  // Own copies of the meshes: aligning writes into the shown ones.
  for (const { mesh, piece } of ground) {
    const { textureRef: _ref, textureBitmap: _bitmap, texture: _texture, ...plain } = mesh;
    // The texture coordinates stay those of the image, like the ones in `cut` they are compared with.
    uncut[piece] = shown.has(piece) ? plain : { ...mesh };
  }
  kept.set(modelId, {
    uncut, pads, frame, shift,
    cut: cut.map(({ mesh, piece, whole }) => ({
      piece, whole, indices: mesh.indices, positions: mesh.positions, origin: originOf(mesh),
      ...(mesh.uvs ? { uvs: mesh.uvs } : {}), ...(mesh.textureRef ? { textureRef: mesh.textureRef } : {}),
    })),
  });
}
