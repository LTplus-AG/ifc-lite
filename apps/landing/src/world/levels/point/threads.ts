/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The red threads: from the point to its line, from that line to the one that cites it, and on up the chain. */
import { BufferAttribute, BufferGeometry, Color, Mesh, ShaderMaterial, Vector3 } from 'three';
import { idOf, type Field } from './field.js';
import type { Layout } from './layout.js';
import { BALL, EM, HERO_Z, RELIEF, SPHERE, surface } from './type.js';

interface Knot { x: number; v: number; h: number }

const LAMP = new Vector3(-34, 12, -9.5);

const place = ({ x, v, h }: Knot): Vector3 => {
  const { y, z, slope } = surface(v);
  return new Vector3(x, y + Math.cos(slope) * h, z - Math.sin(slope) * h);
};

/** At most this many arcs, counted from the point: beyond that they would only tangle in the distance. */
const LIMIT = 7;

/**
 * One arc per citation: from the id of a line to the place in the next line that names it. A relationship is left
 * where it names its relating object, and that arc ends on the object's own id.
 */
function arcs(field: Field, layout: Layout): Array<[Knot, Knot]> {
  const over = (scale: number): number => RELIEF * EM * scale * 1.2;
  const text = new Map(field.text.flat().map((line) => [idOf(line), line]));
  const cites = (line: number, id: number): boolean => new RegExp(`[(,]#${id}(?!\\d)`).test(text.get(line) ?? '');
  const out: Array<[Knot, Knot]> = [];
  const link = (from: number, start: string, to: number, end: string): void => {
    const a = layout.find(from, start);
    const b = layout.find(to, end);
    if (a && b) out.push([{ x: a.x, v: a.head, h: over(a.scale) }, { x: b.x, v: b.foot, h: over(b.scale) }]);
  };
  const own = layout.find(field.hero, `#${field.hero}`);
  if (own) out.push([{ x: BALL[0], v: HERO_Z - BALL[2], h: SPHERE }, { x: own.x, v: own.foot, h: over(own.scale) }]);
  for (let i = 1; i < field.chain.length; i += 1) {
    const [from, to] = [field.chain[i - 1], field.chain[i]];
    link(from, `#${from === field.hero || cites(to, from) ? from : to}`, to, `#${cites(to, from) ? from : to}`);
  }
  return out.slice(0, LIMIT);
}

/** One calm arc, higher the further it reaches. */
function span([a, b]: [Knot, Knot]): Knot[] {
  const reach = Math.hypot(b.x - a.x, b.v - a.v);
  const lift = 0.12 + reach * 0.105;
  const n = 56;
  return Array.from({ length: n + 1 }, (_, i) => {
    const s = i / n;
    return { x: a.x + (b.x - a.x) * s, v: a.v + (b.v - a.v) * s, h: a.h + (b.h - a.h) * s + 4 * s * (1 - s) * lift };
  });
}

