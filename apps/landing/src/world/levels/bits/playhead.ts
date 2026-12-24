/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Life at rest: a reading head runs along the source bytes, left to right like the parser, one byte after the other. */
import { type IUniform, Scene } from 'three';
import { PICTURE_GLSL, sheet } from '../../life/overlay.js';
import type { Life } from '../../life/types.js';
import { CELLS, CENTRE, FLOOR, SIDE } from './die.js';

const f = (v: number): string => (Number.isInteger(v) ? `${v}.0` : String(v));
const band = CELLS.filter(({ column }) => column === 1).map(({ z }) => z);
const MIDDLE = (Math.min(...band) + Math.max(...band)) / 2;
const HALF = (Math.max(...band) - Math.min(...band)) / 2 + 0.7;

const FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
uniform sampler2D uDie;
uniform float uHead;
uniform float uGlow;
void main() {
  float depth = depthHere();
  if (nothingAt(depth)) discard;
  vec3 at = placeAt(depth);
  float ahead = at.x - uHead;
  float beside = max(abs(at.z - ${f(MIDDLE)}) - ${f(HALF)}, 0.0);
  if (ahead > 3.0 || ahead < -26.0 || beside > 6.0) discard;
  // A byte lights up as the head stands on it, and cools slowly once it is read.
  float head = ahead > 0.0 ? smoothstep(1.1, 0.0, ahead) : exp(ahead * 1.1);
  float tail = ahead > 0.0 ? 0.0 : exp(ahead * 0.17);
  float in01 = step(beside, 0.0);
  vec4 map = texture2D(uDie, (at.xz - vec2(${f(CENTRE.x)}, ${f(CENTRE.z)})) / ${f(SIDE)} + 0.5);
  float top = smoothstep(-0.12, -0.03, at.y);
  float low = 1.0 - smoothstep(${f(FLOOR)} + 0.3, 0.0, at.y);
  vec3 warm = vec3(1.0, 0.66, 0.36);
  vec3 cool = vec3(0.80, 0.90, 1.0);
  vec3 light = warm * map.r * top * in01 * (0.26 * tail + 0.34 * head)
    + cool * head * in01 * (0.008 + 0.03 * top)
    + warm * (head * 0.03 + tail * 0.010) * low * exp(-beside * 2.2);
  gl_FragColor = vec4(light * uGlow, 1.0);
}
`;

/** Level units, seconds: from left of the frame at rest to right of it, then a rest. */
const FROM = -46;
const TO = 74;
const RUN = 17;
const REST = 5;

/** Place of the head at a time, null while it rests. It begins out of sight. */
function headAt(time: number): number | null {
  const since = time % (RUN + REST);
  return since < RUN ? FROM + ((TO - FROM) * since) / RUN : null;
}

export function buildPlayhead(die: IUniform): Life {
  const scene = new Scene();
  const light = sheet({ fragmentShader: FRAGMENT, uniforms: { uDie: die, uHead: { value: FROM }, uGlow: { value: 0 } } });
  scene.add(light);
  return {
    scene,
    update({ time, strength }) {
      const head = headAt(time);
      scene.visible = head !== null && strength > 0;
      light.material.uniforms.uHead.value = head ?? FROM;
      light.material.uniforms.uGlow.value = strength;
    },
    dispose() {
      light.geometry.dispose();
      light.material.dispose();
    },
  };
}
