/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** Sailing boats on a lake: small real shapes in real sizes, lit by the stop's sun, with a reflection and a wake. */
import { BufferAttribute, BufferGeometry, Color, Group, Mesh, PlaneGeometry, Vector3 } from 'three';
import { overlay, PICTURE_GLSL } from './overlay.js';
import { NOISE_GLSL } from './weather.js';

export interface Light {
  /** Unit vector to the sun, level axes. */
  toSun: Vector3;
  /** Scene-linear light on a white surface: from the sun straight on, and from the sky. */
  sun: Color;
  sky: Color;
  /** What distance fades to, and how much of it lies on the boat. */
  haze: Color;
  veil: number;
}

export interface Course {
  /** Metres in the scene's horizontal axes (x, z) at the start, direction in degrees (0 is +x, 90 is +z). */
  from: [number, number];
  heading: number;
  /** Metres per second, length of the way in metres before it starts again out of sight, and seconds it is ahead. */
  speed: number;
  way: number;
  ahead: number;
  /** Boat length in metres and heel in degrees. */
  length: number;
  heel: number;
  /** How far the boom swings out, degrees: about 17 across the wind, 65 and more with the wind from behind. */
  boom?: number;
}

type Point = [number, number, number];

/** Boat pointing at +x, 1 unit long, y up, waterline at 0. Colour in `color`, and how far light shines through in `thin`. */
function shape(boom: number): BufferGeometry {
  const position: number[] = [];
  const color: number[] = [];
  const thin: number[] = [];
  const quad = (a: Point, b: Point, c: Point, d: Point, paint: Point, through = 0): void => {
    for (const p of [a, b, c, a, c, d]) {
      position.push(...p);
      color.push(...paint);
      thin.push(through);
    }
  };
  const white: Point = [0.8, 0.79, 0.76];
  const teak: Point = [0.42, 0.29, 0.17];
  const cloth: Point = [0.86, 0.85, 0.82];
  // Hull: half a lens in plan, flared sides, a dark line at the water.
  const steps = 9;
  const beam = (s: number): number => 0.155 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.16 + s * 0.84)), 0.8);
  const at = (i: number, side: number, up: number): Point => {
    const s = i / steps;
    const flare = 0.72 + 0.28 * Math.min(1, up / 0.09);
    return [-0.5 + s, up * (1 + 0.35 * s * s), side * beam(s) * flare];
  };
  for (let i = 0; i < steps; i += 1) {
    for (const side of [-1, 1]) {
      quad(at(i, side, 0), at(i + 1, side, 0), at(i + 1, side, 0.022), at(i, side, 0.022), [0.05, 0.08, 0.13]);
      quad(at(i, side, 0.022), at(i + 1, side, 0.022), at(i + 1, side, 0.09), at(i, side, 0.09), white);
    }
    quad(at(i, -1, 0.088), at(i + 1, -1, 0.088), at(i + 1, 1, 0.088), at(i, 1, 0.088), i < 4 ? teak : white);
  }
  quad(at(0, -1, 0), at(0, 1, 0), at(0, 1, 0.09), at(0, -1, 0.09), white);
  quad([-0.1, 0.13, -0.06], [0.2, 0.115, -0.045], [0.2, 0.115, 0.045], [-0.1, 0.13, 0.06], white);
  for (const side of [-1, 1]) quad([-0.1, 0.08, side * 0.06], [0.2, 0.08, side * 0.045], [0.2, 0.115, side * 0.045], [-0.1, 0.13, side * 0.06], [0.2, 0.24, 0.28]);
  // Sails: full in the lower third, twisted towards the top. The wind comes from the side, so they swing out.
  const sail = (tack: Point, head: Point, clew: Point, belly: number): void => {
    const rows = 7;
    const columns = 4;
    const on = (r: number, c: number): Point => {
      const [v, u] = [r / rows, c / columns];
      const luff = tack.map((x, k) => x + (head[k] - x) * v) as Point;
      const leech = clew.map((x, k) => x + (head[k] - x) * v) as Point;
      const p = luff.map((x, k) => x + (leech[k] - x) * u) as Point;
      p[2] += Math.sin(Math.PI * Math.min(1, u * 1.15)) * belly * (1 - v) + u * v * (1 - v) * 0.1;
      return p;
    };
    for (let r = 0; r < rows; r += 1) for (let c = 0; c < columns; c += 1) quad(on(r, c), on(r, c + 1), on(r + 1, c + 1), on(r + 1, c), cloth, 1);
  };
  const swing = (from: Point, long: number, turn: number, up: number): Point => [from[0] - long * Math.cos(turn), up, long * Math.sin(turn)];
  const out = (boom * Math.PI) / 180;
  sail([0.07, 0.2, 0], [0.065, 1.32, 0.02], swing([0.07, 0, 0], 0.45, out, 0.2), 0.05);
  sail([0.47, 0.12, 0], [0.09, 1.12, 0.01], swing([0.47, 0, 0], 0.455, Math.min(0.24 + out * 0.25, 0.62), 0.15), 0.045);
  quad([0.064, 0.09, 0], [0.076, 0.09, 0], [0.072, 1.34, 0.02], [0.06, 1.34, 0.02], [0.35, 0.35, 0.36]);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(color), 3));
  geometry.setAttribute('thin', new BufferAttribute(new Float32Array(thin), 1));
  geometry.computeVertexNormals();
  return geometry;
}

