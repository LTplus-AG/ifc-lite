/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** A paddle steamer under way: hull from steamer.bin, the wave pattern every ship draws, and the wash of two wheels. */
import { BufferAttribute, BufferGeometry, Color, Group, InterleavedBuffer, InterleavedBufferAttribute, Mesh, PlaneGeometry, type ShaderMaterial } from 'three';
import type { LevelContext } from '../contract.js';
import type { Light } from './boats.js';
import { overlay, PICTURE_GLSL } from './overlay.js';
import { NOISE_GLSL } from './weather.js';

/** Bytes per corner in the file of bake/steamer.py. */
const STRIDE = 10;
/** Scene-linear colours, in the order of PAINTS there. */
const PAINTS = [
  0.78, 0.77, 0.73, 0.030, 0.034, 0.045, 0.62, 0.42, 0.13, 0.030, 0.040, 0.050, 0.34, 0.235, 0.145, 0.70, 0.66, 0.55,
  0.66, 0.50, 0.20, 0.022, 0.022, 0.024, 0.24, 0.115, 0.050, 0.45, 0.45, 0.44, 0.26, 0.27, 0.29,
];

const HULL_VERTEX = /* glsl */ `
attribute float paint;
attribute vec2 light;
uniform vec3 paints[11];
varying vec3 vPaint;
varying vec2 vLight;
varying float vUp, vGlass;
void main() {
  int index = int(paint * 255.0 + 0.5);
  vPaint = paints[index];
  vGlass = index == 3 ? 1.0 : 0.0;
  vLight = light;
  vec3 metres = position * 163.835;
  vUp = metres.y;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(metres, 1.0);
}`;

