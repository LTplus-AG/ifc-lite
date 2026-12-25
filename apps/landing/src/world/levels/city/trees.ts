/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every tree of the quarter, one by one as the surface model has them: place, height, crown and colour are measured.
 * A crown is a lumpy shell wrapped in cards of leaves; far crowns keep the shell only.
 *
 * File: `trees.bin`, 12 bytes a tree: x, y, z (int16, 1/30 m), height and radius (uint8, 1/6 and 1/12 m),
 * colour (3 x uint8, square root) and a dice roll. Sorted by distance from the parcel; bushes come after the trees nearby.
 */
import {
  BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, IcosahedronGeometry, InstancedBufferAttribute, InstancedBufferGeometry, LinearMipmapLinearFilter, Mesh, RepeatWrapping, ShaderMaterial, Vector3,
} from 'three';
import type { LevelContext } from '../../contract.js';
import type { SunShadow } from './shadow.js';
import { COMMON_GLSL } from './shading.js';

type Uniforms = Record<string, { value: unknown }>;
const STRIDE = 12;

/** Steady random numbers, the same on every visit. */
const dice = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

/** Leaf clusters drawn once into a small picture: alpha is the leaf, red its tone. */
function leafPicture(): CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('no 2d canvas for the leaves');
  const roll = dice(7);
  // Leaves sit on twigs: the lobes and gaps between them keep the outline ragged when the picture is a few pixels wide.
  for (let twig = 0; twig < 26; twig += 1) {
    const reach = twig < 5 ? 0.13 * roll() : 0.20 + 0.19 * roll();
    const way = twig * 2.39996 + roll();
    const [tx, ty] = [0.5 + Math.cos(way) * reach, 0.5 + Math.sin(way) * reach];
    const lit = 95 + 95 * roll();
    for (let i = 0; i < 64; i += 1) {
      const r = roll() ** 0.6 * 0.105;
      const a = roll() * Math.PI * 2;
      const tone = Math.round(lit + 65 * roll());
      pen.fillStyle = `rgb(${tone},${tone},${tone})`;
      pen.beginPath();
      pen.ellipse((tx + Math.cos(a) * r) * size, (ty + Math.sin(a) * r) * size, 6 + roll() * 7, 3 + roll() * 4, roll() * Math.PI, 0, Math.PI * 2);
      pen.fill();
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  return texture;
}

/** A unit crown: x and z in -1..1, y in 0..1, `shell` 1 on cards and 0 on the solid core. */
function crownGeometry(cards: number, detail: number): BufferGeometry {
  const roll = dice(31);
  const points: number[] = [];
  const uvs: number[] = [];
  const outs: number[] = [];
  const core = new IcosahedronGeometry(1, detail);
  const at = core.getAttribute('position');
  for (let i = 0; i < at.count; i += 1) {
    const p = new Vector3().fromBufferAttribute(at, i);
    points.push(p.x * 0.80, 0.5 + p.y * 0.42, p.z * 0.80);
    uvs.push(0, 0);
    outs.push(p.x, p.y, p.z, 0);
  }
  core.dispose();
  for (let i = 0; i < cards; i += 1) {
    // Evenly over the sphere, thinner below.
    const y = 1 - ((i + 0.5) / cards) * 1.72;
    const a = i * 2.39996;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const out = new Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    const turn = new Vector3(roll() - 0.5, roll() - 0.5, roll() - 0.5).normalize();
    const face = out.clone().addScaledVector(turn, 0.75).normalize();
    const u = new Vector3().crossVectors(face, turn).normalize();
    const v = new Vector3().crossVectors(face, u);
    const size = (cards > 40 ? 0.27 : 0.36) + roll() * 0.14;
    const middle = out.clone().multiplyScalar(0.80 + roll() * 0.12);
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
      const p = middle.clone().addScaledVector(u, s * size).addScaledVector(v, t * size);
      points.push(p.x, 0.5 + p.y * 0.5, p.z);
      uvs.push(s * 0.5 + 0.5, t * 0.5 + 0.5);
      // Shaded as part of a round crown, not as a flat card.
      const round = new Vector3(p.x, p.y, p.z).normalize();
      outs.push(round.x, round.y, round.z, 1);
    }
  }
  return new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(points), 3))
    .setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2))
    .setAttribute('out4', new BufferAttribute(new Float32Array(outs), 4));
}

/** Trees up to so many metres from the house and at least so high stand on a stem; world/city/plot_shapes.py makes those. */
const STEMS = { near: 75, tall: 6 } as const;

/** What is lower than this many metres gets a plain crown; the same number stands in world/city/quarter.py. */
const SMALL = 3.5;

