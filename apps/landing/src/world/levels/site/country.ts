/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The country around the parcel: nested relief meshes with colour, baked sun times and sky light, and its lakes.
 * The site level shows it from 40 km; the city level hangs it behind its own streets.
 *
 * Every ring has `<ring>.glb` (relief in metres, Y up), `<ring>.avif` (colour) and `<ring>-light.avif`:
 * red is the sun elevation at which a place first sees the sun, green how far it leans towards the sunrise,
 * blue the share of sky it sees.
 */
import { Group, Mesh, type Object3D, ShaderMaterial, type Texture, Vector4 } from 'three';
import type { LevelContext } from '../../contract.js';
import { DAYLIGHT_GLSL, FLASHES_GLSL, type DaylightUniforms } from './daylight.js';
import { MIST_GLSL } from './mist.js';

type Ring = 'wide' | 'alps' | 'mid' | 'near' | 'home';

/** Half the side of each ring in kilometres; must match world/site/relief.py. */
const REACH: Record<Ring, number> = { wide: 250, alps: 75, mid: 24, near: 6, home: 1.6 };

/**
 * The Alps' pictures spend most of their pixels on the peaks the hero looks at: this part of the ring
 * (x from, x to, z from, z to; kilometres) fills `share` of each side. Must match `FOCUS` in world/site/pack.py.
 */
const FOCUS = { x: [-60, 15], z: [6, 75], share: 0.78 } as const;

/** Sun elevation in degrees from the red channel; must match world/site/light.py. */
const FIRST_LIGHT = { from: -3, span: 25 } as const;

/** One axis of the uneven spread, as GLSL: slow, dense, slow. */
const focused = (axis: 'x' | 'z'): string => {
  const [from, to] = FOCUS[axis];
  const at = axis === 'x' ? 'k.x' : 'k.y';
  const rest = (1 - FOCUS.share) / (150 - (to - from));
  const before = (from + 75) * rest;
  return `${at} < ${from.toFixed(1)} ? (${at} + 75.0) * ${rest.toFixed(8)} : ${at} < ${to.toFixed(1)}`
    + ` ? ${before.toFixed(8)} + (${at} - ${from.toFixed(1)}) * ${(FOCUS.share / (to - from)).toFixed(8)}`
    + ` : ${(before + FOCUS.share).toFixed(8)} + (${at} - ${to.toFixed(1)}) * ${rest.toFixed(8)}`;
};

const RELIEF_GLSL = /* glsl */ `
/** 1 for the Alps. A value, for a define would make a program of its own. */
uniform float focused;
/** Where a place lies on its ring's pictures. */
vec2 onRing(vec2 k, float half1) {
  if (focused > 0.5) return vec2(${focused('x')}, ${focused('z')});
  return k / (2.0 * half1) + 0.5;
}

/** Sun and sky on open land, from the baked maps. */
vec3 landLight(vec3 baked, out float lit) {
  float first = baked.r * ${FIRST_LIGHT.span.toFixed(1)} + (${FIRST_LIGHT.from.toFixed(1)});
  lit = smoothstep(first - 0.25, first + 0.55, sunElevation);
  float lean = baked.g * 2.0 - 1.0;
  float rise = radians(sunElevation);
  float facing = max(0.0, lean * cos(rise) + sqrt(max(0.0, 1.0 - lean * lean)) * 0.94 * sin(rise));
  // Snow and air scatter some light around edges the 8-bit map would cut hard.
  return sunLight * facing * lit + ambient * (0.25 + 0.75 * baked.b) + sunLight * 0.035 * smoothstep(-2.0, 6.0, sunElevation);
}
`;

const VERTEX = /* glsl */ `
uniform float toKm;
varying vec3 vKm;
void main() {
  vec4 at = modelMatrix * vec4(position, 1.0);
  vKm = at.xyz * toKm;
  gl_Position = projectionMatrix * viewMatrix * at;
}`;

