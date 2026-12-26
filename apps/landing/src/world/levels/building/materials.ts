/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shaders for surfaces whose finished light is baked: they look it up and add what depends on the eye (reflections
 * in glass, haze). Everything that leaves the ground when the storeys part shares one displacement, `raise()`.
 *
 * What tells one mesh from the next is a value here, never a define: each define makes a program of its own, and the more
 * of them there are to build, the later the next level comes. `building` and `storey` share six; ../programs.test.ts counts them.
 */
import anchors from '../../../../world/anchors.json';
import { DIRECTIONS } from '../../shaders/common.js';
import { Color, CustomBlending, DoubleSide, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, type Texture, Vector2, Vector3 } from 'three';

/** Shared by all materials of one level; the level changes the values, never the objects. */
export interface Motion {
  /** 0: the building stands whole. 1: everything above the section plane is gone. */
  lift: { value: number };
  /** 1 outside the photograph, where the lake is a plain sheet. */
  whole: { value: number };
  hazeColor: { value: Color };
  /** Height in the level's axes above which nothing stands yet; far up once the house is finished. */
  cut: { value: number };
  /** Share that is there of everything higher than `base`; below 1 the materials must blend, see storey/leave.ts. */
  there: { value: number };
  base: { value: number };
  /** Height of the section whose red cut faces lie down on `base`, once what they cut has gone. */
  sink: { value: number };
  /** Rooms the section opens. x, 0..1: how far daylight falls in from above, which the bake of the whole house has not. y: a plain factor. */
  indoors: { value: Vector2 };
  /** 0: leaves as seen from the lake. 1: from above, tinted by `glow`. */
  above: { value: number };
  /** Where the level's origin lies in building coordinates. */
  origin: { value: Vector3 };
}

/** How far around the house garden, lake and hills have replaced the parent level's, in metres. */
export interface Spread {
  value: number;
}
export const EVERYWHERE = 1e6;
/** `indoors.y` of the storey level while it takes over from the building level: a little dim still. */
export const DIM = 0.42;

export const HAZE = new Color(0.5, 0.6, 0.74);
export const makeMotion = (): Motion => ({ lift: { value: 0 }, whole: { value: 0 }, hazeColor: { value: HAZE.clone() }, cut: { value: EVERYWHERE }, there: { value: 1 }, base: { value: EVERYWHERE }, sink: { value: EVERYWHERE }, indoors: { value: new Vector2(0, 1) }, above: { value: 1 }, origin: { value: new Vector3() } });

