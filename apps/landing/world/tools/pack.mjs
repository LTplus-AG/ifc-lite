#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Packs a GLB from Blender for the page: small integers for everything, meshopt on top.
 *   node world/tools/pack.mjs IN.glb OUT.glb [--light MAX] [--position BITS] [--uv BITS] [--small METRES [--rooms METRES] [--error SHARE] [--sheet METRES]] [--recess METRES] [--cards SHARE] [--aside]
 * `_LIGHT` becomes the square root of light over MAX in one byte per channel (the shaders undo it) and MAX is
 * written to the root extras as `light`. `_ELEMENT`, `_PART` and `_PANE` become plain integers;
 * `_BOTH` turns into triangles that look back, and `faced` in the extras tells the page to draw outer sides only.
 * `--small`: loose pieces under that size go, those inside the rooms under `--rooms`, and flat parts lose
 * triangles as long as no surface moves by more than `--error` of the model; `--sheet` keeps pieces thinner than that and large surfaces in place. `--recess` is how far panes sit behind the face of their frame. `--cards` keeps that share of the trees' leaf cards.
 * `--aside` leaves out the trees whose names end in `-aside` and a number.
 */
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';

const cli = realpathSync(new URL('../../node_modules/@gltf-transform/cli/package.json', import.meta.url));
const need = createRequire(cli);
const { NodeIO, PropertyType } = await import(need.resolve('@gltf-transform/core'));
const { EXTMeshoptCompression, KHRMeshQuantization } = await import(need.resolve('@gltf-transform/extensions'));
const { dedup, meshopt, prune, weld } = await import(need.resolve('@gltf-transform/functions'));
const { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } = need('meshoptimizer');

const [input, output, ...rest] = process.argv.slice(2);
const option = (name, fallback) => (rest.includes(`--${name}`) ? Number(rest[rest.indexOf(`--${name}`) + 1]) : fallback);

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(input);

/** Meshes, by the names Blender gave them, that are not solid things: panes and leaf cards. */
const WHOLE = /^(panes|cards|probe)|-far|leaves|hulls/;

/** The glass line of the house in the model's axes, as `inside()` in world/blender/building_live.py. */
const ROOMS = { x: 12.1, z: 4.93 };