const BOAT_VERTEX = /* glsl */ `
attribute float thin;
varying vec3 vNormalW, vPaint, vAt;
varying float vThin, vUp;
void main() {
  vPaint = color;
  vThin = thin;
  vUp = position.y;
  vNormalW = mat3(modelMatrix) * normal;
  vec4 at = modelMatrix * vec4(position, 1.0);
  vAt = at.xyz;
  gl_Position = projectionMatrix * viewMatrix * at;
}`;

/** `mirrored` is 1 for the reflection, which breaks up with the distance from the waterline. */
const BOAT_FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
${NOISE_GLSL}
uniform vec3 toSun, sun, sky, haze;
uniform float veil, strength, mirrored, time, shore;
varying vec3 vNormalW, vPaint, vAt;
varying float vThin, vUp;
void main() {
  if (mirrored > 0.5 ? onLand(shore) : behindPicture()) discard;
  vec3 n = normalize(vNormalW);
  vec3 eye = normalize(cameraPosition - vAt);
  if (dot(n, eye) < 0.0) n = -n;
  float facing = dot(n, toSun);
  // Sailcloth glows when the sun stands behind it.
  float lit = max(facing, 0.0) + vThin * 0.55 * max(-facing, 0.0);
  vec3 colour = vPaint * (sun * lit + sky * (0.72 + 0.28 * n.y));
  colour = mix(colour, haze, veil);
  float cover = strength;
  if (mirrored > 0.5) {
    float broken = drift(vec2(gl_FragCoord.x * 0.23, gl_FragCoord.y * 0.7 - time * 1.7));
    cover *= 0.42 * exp(-vUp * 2.6) * smoothstep(0.15, 0.75, broken + 0.35 * exp(-vUp * 5.0));
    colour *= 0.8;
  }
  gl_FragColor = vec4(colour * cover, 1.0 - cover);
}`;

/** Water behind a hull. x runs from the bow (0) backwards in boat lengths, y across. */
const WAKE_FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
${NOISE_GLSL}
uniform vec3 sun, sky;
uniform float strength, time, speed, foam, tail, shore;
varying vec2 vWake;
void main() {
  if (onLand(shore)) discard;
  float back = vWake.x, side = abs(vWake.y);
  if (back < 0.0) discard;
  // Two arms at the angle every wake has, 19.5 degrees, made of short waves that lie across them.
  float arm = (side - 0.05 - back * 0.30) / (0.05 + back * 0.05);
  float crest = 0.5 + 0.5 * sin((back * 0.8 + side * 1.5) * 9.0 + drift(vWake * 3.0) * 2.0);
  float arms = exp(-arm * arm) * crest * exp(-back * 0.42);
  // Turned water straight behind the stern, smoother and paler than the rest.
  float churn = drift(vec2(back * 7.0 - time * speed * 0.2, vWake.y * 26.0));
  float path = smoothstep(0.09 + back * 0.02, 0.02, side) * smoothstep(0.0, 0.25, back) * exp(-back * 0.5) * (0.45 + 0.8 * churn);
  float white = clamp((arms * 0.5 + path) * foam, 0.0, 1.0) * smoothstep(tail, tail * 0.6, back) * strength;
  gl_FragColor = vec4((sun * 0.42 + sky * 0.5) * white * 0.55, 1.0 - white * 0.6);
}`;

