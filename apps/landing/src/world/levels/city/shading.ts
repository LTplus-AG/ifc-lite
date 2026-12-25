/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shading shared by everything in the quarter: ground photograph by place, sun with cast shadow, sky, haze. */
import { DIRECTIONS } from '../../shaders/common.js';
import { DAYLIGHT_GLSL } from '../site/daylight.js';
import { SHADOW_GLSL } from './shadow.js';

/** Half widths in metres of the two ground photographs and of the baked sky map; see world/city/quarter.py. */
const NEAR_PHOTO = 102.4;
export const PHOTO = 409.6;
/** Half width of the modelled quarter; the country has a hole this large. */
export const QUARTER = 512;
export const LAKE_LEVEL = -1.45;

export const VERTEX = /* glsl */ `
uniform float toKm;
varying vec3 vMetres;
void main() {
  vec4 at = modelMatrix * vec4(position, 1.0);
  vMetres = at.xyz * toKm * 1000.0;
  gl_Position = projectionMatrix * viewMatrix * at;
}`;

export const COMMON_GLSL = /* glsl */ `
${DIRECTIONS}
${DAYLIGHT_GLSL}
${SHADOW_GLSL}
uniform sampler2D photoNear, photoFar, photoHome, skyMap, noiseMap;
varying vec3 vMetres;

float jitter(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float inside(vec2 p, float reach, float soft) { return 1.0 - smoothstep(reach - soft, reach, max(abs(p.x), abs(p.y))); }

/** What the aircraft saw at a place, sharpest picture first. bias blurs it. */
vec3 photo(vec2 p, float bias) {
  vec3 colour = texture2D(photoHome, p / 3200.0 + 0.5, bias).rgb;
  float a = inside(p, ${PHOTO.toFixed(1)}, 30.0);
  if (a > 0.0) colour = mix(colour, texture2D(photoFar, p / ${(PHOTO * 2).toFixed(1)} + 0.5, bias).rgb, a);
  float b = inside(p, ${NEAR_PHOTO.toFixed(1)}, 14.0);
  if (b > 0.0) colour = mix(colour, texture2D(photoNear, p / ${(NEAR_PHOTO * 2).toFixed(1)} + 0.5, bias).rgb, b);
  return colour;
}

/** Share of sky the ground sees between houses and trees. */
float openSky(vec2 p) {
  return mix(0.85, texture2D(skyMap, p / ${(PHOTO * 2).toFixed(1)} + 0.5).r, inside(p, ${PHOTO.toFixed(1)}, 40.0));
}

vec3 daylightOn(vec3 normal, float sky, float shade) {
  float facing = max(0.0, dot(normal, toSun));
  // Light from the lawn, street and walls opposite.
  vec3 bounce = (sunLight * max(toSun.y, 0.0) * 0.55 + ambient) * vec3(0.17, 0.16, 0.13) * (0.5 - 0.5 * normal.y);
  vec3 above = ambient * (0.5 + 0.5 * normal.y) + horizon * 0.22 * (1.0 - abs(normal.y));
  return sunLight * facing * shade + above * sky + bounce * (0.35 + 0.65 * sky);
}

vec4 finish(vec3 colour) {
  return vec4(aerial(colour, cameraPosition * toKm, vMetres * 0.001), 1.0);
}
`;