const LAND = /* glsl */ `
${DAYLIGHT_GLSL}
${MIST_GLSL}
${RELIEF_GLSL}
uniform sampler2D colourMap, lightMap;
uniform float reach, grain, builtUp;
uniform vec4 hole;
varying vec3 vKm;
void main() {
  if (hole.z > 0.0 && vKm.x > hole.x && vKm.x < hole.z && vKm.z > hole.y && vKm.z < hole.w) discard;
  vec2 at = onRing(vKm.xz, reach);
  vec3 colour = texture2D(colourMap, at).rgb;
  vec3 baked = texture2D(lightMap, at).rgb;
  float lit;
  vec3 light = landLight(baked, lit);
  vec3 eye = cameraPosition * toKm;
  // Fine tone the photograph is too coarse for up close.
  float near = 1.0 - smoothstep(6.0, 40.0, distance(eye, vKm));
  float rough = texture2D(mistNoise, vKm.xz * 2.3).r + texture2D(mistNoise, vKm.xz * 9.1).g - 1.0;
  colour *= 1.0 + grain * near * rough;
  light += vec3(1.0, 0.56, 0.24) * townLight(vKm.xz) * lampLight * 0.55 * smoothstep(120.0, 40.0, eye.y);
  vec3 outColour = colour * light;
  // From the air a street lies in the shade of its houses and trees, which the photograph is too flat to give: measured
  // against the city level, whose houses thin out over a kilometre.
  vec2 off = abs(vKm.xz);
  outColour *= mix(vec3(1.0), vec3(0.55, 0.60, 0.62), builtUp * smoothstep(1.3, 0.5, max(off.x, off.y)));
  outColour = mist(outColour, eye, vKm, lit);
  outColour = aerial(outColour, eye, vKm);
  // The model ends 250 km out; it must end in air, not at an edge.
  float rim = smoothstep(${(REACH.wide * 0.62).toFixed(1)}, ${(REACH.wide * 0.98).toFixed(1)}, length(vKm.xz));
  gl_FragColor = vec4(mix(outColour, farAir(normalize(vKm - eye), 0.0), rim), 1.0);
}`;

const WATER = /* glsl */ `
${DAYLIGHT_GLSL}
${FLASHES_GLSL}
${MIST_GLSL}
${RELIEF_GLSL}
uniform sampler2D colourMap, lightMap, heightMap;
uniform float reach, heightReach, ripple;
uniform vec4 hole;
varying vec3 vKm;

float ground(vec2 km) { return textureLod(heightMap, km / (2.0 * heightReach) + 0.5, 0.0).r; }

/** Follows a mirrored ray over the relief until it dips under it. Returns the mountain's light, or the sky. */
vec3 mirrored(vec3 from, vec3 ray) {
  float step0 = 0.06, travelled = 0.0;
  for (int i = 0; i < STEPS; i++) {
    float before = travelled;
    travelled += step0;
    step0 *= 1.16;
    vec3 p = from + ray * travelled;
    if (max(abs(p.x), abs(p.z)) > heightReach || p.y > 4.0) break;
    if (p.y < ground(p.xz)) {
      float a = before, b = travelled;
      for (int j = 0; j < 5; j++) {
        float m = 0.5 * (a + b);
        vec3 q = from + ray * m;
        if (q.y < ground(q.xz)) b = m; else a = m;
      }
      p = from + ray * b;
      vec2 at = onRing(p.xz, reach);
      float lit;
      vec3 light = landLight(textureLod(lightMap, at, 1.0).rgb, lit);
      return aerial(textureLod(colourMap, at, 1.0).rgb * light, from, p);
    }
  }
  return skyColour(ray);
}

void main() {
  if (hole.z > 0.0 && vKm.x > hole.x && vKm.x < hole.z && vKm.z > hole.y && vKm.z < hole.w) discard;
  vec3 eye = cameraPosition * toKm;
  vec3 ray = normalize(vKm - eye);
  float far = distance(eye, vKm);
  // Cat's paws: patches where the breeze roughens the surface.
  vec2 drift = vec2(clockTime * 0.0006, clockTime * 0.0003);
  float paw = texture2D(mistNoise, vKm.xz * 0.21 + drift).r * 0.6 + texture2D(mistNoise, vKm.xz * 0.83 - drift * 2.0).g * 0.4;
  // Two layers turned against each other, so no pattern repeats; the finer one ends before it is smaller than a pixel.
  vec2 wave = texture2D(mistNoise, vKm.xz * 2.9 + drift * 9.0).rg - 0.5;
  wave += (texture2D(mistNoise, mat2(0.74, 0.67, -0.67, 0.74) * vKm.xz * 7.7 - drift * 23.0).gr - 0.5) * smoothstep(9.0, 2.0, far);
  float rough = ripple * mix(0.012, 0.05, smoothstep(0.35, 0.65, paw));
  vec3 normal = normalize(vec3(wave.x * rough, 1.0, wave.y * rough));
  vec3 up = reflect(ray, normal);
  up.y = abs(up.y) + rough * 0.6;
  up = normalize(up);
  vec3 image = mix(mirrored(vKm, up), skyColour(normalize(up + vec3(0.0, 0.16, 0.0))), smoothstep(0.42, 0.7, paw) * 0.45);
  float facing = clamp(dot(-ray, normal), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
  float day = smoothstep(9.0, 14.0, sunElevation);
  float spark = sunOnWater(ray, wave * rough, mix(0.004, mix(0.016, 0.0056, day), smoothstep(0.3, 0.7, paw))) * smoothstep(3.0, 7.0, sunElevation);
  // In full day the path is a band of sparks on blue water, never a sheet.
  if (day > 0.0) spark *= mix(1.0, flashes(mistNoise, vKm.xz * 1000.0, far * 0.7, normalize(-eye.xz + 1e-4), clockTime), day);
  vec3 colour = mix(deepWater(), image, fresnel) + sunLight * spark;
  colour = mist(colour, eye, vKm, smoothstep(4.0, 7.0, sunElevation));
  gl_FragColor = vec4(aerial(colour, eye, vKm), 1.0);
}`;