/** World position of a crown vertex in metres. Crowns start at a fifth of the tree, columns lower. */
const PLACE = /* glsl */ `
attribute vec4 tree;   // foot x, y, z in metres, dice
attribute vec4 crown;  // height, radius, unused, unused
attribute vec4 out4;
uniform float toKm, taken, closeUp, afternoon;
const float NEAR = ${STEMS.near.toFixed(1)}, TALL = ${STEMS.tall.toFixed(1)}, SMALL = ${SMALL.toFixed(1)};
vec3 crownAt(vec3 p) {
  float away = length(tree.xyz);
  // Where the building brings its own trees, ours sink as those come up: two crowns in one place would mix leaf by leaf.
  float stays = smoothstep(0.64, 0.80, away / max(taken, 0.001));
  float turn = tree.w * 6.2832;
  mat2 spin = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  vec3 o = out4.xyz;
  float lump = 1.0 + 0.09 * (sin(o.x * 5.1 + tree.w * 31.0) + sin(o.y * 6.3 + tree.w * 17.0) * sin(o.z * 5.7 + tree.w * 53.0));
  p.xz = spin * (p.xz * lump) * crown.y * 1.06;
  // Only trees round the plot have a stem (STEMS); from the side the lowest branches of the others come down to the ground.
  float bare = length(tree.xz) < NEAR ? 0.24 : mix(0.20, 0.04, closeUp);
  float foot = crown.x * (crown.x > TALL ? bare : 0.06 - 0.10 * closeUp);
  return tree.xyz + vec3(p.x, foot + p.y * lump * (crown.x - foot), p.z) * stays;
}`;

const VERTEX = /* glsl */ `
${PLACE}
attribute vec4 tint;
varying vec3 vMetres;
varying vec3 vOut;
varying vec2 vUv;
varying vec3 vTint;
varying float vCard;
varying float vHigh;
varying float vKind;
varying float vSpecies;
varying float vOurs;
void main() {
  vKind = fract(tree.w * 5.7);
  vMetres = crownAt(position);
  float turn = tree.w * 6.2832;
  vOut = vec3(mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * out4.xz, out4.y).xzy;
  vUv = uv;
  vCard = out4.w;
  vHigh = position.y;
  vTint = tint.rgb * tint.rgb;
  // The building's level knows three kinds of tree, chosen like this (forest() in world/blender/building_context.py).
  float slim = crown.x / max(crown.y, 0.4);
  bool spruce = slim > 5.0 || (slim > 3.4 && vTint.b > 0.55 * vTint.g);
  vOurs = length(tree.xz) < 20.0 ? afternoon : 0.0;
  vSpecies = afternoon * smoothstep(240.0, 130.0, length(tree.xz)) * step(SMALL, crown.x);
  vTint = mix(vTint, spruce ? vec3(0.068, 0.098, 0.084) : crown.x > 10.5 ? vec3(0.074, 0.119, 0.028) : vec3(0.097, 0.145, 0.037), vSpecies);
  gl_Position = projectionMatrix * viewMatrix * vec4(vMetres / (toKm * 1000.0), 1.0);
}`;

const FRAGMENT = /* glsl */ `
${COMMON_GLSL}
uniform sampler2D leafMap;
uniform float closeUp;
varying vec3 vOut;
varying vec2 vUv;
varying vec3 vTint;
varying float vCard;
varying float vHigh;
varying float vKind;
varying float vSpecies;
varying float vOurs;
void main() {
  vec4 leaf = vCard > 0.5 ? texture2D(leafMap, vUv) : vec4(0.45, 0.0, 0.0, 1.0);
  // Mipmaps thin a cut-out; hold its coverage.
  if (leaf.a < 0.42) discard;
  // On the way down to the building single leaves come out of the twigs.
  float detail = closeUp * (1.0 - smoothstep(180.0, 650.0, distance(vMetres, cameraPosition * toKm * 1000.0)));
  vec4 fine = vec4(1.0);
  if (detail > 0.0) {
    vec2 at = vCard > 0.5 ? mat2(0.8, 0.6, -0.6, 0.8) * vUv * 2.7 : vMetres.xy * 0.45 + vMetres.zy * 0.31;
    fine = texture2D(leafMap, at);
    if (vCard > 0.5 && fine.a < 0.40 * detail && length(vUv - 0.5) > 0.16) discard;
  }
  vec3 normal = normalize(headed(vOut, vec3(0.0, 1.0, 0.0)) + vec3(0.0, 0.25, 0.0));
  float clump = texture2D(noiseMap, vMetres.xz * 0.37 + vMetres.y * 0.23).r;
  float dapple = texture2D(noiseMap, vMetres.xz * 0.93 - vMetres.y * 0.61).g;
  float tone = mix(0.42, 1.30, leaf.r) * (0.62 + 0.48 * clump + 0.30 * dapple);
  // Beech, lime, maple, walnut: from blue-green to olive, each tree its own.
  vec3 kind = mix(vec3(0.60, 0.80, 0.66), vec3(0.88, 0.82, 0.44), vKind);
  vec3 colour = vTint * tone * mix(kind * mix(0.84, 1.14, fract(vKind * 7.3)), vec3(0.61, 0.66, 1.0), vSpecies);
  colour *= mix(vec3(1.0), vec3(0.72, 0.68, 0.64) * mix(0.60, 1.40, fine.r * fine.a), detail);
  float deep = mix(0.42, 1.0, smoothstep(0.05, 0.75, vHigh)) * mix(0.60, 1.0, vCard);
  float shade = sunShadow(vMetres, normal, jitter(gl_FragCoord.xy));
  vec3 light = daylightOn(normal, deep * mix(0.7, 1.0, openSky(vMetres.xz)), shade * mix(0.35, 1.0, deep));
  // Light that has gone through the crown and the trees beside it.
  light += (ambient * 0.30 + sunLight * 0.035) * vec3(0.85, 1.05, 0.60) * deep;
  // Near enough to look into the crown, the sky shows between its leaves.
  light += detail * ambient * vec3(0.75, 0.88, 0.62) * mix(0.55, 1.0, deep);
  // Leaves glow a little when the sun stands behind them.
  vec3 ray = normalize(vMetres - cameraPosition * toKm * 1000.0);
  light += sunLight * vec3(0.55, 0.75, 0.18) * pow(max(0.0, dot(ray, toSun)), 3.0) * shade * 0.35 * vCard;
  gl_FragColor = finish(colour * light);
  // In the building's level no haze lies over the trees and beds beside the house.
  if (vOurs > 0.0) gl_FragColor.rgb = mix(gl_FragColor.rgb, clearAir(colour * light, cameraPosition * toKm, vMetres * 0.001), vOurs);
}`;

