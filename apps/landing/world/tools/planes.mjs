#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Looks for faces a depth buffer cannot tell apart in the files the page loads:
 *   node world/tools/planes.mjs [--gap METRES] [--least CM2] HOUSE.glb [GARDEN.glb ...]
 * Files named together are drawn together and checked as one. Fails when two faces lie within `--gap` (2 mm) of one plane, look the
 * same way, overlap by more than `--least` (1 cm2) in all and differ in light: where both are equally bright nothing can flicker. Packed files
 * hold only faces the journey shows, so every pair counts. A file without `faced` in its extras is drawn from both sides:
 * there the back of a thin sheet counts against its front too.
 * world/blender/coplanar.py keeps them apart before the bake.
 */
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

const need = createRequire(realpathSync(new URL('../../node_modules/@gltf-transform/cli/package.json', import.meta.url)));
const { NodeIO } = await import(need.resolve('@gltf-transform/core'));
const { EXTMeshoptCompression, KHRMeshQuantization } = await import(need.resolve('@gltf-transform/extensions'));
const { MeshoptDecoder } = need('meshoptimizer');

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? Number(args.splice(args.indexOf(name), 2)[1]) : fallback);
const GAP = option('--gap', 0.002);
const LEAST = option('--least', 1) * 1e-4;
/** Difference in `_LIGHT`, the square root of light over its maximum, that shows. Surfaces lit by an atlas always count. */
const SHOWS = 0.05;
/** Smaller overlaps of single triangles still add up. */
const CRUMB = 2e-6;

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Triangles with area, unit normal and the name of what they belong to. Cut-out leaves are not surfaces. */
async function trianglesOf(path) {
  const found = [];
  const doc = await io.read(path);
  const faced = doc.getRoot().getExtras().faced === true;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    const label = node.getName() || mesh?.getName() || '';
    if (!mesh || /^(far-)?leaves/.test(label)) continue;
    const m = node.getWorldMatrix();
    for (const primitive of mesh.listPrimitives()) {
      const at = primitive.getAttribute('POSITION');
      const element = primitive.getAttribute('_ELEMENT');
      const light = primitive.getAttribute('_LIGHT');
      const index = primitive.getIndices().getArray();
      const point = (i) => {
        const [x, y, z] = at.getElement(i, []);
        return [0, 1, 2].map((k) => m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k]);
      };
      const points = Array.from({ length: at.getCount() }, (_, i) => point(i));
      for (let i = 0; i < index.length; i += 3) {
        const p = [points[index[i]], points[index[i + 1]], points[index[i + 2]]];
        const n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
        const size = Math.hypot(...n);
        if (size < CRUMB * 4) continue;
        const lit = light && [0, 1, 2].map((k) => light.getElement(index[i + k], []));
        const one = { p, n: n.map((v) => v / size), size, light: lit && [0, 1, 2].map((k) => (lit[0][k] + lit[1][k] + lit[2][k]) / 3), owner: `${label}${element ? ` ${element.getElement(index[i], [])[0]}` : ''}` };
        found.push(one);
        if (!/^(panes|ground|far-land)/.test(label) && !(faced && /^(trim|shell|quay)/.test(label))) found.push({ ...one, n: one.n.map((v) => -v), owner: `${one.owner} back` });
      }
    }
  }
  return found;
}

/** Area two triangles share, corners in the plane. */
function overlap(a, b) {
  let ring = a;
  const turn = Math.sign((b[1][0] - b[0][0]) * (b[2][1] - b[0][1]) - (b[1][1] - b[0][1]) * (b[2][0] - b[0][0]));
  for (let k = 0; k < 3 && ring.length > 2; k++) {
    const [p, q] = [b[k], b[(k + 1) % 3]];
    const side = ring.map(([x, y]) => turn * ((q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0])));
    ring = ring.flatMap((c, i) => {
      const j = (i + 1) % ring.length;
      const out = side[i] >= 0 ? [c] : [];
      if (side[i] * side[j] < 0) {
        const s = side[i] / (side[i] - side[j]);
        out.push([c[0] + (ring[j][0] - c[0]) * s, c[1] + (ring[j][1] - c[1]) * s]);
      }
      return out;
    });
  }
  if (ring.length < 3) return 0;
  return Math.abs(ring.reduce((sum, c, i) => { const d = ring[(i + 1) % ring.length]; return sum + c[0] * d[1] - d[0] * c[1]; }, 0)) / 2;
}

/** All triangles that look one way, split into planes, compared where their boxes meet. */
function compare(group, report) {
  const n = group[0].n;
  const u0 = cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  const u = u0.map((v) => v / Math.hypot(...u0));
  const v = cross(n, u);
  const flat = group.map((t) => {
    const c = t.p.map((q) => [dot(q, u), dot(q, v)]);
    const [xs, ys] = [c.map((q) => q[0]), c.map((q) => q[1])];
    return { t, c, z: (dot(t.p[0], n) + dot(t.p[1], n) + dot(t.p[2], n)) / 3, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  }).sort((a, b) => a.z - b.z);
  let start = 0;
  for (let i = 1; i <= flat.length; i++) {
    if (i < flat.length && flat[i].z - flat[i - 1].z <= GAP) continue;
    const plane = flat.slice(start, i).sort((a, b) => a.x0 - b.x0);
    start = i;
    for (let a = 0; a < plane.length; a++) {
      for (let b = a + 1; b < plane.length && plane[b].x0 < plane[a].x1; b++) {
        const [s, t] = [plane[a], plane[b]];
        if (Math.abs(s.z - t.z) > GAP || (Math.min(s.x1, t.x1) - t.x0) * (Math.min(s.y1, t.y1) - Math.max(s.y0, t.y0)) < CRUMB || s.y1 < t.y0 || t.y1 < s.y0) continue;
        const area = overlap(s.c, t.c);
        if (area > CRUMB) report(s.t, t.t, area);
      }
    }
  }
}

const all = (await Promise.all(args.map(trianglesOf))).flat();
const directions = new Map();
for (const t of all) {
  // Within a degree or so; a few pairs of tilted faces may fall into two directions, level and upright ones never.
  const key = t.n.map((v) => Math.round(v * 60)).join();
  if (!directions.has(key)) directions.set(key, []);
  directions.get(key).push(t);
}
const clashes = new Map();
for (const group of directions.values()) {
  compare(group, (a, b, area) => {
    if (a.light && b.light && a.light.every((v, k) => Math.abs(v - b.light[k]) < SHOWS)) return;
    const names = [a.owner, b.owner].sort().join(' and ');
    const known = clashes.get(names) ?? { area: 0, largest: 0, at: null };
    known.area += area;
    if (area > known.largest) {
      known.largest = area;
      const small = a.size < b.size ? a : b;
      known.at = [0, 1, 2].map((k) => ((small.p[0][k] + small.p[1][k] + small.p[2][k]) / 3).toFixed(2));
    }
    clashes.set(names, known);
  });
}
const bad = [...clashes].filter(([, c]) => c.area > LEAST).sort((a, b) => b[1].area - a[1].area);
console.log(`${args.map((p) => p.split('/').slice(-2).join('/')).join(' + ')}: ${(all.length / 1000).toFixed(1)} k triangles, ${bad.length} pairs share a plane`);
for (const [names, c] of bad.slice(0, 25)) console.log(`  ${(c.area * 1e4).toFixed(0)} cm2  ${names}  at x ${c.at[0]}, up ${c.at[1]}, z ${c.at[2]}`);
process.exitCode = bad.length ? 1 : 0;
