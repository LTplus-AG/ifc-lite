/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Hairlines and vertex points of constant width on screen, drawn as quads in one call each. */
import {
  Color,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Float32BufferAttribute,
  Mesh,
  ShaderMaterial,
  Vector2,
  Vector4,
  type IUniform,
} from 'three';
import { SUNKEN } from '../bolt/surface.js';
import type { Edge, Triple } from './edges.js';

const SHARED = /* glsl */ `
uniform vec2 frame;      // pixels
uniform float reach;     // mm round the hero vertex that have become triangles
uniform float fade;
uniform float nearest;   // closest distance in front of the eye that is still drawn
float ramp(float a, float b, float x) { return smoothstep(a, b, x); }
/** Lines step back with distance from the hero vertex: the far ones only say that they go on. */
float near(vec3 p) { return mix(1.0, 0.22, ramp(3.0, 11.0, length(p))); }
float awake(vec3 p) { return 1.0 - ramp(reach - 2.2, reach, length(p)); }
/** Widths are given for a picture 900 pixels tall. */
float pixels(float w) { return w * max(frame.y / 900.0, 0.75); }
/** Slightly towards the eye, so a line wins over the faces it borders. */
vec4 lift(vec3 p) { return modelViewMatrix * vec4(p, 1.0) * vec4(vec3(0.9985), 1.0); }
`;

const LINE_VERTEX = /* glsl */ `
${SHARED}
attribute vec3 from, to, smoothFrom, smoothTo;
attribute float kind;
varying float vAcross, vHalf, vKind, vAlpha, vHeight;
void main() {
  vec3 p = mix(smoothFrom, from, awake(from));
  vec3 q = mix(smoothTo, to, awake(to));
  vec4 a = lift(p), b = lift(q);
  // The camera ends a hair above the surface: cut what runs past it instead of folding it over.
  if (a.z > -nearest && b.z > -nearest) { gl_Position = vec4(0.0, 0.0, 0.0, 0.0); return; }
  if (a.z > -nearest) a = mix(a, b, (a.z + nearest) / (a.z - b.z));
  if (b.z > -nearest) b = mix(b, a, (b.z + nearest) / (b.z - a.z));
  vec4 ca = projectionMatrix * a, cb = projectionMatrix * b;
  vec2 along = (cb.xy / cb.w - ca.xy / ca.w) * frame;
  along = length(along) > 1e-5 ? normalize(along) : vec2(1.0, 0.0);
  float width = pixels(kind > 1.5 ? 2.1 : kind > 0.5 ? 1.15 : 0.85);
  // Never thinner than a pixel; below that a line gets paler instead, or it would break up.
  vHalf = max(width, 1.0) * 0.5;
  vec4 c = mix(ca, cb, position.x);
  float grow = vHalf + 0.75;
  c.xy += (vec2(-along.y, along.x) * position.y + along * (position.x * 2.0 - 1.0) * 0.5) * grow * 2.0 / frame * c.w;
  gl_Position = c;
  vAcross = position.y * grow;
  vHeight = mix(p.y, q.y, position.x);
  vKind = kind;
  vec3 middle = mix(from, to, 0.5);
  vAlpha = min(width, 1.0) * fade * (kind > 1.5
    ? ramp(reach * 1.5 + 0.01, reach * 1.5 - 3.0, length(middle))
    : mix(awake(from) * near(from), awake(to) * near(to), position.x) * (kind > 0.5 ? 0.85 : 0.34));
}`;

const LINE_FRAGMENT = /* glsl */ `
uniform vec3 ink, red;
uniform float sink;
${SUNKEN}
varying float vAcross, vHalf, vKind, vAlpha, vHeight;
void main() {
  float cover = clamp(vHalf + 0.5 - abs(vAcross), 0.0, 1.0);
  gl_FragColor = vec4(vKind > 1.5 ? red : ink, cover * vAlpha * (1.0 - sink * sunken(vHeight)));
}`;