export interface Trees {
  meshes: Mesh[];
  casters: Mesh[];
  /** Everything within this many metres of the parcel gives way to the next level. */
  dispose(): void;
}

export async function createTrees(context: LevelContext, uniforms: Uniforms, shadow: SunShadow): Promise<Trees> {
  const response = await fetch(context.asset('city/trees.bin'), { signal: context.signal });
  if (!response.ok) throw new Error(`trees: ${response.status}`);
  const bytes = await response.arrayBuffer();
  const count = Math.floor(bytes.byteLength / STRIDE);
  const [wide, small] = [new Int16Array(bytes, 0, count * 6), new Uint8Array(bytes)];
  const tree = new Float32Array(count * 4);
  const crown = new Float32Array(count * 4);
  const tint = new Uint8Array(count * 4);
  let close = 0;
  let quarter = 0;
  for (let i = 0; i < count; i += 1) {
    const b = i * STRIDE;
    tree.set([wide[i * 6] / 30, wide[i * 6 + 1] / 30, wide[i * 6 + 2] / 30, small[b + 11] / 256], i * 4);
    crown.set([small[b + 6] / 6, small[b + 7] / 12, 0, 0], i * 4);
    tint.set([small[b + 8], small[b + 9], small[b + 10], 255], i * 4);
    const away = Math.hypot(tree[i * 4], tree[i * 4 + 2]);
    if (away < 210 && crown[i * 4] >= SMALL) close = i + 1;
    if (away < 480) quarter = i + 1;
  }
  const leaves = leafPicture();
  const own = { ...uniforms, leafMap: { value: leaves } };
  const material = new ShaderMaterial({ name: 'trees', side: DoubleSide, uniforms: own, vertexShader: VERTEX, fragmentShader: FRAGMENT, defines: { TAPS: 3 } });
  const shade = shadow.caster({ ...own }, `varying vec2 vUv; varying float vCard;\n${PLACE}\nvec3 place() { vUv = uv; vCard = out4.w; return crownAt(position) / (toKm * 1000.0); }`,
    'uniform sampler2D leafMap; varying vec2 vUv; varying float vCard; void cut() { if (vCard > 0.5 && texture2D(leafMap, vUv).a < 0.42) discard; }');
  const low = context.quality === 'low';
  const groups: Array<{ from: number; to: number; geometry: BufferGeometry }> = [
    { from: 0, to: close, geometry: crownGeometry(low ? 26 : 80, 1) },
    { from: close, to: quarter, geometry: crownGeometry(low ? 9 : 16, 0) },
    { from: quarter, to: count, geometry: crownGeometry(6, 0) },
  ];
  const geometries: InstancedBufferGeometry[] = [];
  const meshes: Mesh[] = [];
  const casters: Mesh[] = [];
  for (const { from, to, geometry } of groups) {
    const placed = new InstancedBufferGeometry();
    for (const name of ['position', 'uv', 'out4']) placed.setAttribute(name, geometry.getAttribute(name));
    placed.setAttribute('tree', new InstancedBufferAttribute(tree.subarray(from * 4, to * 4), 4));
    placed.setAttribute('crown', new InstancedBufferAttribute(crown.subarray(from * 4, to * 4), 4));
    placed.setAttribute('tint', new InstancedBufferAttribute(tint.subarray(from * 4, to * 4), 4, true));
    placed.instanceCount = to - from;
    geometries.push(placed);
    const mesh = new Mesh(placed, material);
    mesh.frustumCulled = false;
    mesh.name = 'trees';
    meshes.push(mesh);
    // Shadows reach 430 m; trees farther out cast none.
    if (from >= quarter) continue;
    const caster = new Mesh(placed, shade);
    caster.frustumCulled = false;
    casters.push(caster);
  }
  return {
    meshes,
    casters,
    dispose() {
      for (const geometry of geometries) geometry.dispose();
      for (const { geometry } of groups) geometry.dispose();
      leaves.dispose();
      material.dispose();
    },
  };
}
