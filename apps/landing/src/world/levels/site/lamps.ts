/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * City lights, one point per lamp, at their real places. From far above they could be bits in a memory.
 * They go out one by one as the sun comes up.
 *
 * File: little endian, 8 bytes a lamp: x and z as uint16 across +-reach, height as uint16 (quarter metres above
 * -10 km), strength and warmth as uint8.
 */
import { AdditiveBlending, Box3, BufferAttribute, BufferGeometry, Points, ShaderMaterial, type Texture, Vector4 } from 'three';
import type { LevelContext } from '../../contract.js';
import { DAYLIGHT_GLSL, type DaylightUniforms } from './daylight.js';
import { MIST_GLSL } from './mist.js';

const STRIDE = 8;

const VERTEX = /* glsl */ `
${DAYLIGHT_GLSL}
${MIST_GLSL}
uniform float spread, pixels, fade, gain, high, rim, space;
/** Middle and half width of the rectangle the lamps were counted in, as shares of the reach. */
uniform vec4 counted;
attribute vec2 glowing;
varying vec3 vColour;
void main() {
  float own = fract(sin(dot(position.xz, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 km = position * spread;
  vec3 eye = cameraPosition * toKm;
  float far = distance(eye, km);
  float off = smoothstep(own * 0.8, own * 0.8 + 0.2, lampLight);
  // From space the curve of the picture on the bit (world/bits/night.py): weak lamps count there too.
  float strength = mix(glowing.x * glowing.x * glowing.x * 3.4 + 0.07, glowing.x * glowing.x * 4.0 + 0.12, space);
  // Villages far from the city burn lower, so the eye goes to the lake.
  strength *= mix(1.0, 0.5, smoothstep(4.0, 13.0, length(km.xz)));
  // The two sets of lamps blend into each other, and the outer one thins out before the land ends.
  // From space the sides of the rectangle would show: there they thin out one by one, as in world/bits/night.py.
  vec2 aside = abs(position.xz - counted.xy) / counted.zw;
  float inside = clamp((clamp((1.0 - max(aside.x, aside.y)) / 0.3, 0.0, 1.0) - own * 0.8) / 0.2, 0.0, 1.0);
  strength *= mix(1.0 - smoothstep(rim * 0.62, rim * 0.96, length(km.xz)), 1.0, step(100.0, rim) * smoothstep(230.0, 420.0, eye.y));
  strength *= mix(1.0, inside, space * step(100.0, rim));
  // Drawn a little towards the eye, so the ground a lamp stands on does not cut it in half.
  vec3 before = km + (eye - km) * min(0.5, 0.05 / far);
  gl_Position = projectionMatrix * viewMatrix * vec4(before / toKm, 1.0);
  float size = pixels * 0.034 * (0.5 + 0.5 * strength) / far;
  float drawn = clamp(size, mix(1.25, pixels * (0.0024 + 0.0014 * min(strength, 1.6)), space * step(100.0, rim)), 9.0);
  // A lamp smaller than a pixel keeps its light, not its size.
  float keep = min(1.0, (size * size) / (drawn * drawn) * 2.2);
  // From space every town still shows as a spark, as on the bit the camera falls out of.
  keep = mix(keep, max(keep, high), space) * (1.0 + 0.8 * space * step(100.0, rim));
  // Seen along the ground, a whole plain of lamps falls into one line: each gives less.
  keep *= mix(1.0, mix(0.16, 1.0, smoothstep(0.10, 0.50, (eye.y - km.y) / far)), space);
  gl_PointSize = drawn;
  // Gold as on the bit at first, sodium orange and white once the towns are close.
  vec3 warm = mix(mix(vec3(1.0, 0.70, 0.42), vec3(1.0, 0.40, 0.10), glowing.y), vec3(1.0, 0.66, 0.26), 0.75 * space);
  float twinkle = 1.0 + 0.12 * sin(clockTime * (2.0 + 3.0 * own) + own * 40.0);
  float air = max(exp(-far * 0.006), 0.25 + 0.6 * space);
  // Under the mist a lamp is a faint bloom, not a point.
  air *= 1.0 - 0.85 * min(1.0, mistDepth(km.xz) * mistAmount * 1.6) * smoothstep(0.17, 0.05, km.y);
  vColour = warm * strength * keep * off * gain * fade * twinkle * air;
}`;

const FRAGMENT = /* glsl */ `
varying vec3 vColour;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  gl_FragColor = vec4(vColour * exp(-dot(p, p) * 3.2), 1.0);
}`;

export interface MistMaps {
  [name: string]: { value: Texture };
  mistNoise: { value: Texture };
  mistMap: { value: Texture };
}

export interface Lamps {
  points: Points<BufferGeometry, ShaderMaterial>;
  /** fade 0..1; space is 1 while the country lies below like a map. */
  update(state: { fade: number; space: number }): void;
  dispose(): void;
}

export async function createLamps(context: LevelContext, path: string, reach: number, gain: number, uniforms: DaylightUniforms, mist: MistMaps): Promise<Lamps> {
  const response = await fetch(context.asset(path), { signal: context.signal });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const bytes = await response.arrayBuffer();
  const count = Math.floor(bytes.byteLength / STRIDE);
  const [wide, small] = [new Uint16Array(bytes, 0, count * 4), new Uint8Array(bytes)];
  const position = new Float32Array(count * 3);
  const glowing = new Uint8Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    const at = i * STRIDE;
    position[i * 3] = (wide[i * 4] / 65535) * 2 - 1;
    position[i * 3 + 1] = (wide[i * 4 + 2] / 4000 - 10) / reach;
    position[i * 3 + 2] = (wide[i * 4 + 1] / 65535) * 2 - 1;
    glowing.set([small[at + 6], small[at + 7]], i * 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('glowing', new BufferAttribute(glowing, 2, true));
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox ?? new Box3();
  const material = new ShaderMaterial({
    name: 'lamps',
    uniforms: {
      ...uniforms, ...mist,
      spread: { value: reach }, pixels: { value: 1000 }, fade: { value: 1 }, gain: { value: gain }, rim: { value: reach }, space: { value: 1 },
      counted: { value: new Vector4((min.x + max.x) / 2, (min.z + max.z) / 2, (max.x - min.x) / 2, (max.z - min.z) / 2) },
      // The near set is dense: it keeps less, or the city would be one white spot.
      high: { value: reach > 100 ? 0.8 : 0.16 },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 5;
  // Measured for the picture being drawn: a value kept from the draw before would be that of the small warm-up picture.
  points.onBeforeRender = (renderer, _scene, camera) => {
    const height = renderer.getRenderTarget()?.height ?? renderer.domElement.height;
    material.uniforms.pixels.value = (height * camera.projectionMatrix.elements[5]) / 2;
    material.uniformsNeedUpdate = true;
  };
  return {
    points,
    update({ fade, space }) {
      points.visible = fade > 0.002;
      material.uniforms.fade.value = fade;
      material.uniforms.space.value = space;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