const DOT_VERTEX = /* glsl */ `
${SHARED}
uniform float sink;
${SUNKEN}
attribute vec3 at;
varying vec2 vCorner;
varying float vRadius, vAlpha;
void main() {
  vec4 view = lift(at);
  vRadius = pixels(1.9);
  vCorner = position.xy * (vRadius + 1.0);
  vec4 c = projectionMatrix * view;
  c.xy += vCorner * 2.0 / frame * c.w;
  gl_Position = view.z > -nearest ? vec4(0.0) : c;
  vAlpha = awake(at) * near(at) * fade * (1.0 - sink * sunken(at.y));
}`;

const DOT_FRAGMENT = /* glsl */ `
uniform vec3 ink;
varying vec2 vCorner;
varying float vRadius, vAlpha;
void main() {
  gl_FragColor = vec4(ink, clamp(vRadius + 0.5 - length(vCorner), 0.0, 1.0) * vAlpha);
}`;

const viewport = new Vector4();

export interface Wires {
  meshes: Mesh[];
  set(reach: number, fade: number, nearest: number, sink: number): void;
  dispose(): void;
}

/** `ink` and `red` are scene-linear. Positions are level units about the hero vertex. */
export function buildWires(edges: readonly Edge[], points: readonly Triple[], ink: Color, red: Color): Wires {
  const uniforms: Record<string, IUniform> = {
    frame: { value: new Vector2(1, 1) },
    reach: { value: 0 },
    fade: { value: 1 },
    sink: { value: 0 },
    nearest: { value: 0.1 },
    ink: { value: ink },
    red: { value: red },
  };
  const material = (vertexShader: string, fragmentShader: string): ShaderMaterial =>
    new ShaderMaterial({ vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, side: DoubleSide });

  const lines = new InstancedBufferGeometry();
  lines.setAttribute('position', new Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
  lines.setIndex([0, 1, 2, 0, 2, 3]);
  // The red curve is drawn last, over the hairlines that end on it.
  const sorted = [...edges].sort((a, b) => a.kind - b.kind);
  const put = (name: string, pick: (edge: Edge) => Triple): void => {
    lines.setAttribute(name, new InstancedBufferAttribute(new Float32Array(sorted.flatMap(pick)), 3));
  };
  put('from', (e) => e.a);
  put('to', (e) => e.b);
  put('smoothFrom', (e) => e.smoothA);
  put('smoothTo', (e) => e.smoothB);
  lines.setAttribute('kind', new InstancedBufferAttribute(new Float32Array(sorted.map((e) => e.kind)), 1));
  lines.instanceCount = sorted.length;

  const dots = new InstancedBufferGeometry();
  dots.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  dots.setIndex([0, 1, 2, 0, 2, 3]);
  dots.setAttribute('at', new InstancedBufferAttribute(new Float32Array(points.flat()), 3));
  dots.instanceCount = points.length;

  const meshes = [new Mesh(lines, material(LINE_VERTEX, LINE_FRAGMENT)), new Mesh(dots, material(DOT_VERTEX, DOT_FRAGMENT))];
  meshes.forEach((mesh, i) => {
    mesh.frustumCulled = false;
    mesh.renderOrder = 2 + i;
    mesh.onBeforeRender = (renderer) => {
      renderer.getCurrentViewport(viewport);
      (uniforms.frame.value as Vector2).set(viewport.z, viewport.w);
    };
  });
  return {
    meshes,
    set(reach, fade, nearest, sink) {
      uniforms.sink.value = sink;
      uniforms.reach.value = reach;
      uniforms.fade.value = fade;
      uniforms.nearest.value = nearest;
      for (const mesh of meshes) mesh.visible = fade > 0 && reach > 0;
    },
    dispose() {
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        (mesh.material as ShaderMaterial).dispose();
      }
    },
  };
}