/** Land and flat roofs of the quarter. */
export const LAND = /* glsl */ `
${COMMON_GLSL}
uniform float plotMark, closeUp, rising;

/** One quiet red mark: the plot of the new building, pegged out on the lawn. */
float plot(vec2 p, float pixel) {
  vec2 out2 = abs(p) - vec2(13.0, 6.5);
  // From near by the line keeps inside, so the house that rises here covers it.
  float edge = max(out2.x, out2.y) + 0.45 * closeUp;
  float soft = max(0.12, pixel);
  float fill = 1.0 - smoothstep(-soft, soft, edge);
  float line = 1.0 - smoothstep(0.0, soft, abs(edge) - 0.45);
  return max(fill * 0.68, line) * plotMark;
}

void main() {
  vec3 normal = facet(vMetres, vec3(0.0, 1.0, 0.0));
  if (normal.y < 0.0) normal = -normal;
  float steep = smoothstep(0.75, 0.35, normal.y);
  vec3 colour = photo(vMetres.xz, 0.0);
  // What the building level makes of the photograph's meadows, outside our garden (GARDEN in world/city/plot.py).
  float ours = step(-26.0, vMetres.x) * step(vMetres.x, 53.0) * step(-21.0, vMetres.z);
  float green = smoothstep(1.0, 1.12, colour.g / max(max(colour.r, colour.b), 0.002));
  // From the air our lawns are as fresh as the park's; mown and seen from the lake they are paler.
  float lawns = step(-66.0, vMetres.x) * step(vMetres.x, 53.0) * step(-21.0, vMetres.z);
  colour *= mix(vec3(1.0), vec3(0.64, 0.87, 0.55), green * lawns * (1.0 - afternoon));
  colour = mix(colour, mix(vec3(0.050, 0.088, 0.024), vec3(0.105, 0.128, 0.044), texture2D(noiseMap, vMetres.xz * 0.021).r), green * (1.0 - ours) * afternoon);
  float far = length(cameraPosition * toKm * 1000.0 - vMetres);
  // Closer than the photograph is sharp: grass and asphalt grain.
  float close = 1.0 - smoothstep(60.0, 260.0, far);
  // Two sheets turned against each other and many metres wide, so no tile shows on the open gravel.
  float grain = texture2D(noiseMap, mat2(0.80, 0.60, -0.60, 0.80) * vMetres.xz * 0.131).r + texture2D(noiseMap, mat2(0.92, -0.39, 0.39, 0.92) * vMetres.xz * 0.047).g - 1.0;
  colour *= 1.0 + 0.45 * close * grain;
  // Quay walls and terraces: the photograph smears on them, stone does not.
  colour = mix(colour, vec3(0.30, 0.28, 0.25) * (0.8 + 0.5 * texture2D(noiseMap, vec2(vMetres.x + vMetres.z, vMetres.y * 3.0) * 0.11).r), steep);
  colour = mix(colour, vec3(0.56, 0.010, 0.012), plot(vMetres.xz, far * 0.0006));
  // Stone at the lake's edge: grey, and dark where it is wet.
  float above = vMetres.y - (${LAKE_LEVEL.toFixed(2)});
  colour = mix(vec3(0.165, 0.157, 0.140), colour, smoothstep(0.55, 0.85, above));
  colour *= mix(0.42, 1.0, smoothstep(0.10, 0.30, above));
  float shade = sunShadow(vMetres, normal, jitter(gl_FragCoord.xy));
  // Under trees the photograph is dark already and the baked sky too: from near by that must not add up to a hole.
  float sky = openSky(vMetres.xz);
  sky = mix(sky, max(sky, 0.72), closeUp);
  colour = max(colour, vec3(0.040, 0.055, 0.026) * closeUp);
  // At the foot of the rising house the ground sees half the sky.
  sky *= mix(1.0, mix(0.35, 1.0, smoothstep(0.0, 1.8, length(max(abs(vMetres.xz) - vec2(13.0, 6.5), 0.0)))), rising);
  gl_FragColor = finish(colour * daylightOn(mix(normal, vec3(0.0, 1.0, 0.0), 0.35 * (1.0 - steep)), sky, shade));
}`;

export const ROOF_VERTEX = /* glsl */ `
uniform float toKm;
attribute vec4 color;
varying vec3 vMetres;
varying vec3 vRoof;
void main() {
  vec4 at = modelMatrix * vec4(position, 1.0);
  vMetres = at.xyz * toKm * 1000.0;
  vRoof = color.rgb * color.rgb;
  gl_Position = projectionMatrix * viewMatrix * at;
}`;

/** Roofs of the quarter carry one clean colour each; those farther out bring none and wear the photograph. */
export const ROOF = /* glsl */ `
${COMMON_GLSL}
varying vec3 vRoof;
void main() {
  vec3 normal = facet(vMetres, vec3(0.0, 1.0, 0.0));
  // The sides of chimneys and parapets stand upright: rounding must not decide pixel by pixel that they face down.
  bool under = normal.y < -0.05;
  if (under) normal = -normal;
  vec3 colour = vRoof;
  if (dot(vRoof, vec3(1.0)) < 0.004) {
    colour = photo(vMetres.xz, 1.0);
    // The aircraft saw roofs through half a kilometre of bright air: give tiles back their depth.
    float grey = dot(colour, vec3(0.30, 0.59, 0.11));
    colour = max(vec3(0.0), mix(vec3(grey), colour, 1.4)) * mix(0.62, 0.95, smoothstep(0.05, 0.45, grey));
  } else {
    // Weather: slow stains, and courses of tiles where they are close enough to see.
    float stain = texture2D(noiseMap, vMetres.xz * 0.031).r * 0.6 + texture2D(noiseMap, vMetres.xz * 0.17).g * 0.4;
    colour *= 0.86 + 0.28 * stain;
    float courses = fwidth(vMetres.y) * 3.3;
    float pitched = smoothstep(0.98, 0.94, normal.y) * smoothstep(0.35, 0.5, normal.y);
    colour *= 1.0 - 0.16 * pitched * smoothstep(0.62, 1.0, fract(vMetres.y * 3.3)) * (1.0 - smoothstep(0.15, 0.5, courses));
  }
  float shade = under ? 0.0 : sunShadow(vMetres, normal, jitter(gl_FragCoord.xy));
  gl_FragColor = finish(colour * daylightOn(normal, under ? 0.3 : 0.97, shade));
}`;
