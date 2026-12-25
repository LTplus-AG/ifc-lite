/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The lake at the quay: depth colour from the photograph, small waves, mirrored shore, hills and sky. */
import { Mesh, PlaneGeometry, ShaderMaterial, type Texture } from 'three';
import type { LevelContext } from '../../contract.js';
import { LAKE_GLSL, lakeTaps, lakeUniforms } from '../building/lake.js';
import { FLASHES_GLSL } from '../site/daylight.js';
import { COMMON_GLSL, LAKE_LEVEL, PHOTO, QUARTER, VERTEX } from './shading.js';

type Uniforms = Record<string, { value: unknown }>;

const WATER = /* glsl */ `
${COMMON_GLSL}
${FLASHES_GLSL}
${LAKE_GLSL}
uniform sampler2D nearHeights, farHeights;
uniform float closeUp;

float shore(vec2 p) { return textureLod(nearHeights, p / 1024.0 + 0.5, 0.0).r * 1000.0; }

vec2 slopes(vec2 p) {
  float here = texture2D(noiseMap, p).g;
  return vec2(texture2D(noiseMap, p + vec2(0.0045, 0.0)).g, texture2D(noiseMap, p + vec2(0.0, 0.0045)).g) - here;
}

/** Mirrored light: the shore first, then the hills across the lake, then sky. calm finds the shore, up colours the sky. */
vec3 mirrored(vec3 from, vec3 up, vec3 calm) {
  float travelled = 0.0, pace = 2.2, deep = 0.0;
  vec3 hit = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    travelled += pace;
    pace *= 1.13;
    vec3 p = from + calm * travelled;
    if (max(abs(p.x), abs(p.z)) > 505.0 || p.y > 60.0) break;
    float high = shore(p.xz);
    if (p.y < high && high > ${(LAKE_LEVEL + 0.6).toFixed(2)}) {
      hit = p;
      deep = high - p.y;
      break;
    }
  }
  if (hit != vec3(0.0)) {
    // Facades and crowns seen from the water: the photograph's colour from farther off, lit from the side.
    vec3 seen = max(textureLod(photoFar, hit.xz / ${(PHOTO * 2).toFixed(1)} + 0.5, 5.0).rgb, vec3(0.03));
    vec3 shown = mix(vec3(dot(seen, vec3(0.3, 0.59, 0.11))) * vec3(0.95, 1.0, 0.92), seen, 0.45) * 0.8 * (ambient * 0.75 + sunLight * 0.24 * smoothstep(-0.2, 0.9, dot(normalize(toSun.xz), -normalize(up.xz + 1e-5)) * 0.5 + 0.5));
    // Its outline trembles with the waves; from near by it is a soft edge, not single pixels.
    return mix(skyColour(up), shown, max(1.0 - closeUp, smoothstep(0.0, 7.0, deep)));
  }
  float km = 0.5, step0 = 0.25;
  for (int i = 0; i < 16; i++) {
    vec3 p = from * 0.001 + calm * km;
    if (max(abs(p.x), abs(p.z)) > 23.5 || p.y > 3.0) break;
    if (p.y < textureLod(farHeights, p.xz / 48.0 + 0.5, 0.0).r) return aerial(vec3(0.045, 0.06, 0.04) * (ambient * 1.4 + sunLight * 0.35), from * 0.001, p);
    km += step0;
    step0 *= 1.2;
  }
  return skyColour(up);
}

/** Metres of water from here to the shore along a direction, 45 where there is none that near. */
float toShore(vec2 from, vec2 way) {
  float open = 0.0, land = 0.0;
  for (int i = 1; i <= 9 && land == 0.0; i++) {
    float next = float(i) * 5.0;
    if (shore(from + way * next) > ${(LAKE_LEVEL + 0.4).toFixed(2)}) land = next;
    else open = next;
  }
  if (land == 0.0) return 45.0;
  for (int i = 0; i < 4; i++) {
    float middle = 0.5 * (open + land);
    if (shore(from + way * middle) > ${(LAKE_LEVEL + 0.4).toFixed(2)}) land = middle;
    else open = middle;
  }
  return land;
}

/**
 * The same from near by: houses and crowns lie as one soft, dark band on the water before the shore, broken by the
 * waves, and are lost in them after some thirty metres.
 */
vec3 mirroredNear(vec3 from, vec3 up, vec3 ray, vec2 wave) {
  vec2 way = normalize(ray.xz + 1e-5);
  // Looked for side by side and shaken by the waves, or a corner of the quay draws a straight line across the lake.
  vec2 aside = vec2(-way.y, way.x);
  float shaken = dot(wave, vec2(150.0, -110.0));
  vec3 lands = vec3(toShore(from.xz + aside * (shaken - 7.0), way), toShore(from.xz + aside * shaken, way), toShore(from.xz + aside * (shaken + 7.0), way));
  vec3 out3 = smoothstep(vec3(1.0), vec3(31.0), lands + dot(wave, vec2(70.0, 90.0)));
  float lost = dot(out3, vec3(0.3, 0.4, 0.3));
  if (lost > 0.999) return skyColour(up);
  vec2 behind = from.xz + way * (min(lands.x, min(lands.y, lands.z)) + 14.0);
  vec3 seen = max(textureLod(photoFar, behind / ${(PHOTO * 2).toFixed(1)} + 0.5, 6.0).rgb, vec3(0.03));
  vec3 shown = mix(vec3(dot(seen, vec3(0.3, 0.59, 0.11))) * vec3(0.80, 1.0, 0.86), seen, 0.35) * (ambient * 0.7 + sunLight * 0.10);
  return mix(shown, skyColour(up), 0.12 + 0.88 * lost);
}

void main() {
  vec3 eye = cameraPosition * toKm * 1000.0;
  // The lake of the building's level, here before the rest of that level is: water, waves and mirror image are the same.
  // AFTERNOON is that level's haze as its exposure shows it.
  vec3 later = afternoon > 0.0 ? lakeLight(vMetres, eye - vMetres) * AFTERNOON / haze : vec3(0.0);
  if (afternoon > 0.999) { gl_FragColor = vec4(later, 1.0); return; }
  vec3 ray = normalize(vMetres - eye);
  float far = distance(eye, vMetres);
  vec2 p = vMetres.xz;
  float t = clockTime;
  // Towards the rim this lake turns into the plain far one, so no edge shows from above.
  float local = inside(p, ${QUARTER.toFixed(1)}, 260.0);
  float breeze = texture2D(noiseMap, p * 0.0031 + t * 0.0008).r;
  // Three sizes of wave, each fading before it is smaller than a pixel.
  float pixel = far * 0.0007;
  vec2 wind = mat2(0.82, 0.57, -0.57, 0.82) * p;
  vec2 wave = (texture2D(noiseMap, wind * vec2(0.009, 0.026) + vec2(t * 0.006, t * 0.004)).rg - 0.5) * 0.045;
  wave += (texture2D(noiseMap, mat2(0.29, 0.96, -0.96, 0.29) * p * 0.031 - vec2(t * 0.013, -t * 0.010)).gr - 0.5) * 0.10 * smoothstep(2.4, 0.5, pixel);
  // Ripples: slopes of two wide sheets turned against each other, crests across the wind, so no tile shows.
  vec2 fine = slopes(wind * vec2(0.0143, 0.0330) + vec2(-t * 0.0052, t * 0.0040));
  fine += slopes(mat2(0.86, -0.51, 0.51, 0.86) * wind * vec2(0.0211, 0.0457) - vec2(t * 0.0047, t * 0.0061));
  wave += fine * 0.62 * smoothstep(1.3, 0.12, pixel);
  float gust = mix(0.45, 1.25, smoothstep(0.3, 0.7, breeze));
  wave *= gust * (0.25 + 0.75 * local);
  vec3 normal = normalize(vec3(wave.x, 1.0, wave.y));
  vec3 up = reflect(ray, normal);
  up.y = abs(up.y) + 0.02;
  up = normalize(up);
  vec3 calm = reflect(ray, normalize(vec3(wave.x, mix(1.0, 5.0, closeUp), wave.y)));
  calm.y = abs(calm.y) + 0.02;
  calm = normalize(calm);
  // Slopes too small to draw still tip the water towards the sky: a roughened lake reflects more.
  float fresnel = 0.02 + 0.98 * pow(1.0 - clamp(dot(-ray, normal), 0.0, 1.0) * mix(1.0, 0.90, local * smoothstep(0.3, 0.7, breeze)), 5.0);
  // Deep water swallows light; only the shelf along the quay shows its bed.
  vec3 bed = min(photo(p, 3.0), vec3(0.060, 0.095, 0.080));
  float shelf = smoothstep(0.058, 0.094, bed.g);
  vec3 body = mix(deepWater(), bed * vec3(0.55, 0.70, 0.66) * (ambient * 1.25 + sunLight * max(toSun.y, 0.0) * 0.8), 0.38 * shelf * local);
  float shade = sunShadow(vMetres, vec3(0.0, 1.0, 0.0), jitter(gl_FragCoord.xy));
  body *= mix(0.6, 1.0, shade);
  float spark = sunOnWater(ray, wave, (0.0027 + 0.0031 * smoothstep(0.05, 1.2, pixel)) * gust * gust) * shade;
  // Close by, single facets flash and the water between them stays dark.
  vec2 flash = slopes(wind.yx * vec2(0.031, 0.024) + vec2(t * 0.011, -t * 0.008));
  float facet = length(flash + fine) * 3.2;
  spark *= mix(smoothstep(0.30, 0.85, facet) * 1.7, flashes(noiseMap, p, pixel, normalize(-eye.xz + 1e-3), t), smoothstep(0.12, 0.5, pixel));
  vec3 image = closeUp < 1.0 ? mirrored(vMetres, up, calm) : vec3(0.0);
  if (closeUp > 0.0) image = mix(image, mirroredNear(vMetres, up, ray, wave), closeUp);
  vec3 colour = mix(body, image, fresnel) + sunLight * spark;
  // The bathing raft is in the photograph: keep it, dry and lit.
  float raft = inside(p - vec2(-126.0, 40.0), 12.0, 2.0);
  if (raft > 0.0) {
    vec3 sharp = photo(p, 0.0);
    float bright = max(sharp.r, max(sharp.g * 0.72, sharp.b * 0.8));
    colour = mix(colour, sharp * daylightOn(vec3(0.0, 1.0, 0.0), 1.0, shade), raft * smoothstep(0.075, 0.16, bright));
  }
  colour = clearAir(colour, eye * 0.001, vMetres * 0.001);
  gl_FragColor = vec4(mix(colour, later, afternoon), 1.0);
}`;

/** `next` is what the building's lake mirrors and how bright that picture is. */
export function createWater(uniforms: Uniforms, nearHeights: Texture, farHeights: { value: Texture | null }, next: { mirror: Texture; scale: number }, quality: LevelContext['quality'], unit: number): Mesh<PlaneGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    name: 'lake at the quay',
    uniforms: { ...uniforms, ...lakeUniforms(next.mirror, next.scale, uniforms.clockTime as { value: number }), nearHeights: { value: nearHeights }, farHeights },
    vertexShader: VERTEX,
    fragmentShader: WATER,
    defines: { TAPS: 3, STEPS: quality === 'low' ? 12 : 26, LAKE_TAPS: lakeTaps(quality) },
  });
  const size = (2 * QUARTER) / unit;
  const mesh = new Mesh(new PlaneGeometry(size, size).rotateX(-Math.PI / 2), material);
  mesh.position.y = LAKE_LEVEL / unit;
  mesh.name = 'lake';
  return mesh;
}
