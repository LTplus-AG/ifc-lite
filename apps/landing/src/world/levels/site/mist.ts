/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Morning mist lying in the valleys: a layer with a ragged top, integrated along the view ray where it crosses it. */
export const MIST_GLSL = /* glsl */ `
uniform sampler2D mistNoise, mistMap;

/** 1 around the city, 0 where the fine map ends 27 km out; the change takes a third of its width. */
float nearCity(vec2 km) { return 1.0 - smoothstep(12.0, 25.5, length(km)); }

/** Street light on the ground. */
float townLight(vec2 km) { return texture2D(mistMap, km / 54.0 + 0.5).r * nearCity(km); }

/** How thick the layer is at a place: a baked map of cold hollows, torn by slow noise. */
float mistDepth(vec2 km) {
  vec2 drift = vec2(clockTime * 0.0004, -clockTime * 0.00022);
  // Blue is the same map drawn coarser for the whole of the Alps; it thins out towards their rim.
  float broad = texture2D(mistMap, km / 150.0 + 0.5).b * (1.0 - smoothstep(38.0, 72.0, length(km)));
  float place = mix(broad, texture2D(mistMap, km / 54.0 + 0.5).g, nearCity(km));
  float large = texture2D(mistNoise, km * 0.055 + drift).r;
  float small = texture2D(mistNoise, km * 0.21 - drift * 2.0).g;
  return smoothstep(0.34, 1.10, place * 1.3 + (large - 0.5) * 0.62 + (small - 0.5) * 0.20 - 0.10);
}

vec3 mist(vec3 colour, vec3 eye, vec3 at, float lit) {
  if (mistAmount < 0.01) return colour;
  float top = 0.17;
  vec3 path = eye - at;
  float rise = max(path.y, 0.02);
  // Where the ray enters the layer, so the tops slide over the ground as the camera moves.
  float reach = clamp((top - at.y) / rise, 0.0, 1.0);
  if (reach <= 0.0) return colour;
  vec3 entry = at + path * reach * 0.75;
  float depth = mistDepth(entry.xz);
  float slant = length(path) * reach;
  float loss = depth * mistAmount * slant * 7.5 * (0.35 + 0.65 * smoothstep(0.0, 0.1, top - at.y));
  float cover = 1.0 - exp(-loss);
  // The top of the layer catches light on the side that faces the sun.
  vec2 toward = normalize(toSun.xz) * 0.22;
  float relief = clamp(0.5 + (depth - mistDepth(entry.xz + toward)) * 1.6, 0.0, 1.3);
  vec3 light = ambient * vec3(0.95, 0.98, 1.05) * (0.7 + 0.6 * relief) + sunLight * lit * 0.22 * relief;
  light += vec3(1.0, 0.55, 0.22) * lampLight * 0.10 * townLight(entry.xz);
  return mix(colour, light, cover);
}
`;