const WAKE_VERTEX = /* glsl */ `
varying vec2 vWake;
uniform float tail;
void main() {
  vWake = vec2((1.0 - uv.x) * tail - 0.02, (uv.y - 0.5) * tail * 0.8);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/** `scale`: metres to level units. `level`: height of the water in level units. */
export function sailing(courses: readonly Course[], light: Light, scale: number, level: number): { group: Group; update(time: number, strength: number): void; dispose(): void } {
  const LONG = 5;
  const water = new PlaneGeometry(LONG, LONG * 0.8).rotateX(-Math.PI / 2).translate(0.5 - LONG / 2, 0, 0);
  // Whatever is higher than this is not lake.
  const shared = { shore: { value: level + 0.6 * scale }, strength: { value: 0 }, time: { value: 0 }, sun: { value: light.sun }, sky: { value: light.sky } };
  const paint = (mirrored: number) => overlay({
    vertexShader: BOAT_VERTEX, fragmentShader: BOAT_FRAGMENT, vertexColors: true, depthTest: true, depthWrite: true,
    uniforms: { ...shared, toSun: { value: light.toSun }, haze: { value: light.haze }, veil: { value: light.veil }, mirrored: { value: mirrored } },
  });
  const [solid, mirror] = [paint(0), paint(1)];
  const group = new Group();
  const boats = courses.map((course) => {
    const geometry = shape(course.boom ?? 17);
    const wake = overlay({
      vertexShader: WAKE_VERTEX, fragmentShader: WAKE_FRAGMENT,
      uniforms: { ...shared, speed: { value: course.speed }, foam: { value: Math.min(1, course.speed * 0.2) }, tail: { value: LONG } },
    });
    const boat = new Group();
    const hull = new Mesh(geometry, solid);
    const image = new Mesh(geometry, mirror);
    image.scale.y = -1;
    const trail = new Mesh(water, wake);
    trail.renderOrder = 1;
    image.renderOrder = 2;
    hull.renderOrder = 3;
    boat.add(trail, image, hull);
    boat.scale.setScalar(course.length * scale);
    boat.rotation.y = (-course.heading * Math.PI) / 180;
    group.add(boat);
    return { course, boat, hull, image, wake, geometry };
  });
  return {
    group,
    update(time, strength) {
      shared.time.value = time;
      shared.strength.value = strength;
      for (const { course, boat, hull, image } of boats) {
        const gone = ((time + course.ahead) * course.speed) % course.way;
        // Far away at both ends of her way, where a boat is a few pixels, she comes and goes without a jump.
        boat.scale.setScalar(course.length * scale * Math.min(1, gone / 25, (course.way - gone) / 25) + 1e-6);
        const turn = (course.heading * Math.PI) / 180;
        boat.position.set((course.from[0] + Math.cos(turn) * gone) * scale, level, (course.from[1] + Math.sin(turn) * gone) * scale);
        // A gust leans her over and lets go again; the bow dips on another beat.
        const heel = course.heel * (1 + 0.25 * Math.sin(time * 0.53 + course.ahead) + 0.12 * Math.sin(time * 1.31));
        hull.rotation.x = (heel * Math.PI) / 180;
        hull.rotation.z = 0.012 * Math.sin(time * 0.9 + course.ahead * 2);
        image.rotation.x = -hull.rotation.x;
      }
    },
    dispose() {
      for (const boat of boats) boat.geometry.dispose();
      water.dispose();
      for (const material of [solid, mirror, ...boats.map((boat) => boat.wake)]) material.dispose();
    },
  };
}