export interface Country {
  root: Group;
  /** Relief meshes, finest last. */
  land: Mesh[];
  dispose(): void;
}

export interface CountryOptions {
  rings: readonly Ring[];
  uniforms: DaylightUniforms;
  heightMap: { value: Texture | null };
  mistNoise: Texture;
  /** Red: town light, green: hollows where mist lies. */
  mistMap: Texture;
  /** 0..1, how far the quarter of the city level is as dark as with its houses. */
  builtUp?: { value: number };
  /** Part of the country another model replaces, in kilometres: x0, z0, x1, z1. */
  hole?: Vector4;
}

const firstMesh = (root: Object3D): Mesh => {
  let found: Mesh | null = null;
  root.traverse((object) => {
    if (!found && object instanceof Mesh) found = object;
  });
  if (!found) throw new Error('relief file without a mesh');
  return found;
};

export async function createCountry(context: LevelContext, unit: number, options: CountryOptions): Promise<Country> {
  const { rings, uniforms, heightMap, mistNoise, mistMap, builtUp = { value: 0 }, hole = new Vector4() } = options;
  const root = new Group();
  root.scale.setScalar(1 / unit);
  const materials: ShaderMaterial[] = [];
  const land: Mesh[] = [];
  const [lakes, ...parts] = await Promise.all([
    context.gltf('site/lakes.glb'),
    ...rings.map(async (ring) => {
      const [model, colour, light] = await Promise.all([
        context.gltf(`site/${ring}.glb`),
        context.texture(`site/${ring}.avif`, 'color'),
        context.texture(`site/${ring}-light.avif`, 'data'),
      ]);
      return { ring, model, colour, light };
    }),
  ]);
  const shared = { ...uniforms, mistNoise: { value: mistNoise }, mistMap: { value: mistMap }, builtUp, hole: { value: hole } };
  for (const { ring, model, colour, light } of parts) {
    const mesh = firstMesh(model.scene);
    const material = new ShaderMaterial({
      name: `land ${ring}`,
      uniforms: { ...shared, focused: { value: Number(ring === 'alps') }, colourMap: { value: colour }, lightMap: { value: light }, reach: { value: REACH[ring] }, grain: { value: ring === 'home' ? 0.12 : 0.22 } },
      vertexShader: VERTEX,
      fragmentShader: LAND,
    });
    mesh.material = material;
    mesh.name = ring;
    materials.push(material);
    land.push(mesh);
    root.add(model.scene);
  }
  const base = parts.find((part) => part.ring === 'mid') ?? parts[0];
  const water = new ShaderMaterial({
    name: 'lakes',
    defines: { STEPS: context.quality === 'low' ? 14 : 34 },
    uniforms: { ...shared, focused: { value: 0 }, colourMap: { value: base.colour }, lightMap: { value: base.light }, heightMap, reach: { value: REACH[base.ring] }, heightReach: { value: REACH.mid }, ripple: { value: 1 } },
    vertexShader: VERTEX,
    fragmentShader: WATER,
  });
  materials.push(water);
  const lake = firstMesh(lakes.scene);
  lake.material = water;
  lake.name = 'lakes';
  root.add(lakes.scene);
  return {
    root,
    land,
    dispose() {
      for (const mesh of [...land, lake]) mesh.geometry.dispose();
      for (const material of materials) material.dispose();
    },
  };
}