/** Gives a function from a vertex number to the box [x0, y0, z0, x1, y1, z1] of the loose piece it belongs to. */
function pieces(primitive) {
  const at = primitive.getAttribute('POSITION').getArray();
  const index = primitive.getIndices().getArray();
  const parent = new Map();
  const find = (key) => {
    let top = key;
    while (parent.get(top) !== top) top = parent.get(top);
    parent.set(key, top);
    return top;
  };
  const names = new Map();
  const corner = Array.from({ length: at.length / 3 }, (_, i) => {
    const key = [0, 1, 2].map((k) => Math.round(at[i * 3 + k] * 2000)).join();
    if (!names.has(key)) { names.set(key, names.size); parent.set(names.size - 1, names.size - 1); }
    return names.get(key);
  });
  for (let i = 0; i < index.length; i += 3) {
    const root = find(corner[index[i]]);
    for (const k of [1, 2]) parent.set(find(corner[index[i + k]]), root);
  }
  const boxes = new Map();
  corner.forEach((name, i) => {
    const root = find(name);
    if (!boxes.has(root)) boxes.set(root, [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    const box = boxes.get(root);
    for (const k of [0, 1, 2]) {
      box[k] = Math.min(box[k], at[i * 3 + k]);
      box[k + 3] = Math.max(box[k + 3], at[i * 3 + k]);
    }
  });
  return (vertex) => boxes.get(find(corner[vertex]));
}

/** Drops the loose pieces of a primitive that are too small to see. */
function thin(primitive, smallest, inRooms) {
  const boxOf = pieces(primitive);
  const index = primitive.getIndices().getArray();
  const kept = [];
  for (let i = 0; i < index.length; i += 3) {
    const [x0, y0, z0, x1, y1, z1] = boxOf(index[i]);
    const indoors = Math.max(-x0, x1) < ROOMS.x && Math.max(-z0, z1) < ROOMS.z;
    if (Math.hypot(x1 - x0, y1 - y0, z1 - z0) >= (indoors ? inRooms : smallest)) kept.push(index[i], index[i + 1], index[i + 2]);
  }
  primitive.getIndices().setArray(Uint32Array.from(kept));
}

/**
 * Fewer triangles, without moving any surface by more than `error` of the size of the mesh. With `sheet`, loose pieces
 * thinner than that and all large surfaces (those lit by an atlas) stay where they are: rugs, boards and blankets would melt
 * into what they lie on, and flicker.
 */
function simplify(error, sheet) {
  return (document) => {
    for (const primitive of document.getRoot().listMeshes().filter((mesh) => !WHOLE.test(mesh.getName())).flatMap((mesh) => mesh.listPrimitives())) {
      const at = Float32Array.from(primitive.getAttribute('POSITION').getArray());
      const index = Uint32Array.from(primitive.getIndices().getArray());
      const boxOf = pieces(primitive);
      const locked = Uint8Array.from({ length: at.length / 3 }, (_, i) => {
        const [x0, y0, z0, x1, y1, z1] = boxOf(i);
        return Number(Math.min(x1 - x0, y1 - y0, z1 - z0) < sheet);
      });
      const [kept] = MeshoptSimplifier.simplifyWithAttributes(index, at, 3, new Float32Array(at.length / 3), 1, [0], locked, 0, sheet && primitive.getAttribute('TEXCOORD_0') ? 0 : error);
      primitive.getIndices().setArray(kept);
    }
  };
}

/**
 * Light baked on bevels a few millimetres wide is chance, their corners often lie inside the next part, and edges sparkle.
 * Bevels take the light of the nearest corner of a real surface; corners inside something solid are black and take that of
 * the nearest one outside, or a post would darken towards the slab it stands in; what else differs from all around it takes the middle value.
 */
function calm(primitive, narrow = 0.004, reach = 0.06) {
  const light = primitive.getAttribute('_LIGHT');
  if (!light) return;
  const at = primitive.getAttribute('POSITION').getArray();
  const lit = light.getArray().slice();
  const index = primitive.getIndices().getArray();
  const far = (p, q) => Math.hypot(at[p * 3] - at[q * 3], at[p * 3 + 1] - at[q * 3 + 1], at[p * 3 + 2] - at[q * 3 + 2]);
  const real = new Uint8Array(at.length / 3);
  const near = Array.from(real, () => []);
  const linked = Array.from(real, () => []);
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = index.subarray(i, i + 3);
    const [x, y, z] = [far(a, b), far(b, c), far(c, a)];
    const half = (x + y + z) / 2;
    const height = 2 * Math.sqrt(Math.max(0, half * (half - x) * (half - y) * (half - z))) / Math.max(x, y, z);
    if (height > narrow) real[a] = real[b] = real[c] = 1;
    for (const [p, q, d] of [[a, b, x], [b, c, y], [c, a, z]]) {
      linked[p].push(q);
      linked[q].push(p);
      if (d < reach) { near[p].push(q); near[q].push(p); }
    }
  }
  const cell = (i, dx = 0, dy = 0, dz = 0) => `${Math.round(at[i * 3] / 0.008) + dx},${Math.round(at[i * 3 + 1] / 0.008) + dy},${Math.round(at[i * 3 + 2] / 0.008) + dz}`;
  const cells = new Map();
  real.forEach((yes, i) => { if (yes) cells.set(cell(i), [...(cells.get(cell(i)) ?? []), i]); });
  const steps = [-1, 0, 1];
  real.forEach((yes, i) => {
    if (yes) return;
    const around = steps.flatMap((x) => steps.flatMap((y) => steps.flatMap((z) => cells.get(cell(i, x, y, z)) ?? [])));
    const best = around.reduce((found, j) => (far(i, j) < far(i, found) ? j : found), around[0] ?? i);
    if (far(i, best) < 0.008) lit.copyWithin(i * 3, best * 3, best * 3 + 3);
  });
  const sum = (i) => lit[i * 3] + lit[i * 3 + 1] + lit[i * 3 + 2];
  const black = Array.from(real, (_, i) => sum(i) < 0.002);
  let mended = 0;
  black.forEach((yes, i) => {
    const outside = yes ? linked[i].filter((j) => !black[j]) : [];
    if (!outside.length) return;
    const best = outside.reduce((found, j) => (far(i, j) < far(i, found) ? j : found));
    lit.copyWithin(i * 3, best * 3, best * 3 + 3);
    mended++;
  });
  if (mended) console.log(`light mended at ${mended} of ${lit.length / 3} corners`);
  for (let round = 0; round < 3; round++) {
    const next = near.map((others, i) => {
      const around = others.toSorted((a, b) => sum(a) - sum(b));
      const middle = around[around.length >> 1];
      return around.length < 4 || Math.abs(sum(i) - sum(middle)) < 0.25 * sum(middle) ? null : lit.slice(middle * 3, middle * 3 + 3);
    });
    next.forEach((value, i) => { if (value) lit.set(value, i * 3); });
  }
  light.setArray(lit);
}

/**
 * Every triangle shows from its outer side only; open sheets seen from either side get a second one that looks back,
 * unless something that looks back is there already, touching or a few millimetres behind.
 */
function face(primitive, thinnest = 0.012) {
  const both = primitive.getAttribute('_BOTH');
  if (!both) return false;
  const place = primitive.getAttribute('POSITION');
  const element = primitive.getAttribute('_ELEMENT');
  const index = primitive.getIndices().getArray();
  const minus = (a, b) => a.map((v, k) => v - b[k]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const groups = new Map();
  const triangles = Array.from({ length: index.length / 3 }, (_, i) => {
    const p = [0, 1, 2].map((k) => place.getElement(index[i * 3 + k], []));
    const n = cross(minus(p[1], p[0]), minus(p[2], p[0]));
    const size = Math.hypot(...n) || 1;
    const triangle = { i, p, n: n.map((v) => v / size), key: element ? element.getElement(index[i * 3], [])[0] : 0 };
    if (!groups.has(triangle.key)) groups.set(triangle.key, []);
    groups.get(triangle.key).push(triangle);
    return triangle;
  });
  const covered = ({ p, n, key }) => {
    const centre = [0, 1, 2].map((k) => (p[0][k] + p[1][k] + p[2][k]) / 3);
    const spots = [centre, ...p.map((corner) => corner.map((v, k) => (v * 2 + centre[k]) / 3))];
    return groups.get(key).some((other) => dot(other.n, n) < -0.98 && spots.some((middle) => {
      const depth = dot(minus(middle, other.p[0]), n);
      return depth > -0.002 && depth < thinnest
        && [0, 1, 2].every((k) => dot(cross(minus(other.p[(k + 1) % 3], other.p[k]), minus(middle, other.p[k])), other.n) >= 0);
    }));
  };
  const back = triangles.filter(({ i }) => [0, 1, 2].every((k) => both.getElement(index[i * 3 + k], [])[0] > 0.99)).filter((t) => !covered(t));
  primitive.getIndices().setArray(Uint32Array.from([...index, ...back.flatMap(({ i }) => [index[i * 3], index[i * 3 + 2], index[i * 3 + 1]])]));
  primitive.setAttribute('_BOTH', null);
  return true;
}

for (const mesh of doc.getRoot().listMeshes()) {
  if (mesh.getName().startsWith('trim')) for (const primitive of mesh.listPrimitives()) calm(primitive);
}

/** Fewer leaf cards, each larger, so that a crown keeps `dense` of what it had. */
function sparse(primitive, share, dense = 1) {
  const place = primitive.getAttribute('POSITION');
  const at = place.getArray().slice();
  const index = primitive.getIndices().getArray();
  const kept = [];
  const grow = Math.sqrt(dense / share);
  for (let i = 0, card = 0; i < index.length; i += 6, card++) {
    if ((card * 0.618034) % 1 >= share) continue;
    const corners = [...new Set(index.subarray(i, i + 6))];
    for (const axis of [0, 1, 2]) {
      const middle = corners.reduce((sum, v) => sum + at[v * 3 + axis], 0) / corners.length;
      for (const v of corners) at[v * 3 + axis] = middle + (at[v * 3 + axis] - middle) * grow;
    }
    kept.push(...index.subarray(i, i + 6));
  }
  place.setArray(at);
  primitive.getIndices().setArray(Uint32Array.from(kept));
}

if (rest.includes('--aside')) {
  for (const node of doc.getRoot().listNodes().filter((n) => /-aside\d*$/.test(n.getName()))) {
    const at = node.getMesh().listPrimitives()[0].getAttribute('POSITION');
    const [low, high] = [at.getMin([]), at.getMax([])];
    const [x, z] = [(low[0] + high[0]) / 2, (low[2] + high[2]) / 2];
    // Its stem, which is one mesh with all the small things.
    for (const wood of doc.getRoot().listMeshes().filter((m) => m.getName().startsWith('trim')).flatMap((m) => m.listPrimitives())) {
      const [p, index] = [wood.getAttribute('POSITION').getArray(), wood.getIndices().getArray()];
      const near = (v) => p[v * 3 + 1] > -1 && Math.hypot(p[v * 3] - x, p[v * 3 + 2] - z) < 6.5;
      wood.getIndices().setArray(index.filter((_, i) => { const t = i - (i % 3); return ![0, 1, 2].some((k) => near(index[t + k])); }));
    }
    node.dispose();
  }
}

const cards = option('cards', 1);
if (cards < 1) {
  for (const node of doc.getRoot().listNodes().filter((n) => /^leaves-.*trees|(survey|aside\d*)$/.test(n.getName()))) {
    // Through birches one sees the sky.
    const dense = node.getName().startsWith('leaves-') ? 0.5 : 1;
    node.getMesh().listPrimitives().forEach((primitive) => sparse(primitive, cards * (dense < 1 ? 0.85 : 1), dense));
  }
}

const small = option('small', 0);
if (small) {
  for (const mesh of doc.getRoot().listMeshes()) {
    // Leaf cards are loose pieces, all of them small.
    if (WHOLE.test(mesh.getName())) continue;
    for (const primitive of mesh.listPrimitives()) thin(primitive, small, option('rooms', small));
  }
}

/** Panes come as large as their glass, with the rim in the plane of the frame. They go back a little, so the frame covers it. */
const RECESS = option('recess', 0.014);
for (const mesh of doc.getRoot().listMeshes().filter((m) => m.getName().startsWith('panes'))) {
  for (const primitive of mesh.listPrimitives()) {
    const place = primitive.getAttribute('POSITION');
    const index = primitive.getIndices().getArray();
    const moved = place.getArray().slice();
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => place.getElement(index[i + k], []));
      const [u, v] = [b, c].map((p) => p.map((value, k) => value - a[k]));
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const size = Math.hypot(...n);
      for (const [k, corner] of [[0, a], [1, b], [2, c]]) {
        for (const axis of [0, 1, 2]) moved[index[i + k] * 3 + axis] = corner[axis] - (n[axis] / size) * RECESS;
      }
    }
    place.setArray(moved);
  }
}

