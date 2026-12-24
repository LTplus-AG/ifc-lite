#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The phone's copy of a mesh, packed. Fewer triangles, measured piece by piece: no surface moves by more than MOST metres,
 * and none by more than a share of how thick its own piece is, so the arm of a lamp stays an arm. Called by space_pack.py.
 *   node world/blender/space_phone.mjs IN.glb OUT.glb MOST [MESH=MOST ...]
 */
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

const need = createRequire(realpathSync(new URL('../../node_modules/@gltf-transform/cli/package.json', import.meta.url)));
const { NodeIO } = await import(need.resolve('@gltf-transform/core'));
const { EXTMeshoptCompression, KHRMeshQuantization } = await import(need.resolve('@gltf-transform/extensions'));
const { prune, quantize, reorder, weld } = await import(need.resolve('@gltf-transform/functions'));
const { MeshoptEncoder, MeshoptSimplifier } = need('meshoptimizer');

const [input, output, largest, ...finer] = process.argv.slice(2);
const most = Number(largest);
if (!(most > 0)) throw new Error('usage: space_phone.mjs IN.glb OUT.glb MOST [MESH=MOST ...]');
/** Meshes with a limit of their own. */
const own = new Map(finer.map((pair) => pair.split('=')).map(([name, limit]) => [name, Number(limit)]));
/** Of a piece's thickness, and what nobody sees on a phone, in metres. */
const SHARE = 0.2;
const LEAST = 0.002;

/**
 * Steps in units of 16 bits: half a millimetre across the room, a third of a texel. Stored as small whole numbers, which
 * pack far better; the node scales positions back, and space/bake.ts texture coordinates.
 */
const STEP = { POSITION: 4, TEXCOORD_0: 32 };
/** Loose pieces shorter than this, in metres, are under three pixels on a phone at rest. */
const DUST = 0.013;

/** The number of the loose piece each vertex belongs to; vertices in one place count as one. */
function piecesOf(at, index) {
  const seen = new Map();
  const spot = Array.from({ length: at.length / 3 }, (_, i) => {
    const key = `${Math.round(at[i * 3] * 1e5)},${Math.round(at[i * 3 + 1] * 1e5)},${Math.round(at[i * 3 + 2] * 1e5)}`;
    if (!seen.has(key)) seen.set(key, seen.size);
    return seen.get(key);
  });
  const parent = Int32Array.from({ length: seen.size }, (_, i) => i);
  const find = (k) => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k]];
    return k;
  };
  for (let i = 0; i < index.length; i += 3) {
    for (const k of [1, 2]) parent[find(spot[index[i + k]])] = find(spot[index[i]]);
  }
  return { pieceOf: (vertex) => find(spot[vertex]), spot };
}

/** Sorts the triangles by how far they may move, and the backs of sheets apart from their fronts, which have other light. */
function byAllowance(at, index, limit) {
  const { pieceOf, spot } = piecesOf(at, index);
  const met = new Set();
  const pieces = new Map();
  for (let i = 0; i < index.length; i += 3) {
    const root = pieceOf(index[i]);
    if (!pieces.has(root)) pieces.set(root, { from: index[i] * 3, area: 0, volume: 0, low: [0, 0, 0], high: [0, 0, 0], front: [], back: [] });
    const piece = pieces.get(root);
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((axis) => at[index[i + k] * 3 + axis] - at[piece.from + axis]));
    for (const corner of [a, b, c]) {
      piece.low = piece.low.map((v, k) => Math.min(v, corner[k]));
      piece.high = piece.high.map((v, k) => Math.max(v, corner[k]));
    }
    const u = b.map((v, k) => v - a[k]);
    const w = c.map((v, k) => v - a[k]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    piece.area += Math.hypot(...n) / 2;
    piece.volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
    const place = [0, 1, 2].map((k) => spot[index[i + k]]).sort((p, q) => p - q).join();
    (met.has(place) ? piece.back : piece.front).push(index[i], index[i + 1], index[i + 2]);
    met.add(place);
  }
  const groups = new Map();
  for (const { area, volume, low, high, front, back } of pieces.values()) {
    if (limit > DUST && Math.hypot(...high.map((v, k) => v - low[k])) < DUST) continue;
    // Twice the volume over the area is how thick a sheet is, and half as thick as a rod.
    const thick = area > 0 ? (2 * Math.abs(volume)) / area : 0;
    const allowed = 2 ** Math.floor(Math.log2(Math.min(limit, Math.max(LEAST, thick * 2 * SHARE))));
    if (!groups.has(allowed)) groups.set(allowed, [[], []]);
    for (const vertex of front) groups.get(allowed)[0].push(vertex);
    for (const vertex of back) groups.get(allowed)[1].push(vertex);
  }
  return groups;
}

await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(input);
await doc.transform(weld());
for (const mesh of doc.getRoot().listMeshes()) {
  for (const primitive of mesh.listPrimitives()) {
    const at = Float32Array.from(primitive.getAttribute('POSITION').getArray());
    const index = Uint32Array.from(primitive.getIndices().getArray());
    const kept = [];
    const parts = [...byAllowance(at, index, own.get(mesh.getName()) ?? most)].flatMap(([allowed, sides]) => sides.map((triangles) => ({ allowed, triangles })));
    for (const { allowed, triangles } of parts) {
      if (!triangles.length) continue;
      const [fewer] = MeshoptSimplifier.simplify(Uint32Array.from(triangles), at, 3, 3, allowed, ['ErrorAbsolute', 'Sparse']);
      for (const vertex of fewer) kept.push(vertex);
    }
    primitive.getIndices().setArray(Uint32Array.from(kept));
    console.log(`phone ${mesh.getName()}: ${index.length / 3} -> ${kept.length / 3} triangles`);
  }
}
// `weld` leaves out the vertices nothing uses any more.
await doc.transform(weld({ overwrite: true }), prune({ keepAttributes: true }), quantize({ pattern: /^(POSITION|TEXCOORD|NORMAL)/, quantizePosition: 16, quantizeTexcoord: 16, quantizeNormal: 8 }));
for (const mesh of doc.getRoot().listMeshes()) {
  for (const primitive of mesh.listPrimitives()) {
    for (const [name, step] of Object.entries(STEP)) {
      const attribute = primitive.getAttribute(name);
      const values = attribute?.getArray();
      if (values && !(values instanceof Float32Array)) attribute.setArray(values.map((v) => Math.round(v / step))).setNormalized(false);
    }
  }
}
for (const node of doc.getRoot().listNodes()) {
  if (node.getMesh()) node.setScale(node.getScale().map((v) => (v * STEP.POSITION) / 32767));
}
await doc.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }));
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
await io.write(output, doc);