const VERTEX = /* glsl */ `
attribute vec3 tangent3;
attribute vec2 side;
uniform float uPixel;
uniform float uWidth;
varying float vAcross;
varying float vRun;
varying float vFar;
varying float vThin;
void main() {
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  vec3 t = normalize((modelViewMatrix * vec4(tangent3, 0.0)).xyz);
  vec3 across = normalize(cross(t, normalize(view.xyz)));
  float far = length(view.xyz);
  float width = max(uWidth, far * uPixel * 0.55);
  vThin = clamp(uWidth / width, 0.35, 1.0);
  view.xyz += across * side.x * width;
  vAcross = side.x;
  vRun = side.y;
  vFar = far;
  gl_Position = projectionMatrix * view;
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uColour;
uniform float uDraw;
uniform float uAlpha;
uniform float uRound;
varying float vAcross;
varying float vRun;
varying float vFar;
varying float vThin;
void main() {
  if (vRun > uDraw) discard;
  float shade = mix(1.0, 0.45 + 0.55 * sqrt(max(1.0 - vAcross * vAcross, 0.0)), uRound);
  float soft = mix(1.0 - vAcross * vAcross, 1.0, uRound);
  float air = exp(-pow(max(vFar - 9.0, 0.0) / 30.0, 1.5));
  gl_FragColor = vec4(uColour * shade * mix(0.5, 1.0, air), uAlpha * soft * air * vThin);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function ribbon(paths: Vector3[][], starts: number[], total: number): BufferGeometry {
  const position: number[] = [];
  const tangent: number[] = [];
  const side: number[] = [];
  const index: number[] = [];
  paths.forEach((path, p) => {
    let run = starts[p];
    path.forEach((at, i) => {
      const t = path[Math.min(i + 1, path.length - 1)].clone().sub(path[Math.max(i - 1, 0)]).normalize();
      if (i) run += at.distanceTo(path[i - 1]);
      const base = position.length / 3;
      for (const s of [-1, 1]) {
        position.push(at.x, at.y, at.z);
        tangent.push(t.x, t.y, t.z);
        side.push(s, run / total);
      }
      if (i) index.push(base - 2, base - 1, base, base, base - 1, base + 1);
    });
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('tangent3', new BufferAttribute(new Float32Array(tangent), 3));
  geometry.setAttribute('side', new BufferAttribute(new Float32Array(side), 2));
  geometry.setIndex(index);
  return geometry;
}

export interface Threads {
  meshes: Mesh[];
  /** 0 nothing, 1 all the way to IfcProject. */
  draw(amount: number, strength: number, pixel: number): void;
  /** Before a picture is drawn: what is hidden then stays hidden in it. Shadows belong to mode 0 only. */
  show(amount: number, strength: number, mode: number): void;
  dispose(): void;
}

export function buildThreads(field: Field, layout: Layout): Threads {
  const knots = arcs(field, layout).map(span);
  const paths = knots.map((route) => route.map(place));
  const shadows = knots.map((route, r) => route.map((knot, i) => {
    const at = paths[r][i];
    const lamp = LAMP.clone().sub(at).normalize();
    const base = place({ ...knot, h: Math.min(knot.h, RELIEF * EM * 0.35) });
    const slide = Math.min(knot.h, 3) / Math.max(lamp.y, 0.1);
    return base.add(new Vector3(-lamp.x * slide, 0.004, -lamp.z * slide));
  }));
  const length = (path: Vector3[]): number => path.reduce((sum, at, i) => (i ? sum + at.distanceTo(path[i - 1]) : 0), 0);
  // They are drawn one after the other.
  const starts: number[] = [];
  const total = paths.reduce((sum, path) => (starts.push(sum), sum + length(path)), 0);
  const material = (colour: Color, width: number, alpha: number, round: number): ShaderMaterial =>
    new ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, side: 2,
      uniforms: {
        uColour: { value: colour }, uWidth: { value: width }, uAlpha: { value: alpha }, uRound: { value: round },
        uPixel: { value: 0.001 }, uDraw: { value: 1 },
      },
    });
  const red = new Mesh(ribbon(paths, starts, total), material(new Color(0.80, 0.012, 0.014), 0.0085, 1, 1));
  const dark = new Mesh(ribbon(shadows, starts, total), material(new Color(0, 0, 0), 0.03, 0.5, 0));
  dark.renderOrder = 1;
  red.renderOrder = 2;
  const meshes = [dark, red];
  for (const mesh of meshes) mesh.frustumCulled = false;
  return {
    meshes,
    draw(amount, strength, pixel) {
      for (const mesh of meshes) {
        const { uniforms } = mesh.material as ShaderMaterial;
        uniforms.uDraw.value = amount;
        uniforms.uPixel.value = pixel;
        uniforms.uAlpha.value = strength * (mesh === red ? 1 : 0.5);
      }
    },
    show(amount, strength, mode) {
      for (const mesh of meshes) mesh.visible = amount > 0 && strength > 0 && (mesh === red || mode === 0);
    },
    dispose() {
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        (mesh.material as ShaderMaterial).dispose();
      }
    },
  };
}