const HULL_FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
${NOISE_GLSL}
uniform vec3 sun, sky, haze;
uniform float veil, strength, mirrored, time, shore;
varying vec3 vPaint;
varying vec2 vLight;
varying float vUp, vGlass;
void main() {
  if (mirrored > 0.5 ? onLand(shore) : behindPicture()) discard;
  vec3 colour = vPaint * (sun * vLight.x + sky * vLight.y) + vGlass * sky * 0.22 * vLight.y;
  colour = mix(colour, haze, veil);
  float cover = strength;
  if (mirrored > 0.5) {
    float broken = drift(vec2(gl_FragCoord.x * 0.11, gl_FragCoord.y * 0.55 - time * 1.9));
    cover *= 0.34 * exp(-vUp * 0.16) * smoothstep(0.2, 0.7, broken + 0.4 * exp(-vUp * 0.5));
    colour *= vec3(0.62, 0.72, 0.74);
  }
  gl_FragColor = vec4(colour * cover, 1.0 - cover);
}`;

/** Plane behind the ship in her own axes, metres: x forward from midships, z to starboard. */
const [ASTERN, AHEAD, ABEAM] = [330, 34, 150];

const SEA_VERTEX = /* glsl */ `
varying vec2 vAt;
void main() {
  vAt = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SEA_FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
${NOISE_GLSL}
uniform vec3 sun, sky;
uniform vec2 sunward;
uniform float strength, time, speed, shore;
varying vec2 vAt;

/**
 * Slope towards the sun of Kelvin's ship waves: at any place behind the bow exactly two wave trains stand still
 * against the ship, a long one across her course and a short one along the arms.
 */
float ship(vec2 p, vec2 ruffle, float k0, float pixel) {
  float x = p.x, y = abs(p.y);
  if (x <= 0.5) return 0.0;
  float inner = x * x - 8.0 * y * y;
  if (inner <= 0.0) return 0.0;
  float root = sqrt(inner), slope = 0.0;
  for (int i = 0; i < 2; i++) {
    float t = y < 0.05 ? (i == 0 ? 0.0 : 1e3) : (x + (i == 0 ? -root : root)) / (4.0 * y);
    float turn = sqrt(1.0 + t * t);
    // Waves shorter than two pixels, or than the hull can raise, are left out.
    float k = k0 * (1.0 + t * t);
    float drawn = smoothstep(2.1, 0.8, k * pixel) * smoothstep(8.0, 2.0, 1.0 + t * t);
    vec2 along = vec2(1.0, t * sign(p.y)) / turn;
    float phase = k0 * (x + y * t) * turn + (i == 0 ? 0.785 : -0.785) + ruffle.x * (i == 0 ? 0.6 : 1.7);
    slope += drawn * sin(phase) * dot(along, sunward) * (i == 0 ? 0.55 : 1.0) * sqrt(turn);
  }
  // Highest along the arms, dying away astern.
  float arm = y / (x * 0.3536);
  return slope * (0.35 + 0.65 * smoothstep(0.55, 0.97, arm)) * smoothstep(1.0, 0.985, arm) / sqrt(1.0 + x * 0.022);
}

void main() {
  if (onLand(shore)) discard;
  float pixel = length(fwidth(vAt)) * 0.7;
  float k0 = 9.81 / (speed * speed);
  vec2 sway = vec2(drift(vAt * 0.035 + time * 0.02), drift(vAt.yx * 0.035 - time * 0.02)) * 3.0;
  // The lake's own waves were there first. They bend the ship's and hide some of them.
  vec2 water = vec2(vAt.x + time * speed, vAt.y);
  vec2 ruffle = vec2(drift(water * 0.085 + 3.0), drift(water * vec2(0.05, 0.11) + sway)) * 2.0 - 1.0;
  float slope = ship(vec2(30.0 - vAt.x, vAt.y), ruffle, k0, pixel) + 0.5 * ship(vec2(-24.0 - vAt.x, vAt.y), ruffle, k0, pixel);
  slope *= clamp(0.75 + 1.1 * ruffle.y, 0.1, 1.5);
  // The wheels throw two white streams that widen, join behind the stern and stay as a pale smooth road.
  float back = 0.5 - vAt.x;
  float wide = 1.9 + 0.055 * max(back, 0.0);
  float centre = mix(5.2, 3.4, smoothstep(10.0, 120.0, back));
  float off = (abs(vAt.y) - centre) / wide;
  // The foam stays where it was made, so it runs past the ship.
  float foam = 0.55 * drift(water * vec2(0.55, 1.1) + sway) + 0.45 * drift(water * vec2(1.7, 2.6));
  float age = max(back, 0.0) / speed;
  float stream = exp(-off * off * 1.6) * smoothstep(-3.0, 2.0, back);
  float white = stream * smoothstep(0.25 + 0.012 * age, 0.66 + 0.010 * age, foam + 0.30 * exp(-age * 0.35)) * exp(-age * 0.040);
  // Bow wave: a curl close to the stem.
  float stem = 30.5 - vAt.x;
  float curl = abs(vAt.y) - (0.35 + 0.30 * stem);
  white += 0.7 * exp(-curl * curl * 2.2) * smoothstep(0.0, 2.0, stem) * exp(-stem * 0.13) * (0.5 + foam);
  float aside = vAt.y / (5.0 + 0.05 * max(back, 0.0));
  float road = exp(-aside * aside) * smoothstep(20.0, 50.0, back) * exp(-age * 0.03);
  float rim = smoothstep(${ABEAM.toFixed(1)}, ${(ABEAM * 0.7).toFixed(1)}, abs(vAt.y)) * smoothstep(${ASTERN.toFixed(1)}, ${(ASTERN * 0.55).toFixed(1)}, -vAt.x);
  white = clamp(white, 0.0, 1.0) * rim * strength;
  float wave = slope * rim * strength;
  float stays = clamp(1.0 + 0.7 * wave - 0.10 * road * rim * strength, 0.35, 1.8);
  vec3 lit = sun * 0.32 + sky * 0.85;
  vec3 glint = (sun * 0.030 + sky * 0.05) * max(wave, 0.0) + sky * 0.035 * road * rim * strength;
  gl_FragColor = vec4(glint * (1.0 - white) + lit * 0.72 * white, stays * (1.0 - white));
}`;

function read(buffer: ArrayBuffer): BufferGeometry {
  const count = new DataView(buffer).getUint32(0, true);
  const body = buffer.slice(4);
  const geometry = new BufferGeometry();
  const shorts = new InterleavedBuffer(new Int16Array(body), STRIDE / 2);
  const bytes = new InterleavedBuffer(new Uint8Array(body), STRIDE);
  geometry.setAttribute('position', new InterleavedBufferAttribute(shorts, 3, 0, true));
  geometry.setAttribute('paint', new InterleavedBufferAttribute(bytes, 1, 6, true));
  geometry.setAttribute('light', new InterleavedBufferAttribute(bytes, 2, 7, true));
  const index = new Uint16Array((count / 4) * 6);
  for (let face = 0; face < count / 4; face += 1) index.set([0, 1, 2, 0, 2, 3].map((k) => face * 4 + k), face * 6);
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

export interface Passage {
  /** Metres in the scene's horizontal axes (x, z), midships at second 0. */
  at: [number, number];
  /** Degrees, 0 is +x and 90 is +z. The shadows in steamer.bin belong to this one. */
  heading: number;
  speed: number;
  /** Metres she runs before she starts over, and where that begins, both out of the picture. */
  way: number;
  behind: number;
}

interface Steamer {
  group: Group;
  update(time: number, strength: number): void;
  dispose(): void;
}

/** `scale`: metres to level units. `level`: height of the water in level units. */
export async function steamer(context: LevelContext, passage: Passage, light: Light, scale: number, level: number): Promise<Steamer> {
  const response = await fetch(context.asset('life/steamer.bin'), { signal: context.signal });
  if (!response.ok) throw new Error(`steamer.bin: ${response.status}`);
  const geometry = read(await response.arrayBuffer());
  const shared = { shore: { value: level + 0.6 * scale }, strength: { value: 0 }, time: { value: 0 }, sun: { value: light.sun }, sky: { value: light.sky } };
  const paints = Array.from({ length: PAINTS.length / 3 }, (_, i) => new Color(...(PAINTS.slice(i * 3, i * 3 + 3) as [number, number, number])));
  const paint = (mirrored: number): ShaderMaterial => overlay({
    vertexShader: HULL_VERTEX, fragmentShader: HULL_FRAGMENT, depthTest: true, depthWrite: true,
    uniforms: { ...shared, paints: { value: paints }, haze: { value: light.haze }, veil: { value: light.veil }, mirrored: { value: mirrored } },
  });
  const turn = (passage.heading * Math.PI) / 180;
  // The sun's bearing in the ship's own axes.
  const [east, south] = [light.toSun.x, light.toSun.z];
  const sunward = [Math.cos(turn) * east + Math.sin(turn) * south, -Math.sin(turn) * east + Math.cos(turn) * south];
  const size = Math.hypot(...sunward) || 1;
  const sea = new PlaneGeometry(ASTERN + AHEAD, 2 * ABEAM).rotateX(-Math.PI / 2).translate((AHEAD - ASTERN) / 2, 0, 0);
  const waves = overlay({
    vertexShader: SEA_VERTEX, fragmentShader: SEA_FRAGMENT,
    uniforms: { ...shared, speed: { value: passage.speed }, sunward: { value: sunward.map((v) => v / size) } },
  });
  const [hull, image, water] = [new Mesh(geometry, paint(0)), new Mesh(geometry, paint(1)), new Mesh(sea, waves)];
  image.scale.y = -1;
  water.position.y = 0.05;
  [water, image, hull].forEach((mesh, i) => { mesh.renderOrder = i + 4; mesh.frustumCulled = false; });
  const group = new Group();
  group.add(water, image, hull);
  group.scale.setScalar(scale);
  group.rotation.y = -turn;
  return {
    group,
    update(time, strength) {
      shared.time.value = time;
      const run = (time * passage.speed + passage.behind) % passage.way;
      const gone = run - passage.behind;
      // She comes out of the far haze.
      shared.strength.value = strength * Math.min(1, run / 90);
      group.position.set((passage.at[0] + Math.cos(turn) * gone) * scale, level, (passage.at[1] + Math.sin(turn) * gone) * scale);
      hull.rotation.x = 0.006 * Math.sin(time * 0.62);
      hull.rotation.z = 0.0022 * Math.sin(time * 0.47 + 1);
    },
    dispose() {
      geometry.dispose();
      sea.dispose();
      for (const mesh of [hull, image, water]) mesh.material.dispose();
    },
  };
}
