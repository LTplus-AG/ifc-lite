/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Life at rest: now and then a pulse runs up the threads, from the point to whoever cites it, and on. */
import { type BufferGeometry, Mesh, Scene } from 'three';
import type { Life } from '../../life/types.js';
import { overlay, PICTURE_GLSL } from '../../life/overlay.js';

const VERTEX = /* glsl */ `
attribute vec3 tangent3;
attribute vec2 side;
uniform float uWidth;
uniform float uPixel;
varying vec2 vSide;
varying float vFar;
void main() {
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  vec3 across = normalize(cross(normalize((modelViewMatrix * vec4(tangent3, 0.0)).xyz), normalize(view.xyz)));
  vFar = length(view.xyz);
  view.xyz += across * side.x * max(uWidth, vFar * uPixel * 1.2);
  vSide = side;
  gl_Position = projectionMatrix * view;
}
`;

const FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
uniform float uHead;
uniform float uGlow;
varying vec2 vSide;
varying float vFar;
void main() {
  // Behind the ball it is out of sight. The letters are too low to matter.
  float depth = depthHere();
  if (!nothingAt(depth) && distance(placeAt(depth), cameraPosition) < vFar - 0.3) discard;
  // A short bright head and a tail that cools behind it.
  float behind = uHead - vSide.y;
  float tail = behind < 0.0 ? exp(behind * 220.0) : exp(-behind * 26.0);
  float soft = pow(max(1.0 - vSide.x * vSide.x, 0.0), 2.0);
  float air = exp(-pow(max(vFar - 9.0, 0.0) / 30.0, 1.5));
  vec3 colour = mix(vec3(1.0, 0.05, 0.02), vec3(1.0, 0.26, 0.11), tail * tail);
  gl_FragColor = vec4(colour * tail * soft * air * uGlow, 1.0);
}
`;

/** A number per pulse, always the same one. */
const chance = (n: number): number => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Seconds a pulse takes, and from the start of one to the start of the next. */
const RUN = 4.2;
const EVERY = 7.5;

/** Where the pulse is at a time: 0 at the point, 1 at the far end, and how bright. */
function pulseAt(time: number): { head: number; glow: number } {
  const n = Math.floor(time / EVERY);
  const since = time - n * EVERY - 0.8 - chance(n) * (EVERY - RUN - 0.8);
  const run = RUN * (0.8 + 0.2 * chance(n + 50));
  if (since <= 0 || since >= run) return { head: 0, glow: 0 };
  const s = since / run;
  return { head: s ** 1.4 * 1.08, glow: Math.min(1, s * 9) * Math.min(1, (1 - s) * 4) * (0.7 + 0.3 * chance(n + 90)) };
}

export interface Pulse { life: Life; along(thread: BufferGeometry, ground: BufferGeometry): void }

/** `along` takes the ribbons of the threads and of their shadows, and does not own them. */
export function buildPulse(pixel: { value: number }): Pulse {
  const scene = new Scene();
  const material = (width: number) =>
    overlay({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { uWidth: { value: width }, uPixel: pixel, uHead: { value: 0 }, uGlow: { value: 0 } } });
  const spark = new Mesh<BufferGeometry>(undefined, material(0.02));
  const ground = new Mesh<BufferGeometry>(undefined, material(0.34));
  const own = [spark.geometry, ground.geometry];
  for (const mesh of [ground, spark]) {
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  const uniforms = [spark, ground].map((mesh) => (mesh.material as ReturnType<typeof material>).uniforms);
  return {
    along(thread, shadow) {
      spark.geometry = thread;
      ground.geometry = shadow;
    },
    life: {
      scene,
      update({ time, strength }) {
        const { head, glow } = pulseAt(time);
        uniforms.forEach((uniform, i) => {
          uniform.uHead.value = head;
          uniform.uGlow.value = glow * strength * (i ? 0.05 : 2.6);
        });
        scene.visible = glow * strength > 0;
      },
      dispose() {
        for (const geometry of own) geometry.dispose();
        for (const mesh of [spark, ground]) (mesh.material as ReturnType<typeof material>).dispose();
      },
    },
  };
}