const VERTEX = /* glsl */ `
uniform float lift, sink, base;
/** 0 for meshes without _part: what a shader reads there is left over from others. */
uniform float parted;
attribute float _part;
float ownPart() { return parted > 0.5 ? _part : 0.0; }
varying vec3 vWorld;
varying float vSolid, vSunk;
/**
 * Storeys leave from the top down, each a little after the one above, as if on a crane: whole, and out of the picture.
 * What the section cuts off its own storey (part 1) hangs from the slab above and leaves with it.
 */
float raise(float part) {
  if (part < 0.5) { vSolid = 1.0; return 0.0; }
  part = max(part, 2.0);
  float own = clamp(lift * 1.75 - (4.0 - part) * 0.25, 0.0, 1.0);
  vSolid = own < 0.99 ? 1.0 : 0.0;
  return own * own * (22.0 + part * 6.0);
}
void place(vec3 p, float part) {
  vec4 world = modelMatrix * vec4(p, 1.0);
  world.y += raise(part);
  // Clear of the thresholds, which are as high as base.
  vSunk = abs(world.y - sink) < 0.01 ? 1.0 : 0.0;
  if (vSunk > 0.5) world.y = base + 0.01;
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `
${DIRECTIONS}
uniform vec3 hazeColor;
varying vec3 vWorld;
varying float vSolid, vSunk;
uniform float spread;
uniform vec3 middle;
/** 1 where this level has taken over, falling to 0 at the ring; merge.ts then leaves the parent's own light there. */
float shown() { return spread > 9e5 ? 1.0 : 1.0 - smoothstep(0.45, 1.0, distance(vWorld.xz, middle.xz) / spread); }
/** Each 1 or 0: rises above the ground of the garden; fades into the haze. */
uniform float stands, haze;
uniform float cut, there, base;
uniform vec2 indoors;
uniform vec3 origin;
bool sunk() { return vSunk > 0.999; }
float held() { return vWorld.y > base && !sunk() ? there : 1.0; }
/** Only the red cut faces lie down on the floor, not the hems of curtains. */
void plan(vec3 light) { if (sunk() && light.r < 3.0 * light.g) discard; }
/** held, where feet, hems and the last centimetres of walls go too: only what lies flat stays, from lowest up. */
float staying(float lowest) {
  if (there >= 1.0 || vWorld.y > base || vWorld.y < base - 0.06) return held();
  vec3 up = facet(vWorld, vec3(0.0));
  return vWorld.y > lowest && abs(up.y) > 0.9 ? 1.0 : there;
}
void thin() {
  if (vSolid < 0.5 || vWorld.y > cut || held() <= 0.0) discard;
  // What stands up must not hide the house before its turn comes.
  if (stands > 0.5 && shown() < 0.5) discard;
}
vec3 veil(vec3 light) {
  if (haze < 0.5) return light;
  float share = 0.85 * (1.0 - exp(-max(0.0, distance(cameraPosition, vWorld) - 45.0) / 2500.0));
  return mix(light, hazeColor, share);
}
/** Light in the rooms of the storey that is cut open: inside its glass, from its floor to just under the red cut faces. */
vec3 inRooms(vec3 light) {
  vec3 at = vWorld + origin;
  vec2 deep = vec2(ROOMS_X, ROOMS_Z) - abs(at.xz);
  if (indoors == vec2(0.0, 1.0) || at.y < ROOMS_FLOOR || at.y > ROOMS_TOP) return light;
  // Fitted to the storey's own bake: dark rooms gain most, the stairs under their skylight nothing.
  vec3 gain = mix(vec3(1.0), vec3(0.45, 0.47, 0.54) / (dot(light, vec3(0.3, 0.6, 0.1)) + 0.05), indoors.x) * indoors.y;
  return light * mix(vec3(1.0), gain, smoothstep(0.0, 0.25, min(deep.x, deep.y)));
}
/** Baked bytes hold the square root of the light, so shadows keep their steps. */
vec3 unpack(vec3 stored, float scale) { return stored * stored * scale; }`;

export type Tint = readonly [red: number, green: number, blue: number];

export interface Options {
  /** Has `_PART` and moves with the storeys. */
  parted?: boolean;
  /** Fades into the afternoon haze. */
  far?: boolean;
  /** Part of the surroundings, which come in from `middle` outwards; `stands` for what rises above the ground. */
  spread?: { ring: Spread; middle: Vector3; stands: boolean };
}

export function make(name: string, motion: Motion, uniforms: Record<string, { value: unknown }>, vertex: string, fragment: string, options: Options): ShaderMaterial {
  const { building, room } = anchors;
  const { parted = false, far = false, spread } = options;
  return new ShaderMaterial({
    name, side: DoubleSide,
    defines: {
      ROOMS_X: (building.footprint.x[1] - building.facadeInset.eastWest).toFixed(3), ROOMS_Z: (building.footprint.y[1] - building.facadeInset.southNorth).toFixed(3),
      ROOMS_FLOOR: (room.floor - 0.03).toFixed(3), ROOMS_TOP: (building.section - 0.01).toFixed(3),
    },
    uniforms: {
      lift: motion.lift, cut: motion.cut, there: motion.there, base: motion.base, sink: motion.sink, indoors: motion.indoors, origin: motion.origin, hazeColor: motion.hazeColor,
      parted: { value: Number(parted) }, haze: { value: Number(far) },
      spread: spread?.ring ?? { value: EVERYWHERE }, middle: { value: spread?.middle ?? new Vector3() }, stands: { value: Number(spread?.stands ?? false) },
      ...uniforms,
    },
    vertexShader: VERTEX + vertex, fragmentShader: FRAGMENT + fragment,
  });
}

/** Light and colour from an atlas. */
export function atlasMaterial(motion: Motion, atlas: Texture, scale: number, options: Options = {}): ShaderMaterial {
  return make('baked atlas', motion, { atlas: { value: atlas }, scale: { value: scale } }, /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; place(position, ownPart()); }`, /* glsl */ `
uniform sampler2D atlas;
uniform float scale;
varying vec2 vUv;
float chance(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
/** What a floor shows where the bake found hardly any light: the boards of materials.oak, or plain grey for the rest. */
vec3 shade() {
  // Boards lie 23 mm below base, rugs higher, balconies lower. The corridor and what lies behind it are concrete.
  vec2 at = vWorld.xz + origin.xz;
  bool stone = at.x > -7.75 && at.x < 3.2 && at.y < 1.55 && at.y > (at.x > -3.25 ? -9.0 : -0.05);
  if (stone || abs(vWorld.y - base + 0.023) > 0.004) return vec3(0.034, 0.032, 0.031);
  float row = floor(vWorld.z / 0.16), along = vWorld.x + 2.2 * chance(row);
  vec2 edge = min(fract(vec2(vWorld.z / 0.16, along / 2.2)), 1.0 - fract(vec2(vWorld.z / 0.16, along / 2.2))) * vec2(0.16, 2.2);
  vec2 wide = vec2(fwidth(vWorld.z), fwidth(vWorld.x)) + 0.004;
  float seam = max(1.0 - edge.x / wide.x, 1.0 - edge.y / wide.y) * 0.004 / min(wide.x, wide.y);
  return vec3(0.050, 0.041, 0.036) * mix(0.72, 1.22, chance(row + 17.0 * floor(along / 2.2))) * (1.0 - 0.8 * clamp(seam, 0.0, 1.0));
}
void main() {
  thin();
  float share = staying(base - 1.0);
  if (share <= 0.0) discard;
  vec3 light = texture2D(atlas, vUv).rgb * scale;
  // Hardly any light fell under a bed or a wall, or down a shaft. They get some as the storey goes.
  if (there < 1.0 && vWorld.y < base) {
    vec3 low = shade() * (1.0 - there);
    light = sqrt(light * light + low * low);
  }
  plan(light);
  gl_FragColor = vec4(veil(inRooms(light)), shown() * share);
}`, options);
}