const lights = [];
for (const mesh of doc.getRoot().listMeshes()) {
  for (const primitive of mesh.listPrimitives()) {
    const light = primitive.getAttribute('_LIGHT');
    if (light) lights.push(light);
    for (const [name, Kind] of [['_ELEMENT', Uint16Array], ['_PART', Uint8Array], ['_PANE', Uint16Array]]) {
      const values = primitive.getAttribute(name);
      if (values) values.setArray(Kind.from(values.getArray(), Math.round)).setNormalized(false);
    }
  }
}
if (lights.length) {
  const all = lights.flatMap((l) => Array.from(l.getArray())).sort((a, b) => a - b);
  const max = option('light', Math.max(0.5, all[Math.floor(all.length * 0.997)]));
  for (const light of new Set(lights)) {
    light.setArray(Uint8Array.from(light.getArray(), (v) => Math.round(Math.sqrt(Math.min(1, Math.max(0, v / max))) * 255))).setNormalized(true);
  }
  doc.getRoot().setExtras({ ...doc.getRoot().getExtras(), light: Number(max.toFixed(4)) });
}
await doc.transform(
  dedup({ propertyTypes: [PropertyType.ACCESSOR] }),
  weld(),
  ...(small ? [simplify(option('error', 0.0003), option('sheet', 0))] : []),
  (document) => {
    const root = document.getRoot();
    const faced = root.listMeshes().flatMap((mesh) => mesh.listPrimitives()).filter(face).length > 0;
    if (faced) root.setExtras({ ...root.getExtras(), faced });
  },
  prune({ keepAttributes: true, keepLeaves: false }),
  meshopt({ encoder: MeshoptEncoder, level: 'high', quantizePosition: option('position', 15), quantizeTexcoord: option('uv', 14), quantizeGeneric: 16 }),
);
await io.write(output, doc);
const triangles = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives()).reduce((sum, p) => sum + (p.getIndices()?.getCount() ?? 0) / 3, 0);
console.log(`${output} ${(statSync(output).size / 1000).toFixed(0)} kB, ${(triangles / 1000).toFixed(1)} k triangles, light ${doc.getRoot().getExtras().light ?? '-'}`);
