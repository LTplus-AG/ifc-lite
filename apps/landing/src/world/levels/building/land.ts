/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The land around the garden, seen from a survey plane: a fifth of a metre per pixel, and blurred where the camera
 * comes close. Next to the garden it borrows the grain of the garden's own lawn and gravel and keeps its own light.
 */
import type { Matrix4, ShaderMaterial, Texture } from 'three';
import { make, type Motion, type Options } from './materials.js';

/** Light of the sunny meadow in the survey picture (Rec. 709 luminance, median west of the garden). */
const MEADOW = 0.082;

interface Ground {
  map: Texture;
  scale: number;
}

/** `home` turns the mesh's own axes into metres around the middle of the house. */
export function landMaterial(motion: Motion, atlas: Texture, scale: number, ground: Ground, home: Matrix4, options: Options): ShaderMaterial {
  return make('baked land', motion, {
    atlas: { value: atlas }, scale: { value: scale }, ground: { value: ground.map }, groundScale: { value: ground.scale }, home: { value: home },
  }, /* glsl */ `
uniform mat4 home;
varying vec2 vUv;
varying vec2 vPlot;
varying float vNear;
void main() {
  vUv = uv;
  vec3 plot = (home * vec4(position, 1.0)).xyz;
  vPlot = plot.xz;
  // Metres from the garden's edge: x -26 to 53, z -21 to 40.
  vec2 off = max(vec2(-26.0, -21.0) - plot.xz, plot.xz - vec2(53.0, 40.0));
  vNear = length(max(off, 0.0));
  vec3 p = position;
  // The survey puts the meadow a hand below the lawn; the water bed, a metre deeper, stays.
  float dry = smoothstep(-0.9, -0.5, plot.y) * step(plot.y, -0.02) * (1.0 - smoothstep(6.0, 40.0, vNear));
  p.y += dry * (-0.02 - plot.y) / home[1][1];
  // The survey's cut-out is a hand wider than the garden: its rim reaches under the lawn, or the sky shows between.
  p.xz += step(vNear, 0.5) * step(vec2(0.0), off) * sign(vec2(13.5, 9.5) - plot.xz) * 0.35 / home[1][1];
  place(p, 0.0);
}`, /* glsl */ `
uniform sampler2D atlas;
uniform sampler2D ground;
uniform float scale;
uniform float groundScale;
varying vec2 vUv;
varying vec2 vPlot;
varying float vNear;
/** There and back again, so that a patch of the garden goes on without a seam. */
vec2 fold(vec2 at, vec2 size) { return size - abs(mod(at, size * 2.0) - size); }
/** The garden from above at a place in metres. */
vec2 garden(vec2 at) { return (at + vec2(26.0, 21.0)) / vec2(79.0, 61.0); }
void main() {
  thin();
  vec3 light = texture2D(atlas, vUv).rgb * scale;
  float near = 1.0 - smoothstep(4.0, 60.0, vNear);
  if (near > 0.0) {
    vec2 lawn = garden(vec2(-18.0, 20.5) + fold(vPlot - vec2(-18.0, 20.5), vec2(44.0, 12.0)));
    vec2 gravel = garden(vec2(-18.0, 35.2) + fold(vPlot - vec2(-18.0, 35.2), vec2(44.0, 4.0)));
    // About five metres of the garden in one pixel: its mean.
    float mean = log2(float(textureSize(ground, 0).x)) - 4.0;
    vec3 grassMean = textureLod(ground, garden(vec2(4.0, 26.5)), mean).rgb;
    vec3 gravelMean = textureLod(ground, garden(vec2(4.0, 37.2)), mean).rgb;
    vec3 grass = texture2D(ground, lawn).rgb;
    float green = smoothstep(1.05, 1.3, light.g / max(max(light.r, light.b), 1e-4));
    // Straight on from the lawn there is only more lawn; the grey spots of the survey there are its blur.
    green = max(green, step(vPlot.x, -26.0) * smoothstep(-15.0, -13.0, vPlot.y) * smoothstep(27.0, 25.0, vPlot.y));
    float shade = min(dot(light, vec3(0.2126, 0.7152, 0.0722)) / ${MEADOW}, 1.1);
    // The garden's own light holds at its edge.
    shade = mix(1.0, shade, smoothstep(0.0, 10.0, vNear));
    vec3 meadow = mix(light * grass / grassMean, grass * groundScale * shade, near);
    vec3 stone = light * texture2D(ground, gravel).rgb / gravelMean;
    light = mix(light, mix(stone, meadow, green), near);
  }
  gl_FragColor = vec4(veil(light), shown());
}`, options);
}