/** Light and colour from the vertices, for slender parts. */
export function vertexMaterial(motion: Motion, scale: number, options: Options = {}): ShaderMaterial {
  return make('baked vertices', motion, { scale: { value: scale } }, /* glsl */ `
attribute vec3 _light;
varying vec3 vLight;
void main() { vLight = _light; place(position, ownPart()); }`, /* glsl */ `
uniform float scale;
varying vec3 vLight;
void main() {
  thin();
  // Thresholds and rails stay, for there is no floor under them. Lower than those, all is feet.
  float share = staying(base - 0.009);
  if (share <= 0.0) discard;
  vec3 light = unpack(vLight, scale);
  plan(light);
  gl_FragColor = vec4(veil(inRooms(light)), share);
}`, options);
}

/**
 * Leaves and grasses: a cut-out times the light at its corners. `glow` tints them for the side one sees
 * from this level; `dense` how much a crown closes while its cut-outs shrink into their smaller mip levels.
 */
export function leafMaterial(motion: Motion, cutout: Texture, scale: number, glow: Tint = [1, 1, 1], dense = 0.28, options: Options = {}): ShaderMaterial {
  const material = make('leaves', motion, { cutout: { value: cutout }, scale: { value: scale }, glow: { value: new Vector3(...glow) }, above: motion.above, dense: { value: dense } }, /* glsl */ `
attribute vec3 _light;
varying vec3 vLight;
varying vec2 vUv;
void main() { vLight = _light; vUv = uv; place(position, ownPart()); }`, /* glsl */ `
uniform sampler2D cutout;
uniform float scale, dense, above;
uniform vec3 glow;
varying vec3 vLight;
varying vec2 vUv;
void main() {
  thin();
  vec4 leaf = texture2D(cutout, vUv);
  float level = max(0.0, log2(max(max(fwidth(vUv.x), fwidth(vUv.y)), 1e-9) * float(textureSize(cutout, 0).x)));
  float cover = clamp((leaf.a * (1.0 + level * dense) - 0.45) / max(fwidth(leaf.a), 0.08) + 0.5, 0.0, 1.0);
  if (cover < 0.06) discard;
  gl_FragColor = vec4(veil(unpack(vLight, scale) * mix(vec3(1.0), glow, above) * leaf.rgb * 2.0), cover);
}`, options);
  material.alphaToCoverage = true;
  return material;
}

/**
 * Glass in front of a real room: what it lets through is already drawn, so it only adds the world it mirrors. Panes
 * hang a fraction of a degree apart, which is what breaks a reflection from one bay to the next.
 */
export function paneMaterial(motion: Motion, mirror: Texture, scale: number, centre: Vector3, options: Options = {}): ShaderMaterial {
  const material = make('glass', motion, { mirror: { value: mirror }, scale: { value: scale }, centre: { value: centre } }, /* glsl */ `
attribute float _pane;
varying float vPane;
void main() { vPane = _pane; place(position, ownPart()); }`, /* glsl */ `
uniform sampler2D mirror;
uniform float scale;
uniform vec3 centre;
varying float vPane;
vec2 hash(float n) { return fract(sin(vec2(n * 12.9898 + 1.0, n * 78.233 + 2.0)) * 43758.5453) - 0.5; }
void main() {
  thin();
  vec3 toEye = normalize(cameraPosition - vWorld);
  vec3 n = facet(vWorld, toEye);
  if (dot(n, toEye) < 0.0) n = -n;
  float straight = clamp(dot(n, toEye), 0.0, 1.0);
  vec2 lean = hash(floor(vPane + 0.5)) * 0.014 + 0.0035 * vec2(sin(vWorld.y * 1.9 + vPane), sin((vWorld.x + vWorld.z) * 2.3 + vPane * 2.0));
  vec3 side = headed(cross(vec3(0.0, 1.0, 0.0), n), vec3(1.0, 0.0, 0.0));
  n = normalize(n + side * lean.x + vec3(0.0, lean.y, 0.0));
  // The mirrored world is a panorama taken in front of the house; a point fifty metres out gives it some depth.
  vec3 ray = reflect(-toEye, n);
  ray = normalize(vWorld + ray * 50.0 - centre);
  vec2 at = vec2(atan(ray.x, -ray.z) * 0.15915494 + 0.5, acos(clamp(ray.y, -1.0, 1.0)) * 0.31830989);
  // The seam at the back of the panorama would pick the smallest mip; take the gradient of the unwrapped turn.
  vec2 dx = dFdx(at), dy = dFdy(at);
  dx.x -= floor(dx.x + 0.5);
  dy.x -= floor(dy.x + 0.5);
  float one = 0.043 + 0.957 * pow(1.0 - straight, 5.0);
  float share = 1.0 - pow(1.0 - one, 4.0);
  // The panorama has haze where hills stand across the lake. With less of it the panes are as bright as in the still.
  gl_FragColor = vec4(textureGrad(mirror, at, dx, dy).rgb * scale * share * 0.7, 1.0 - (1.0 - share) * 0.83) * held();
}`, options);
  material.transparent = true;
  material.depthWrite = false;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  material.premultipliedAlpha = true;
  return material;
}
