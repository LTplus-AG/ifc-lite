/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The table of type. One mesh; every letter is found, raised, shadowed and lit per pixel, so it is sharp at any zoom. */
import { COMMON } from './common.glsl.js';
import { DIE_GLSL } from '../bits/die.glsl.js';

export const TABLE_VERTEX = /* glsl */ `
attribute float along;
attribute float slope;
varying vec3 vPoint;
varying vec2 vTable;
varying float vSlope;
void main() {
  vPoint = position;
  vTable = vec2(position.x, along);
  vSlope = slope;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const TABLE_FRAGMENT = /* glsl */ `
${COMMON}
${DIE_GLSL}
varying vec3 vPoint;
varying vec2 vTable;
varying float vSlope;

float shadowOf(vec2 q, float h, float top, vec2 to, float rise, Row r) {
  float reach = (top - h) / rise;
  if (reach <= 0.0) return 1.0;
  float open = 1.0;
  float jitter = 0.75 + 0.5 * hash(gl_FragCoord.xy);
  for (int i = 0; i < SHADOW_STEPS; i++) {
    float s = reach * pow((float(i) + jitter) / float(SHADOW_STEPS), 1.35);
    vec3 info;
    float d = glyph(q + to * s, r, info);
    float height = RELIEF * r.size * raiseOf(info.x) * info.z;
    float soft = 0.014 + 0.10 * s / r.size;
    float lit = smoothstep(-soft, soft, d);
    open = min(open, mix(1.0, lit, smoothstep(-0.02, 0.05, (height - h - s * rise) / r.size)));
  }
  return open;
}

vec3 paperMode(float cover, vec3 info, float d, float w) {
  float strength = info.x < 0.5 ? 0.30 : 1.0;
  if (uMode == 1) return mix(vec3(0.973, 0.973, 0.956), vec3(0.0056), cover * strength * step(0.01, raiseOf(info.x)));
  float line = 1.0 - smoothstep(0.0, 1.0, (abs(d) - 0.004) / max(w, 0.004));
  return NIGHT + vec3(0.62, 0.60, 0.55) * line * strength * step(0.01, raiseOf(info.x)) * info.z;
}

void main() {
  vec3 ray = vPoint - cameraPosition;
  float far = length(ray);
  ray /= far;
  float cs = cos(vSlope), sn = sin(vSlope);
  vec3 up = vec3(0.0, cs, -sn);
  vec3 back = vec3(0.0, -sn, -cs);
  float down = max(-dot(ray, up), 0.02);
  // Table frame: x, distance behind the hero line, height.
  vec2 run = vec2(ray.x, dot(ray, back)) / down;
  Row r = rowAt(vTable);
  float top = RELIEF * r.size;
  vec2 start = vTable - run * top;

  // Size of a pixel, and of the blur of the lens, across and along the table, in em.
  float blur = uFocus.y * max(abs(far / uFocus.x - 1.0) - 0.07, 0.0) * min(far, uFocus.x);
  vec2 bare = vec2(1.0, 1.0 / down) * far * uPixel / r.size;
  vec2 pixel = bare + min(vec2(1.0, 1.0 / down) * blur / r.size, 0.15);

  // Faces of the letters: exact outline on the plane they reach.
  vec3 info;
  float d = glyph(start, r, info);
  float height = top * raiseOf(info.x) * info.z;
  vec2 face = start + run * (top - height);
  vec3 faceInfo;
  d = glyph(face, r, faceInfo);
  float e = 0.012 * r.size;
  vec3 skip;
  vec2 grad = vec2(glyph(face + vec2(e, 0.0), r, skip), glyph(face + vec2(0.0, e), r, skip)) - d;
  vec2 dir = length(grad) > 1e-5 ? normalize(grad) : vec2(0.0, 1.0);
  float w = max(length(dir * pixel), 1e-5);
  // Letters give way to an even tone well before their strokes reach the size of a pixel.
  float fade = 1.0 - smoothstep(0.10, 0.24, length(bare) * 0.8);
  float raised = raiseOf(faceInfo.x);
  // Height above the baseline: far lines become one thin even stroke each.
  float feet = mod((face.y - r.front) / r.size, PITCH) - BASELINE;
  float cover = clamp(0.5 - d / w, 0.0, 1.0);
  float strip = smoothstep(-0.05, 0.12, feet) * smoothstep(0.78, 0.55, feet);
  cover = mix(0.16 * strip * faceInfo.z, cover, fade) * smoothstep(0.0, 0.03, raised);

  if (uMode > 0) {
    gl_FragColor = vec4(paperMode(cover, faceInfo, d, w), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  // Everything that is not a face: walk the ray down between the letters to a side or to the table.
  vec2 q = start;
  float k = 0.0;
  float before = 0.0;
  bool wall = false;
  float lateral = max(length(run), 0.05);
  float hd = d;
  vec3 hit = info;
  // Along a side the outline stays near for the whole way, and steps as short as that distance would run out before the
  // table is reached. So every step is at least its share of what is left, and the last one ends on the table. Only rays
  // close to a side need them all.
  float last = 0.0;
  for (int i = 0; i < MARCH_STEPS; i++) {
    q = start + run * k;
    hd = glyph(q, r, hit);
    float solid = top * raiseOf(hit.x) * hit.z;
    if (hd < 0.0 && solid > 0.0 && top - k <= solid) { wall = true; break; }
    float gone = (k - before) * lateral / r.size;
    if (last + hd < gone) {
      // A corner may lie between the last two places: look where it would be.
      float between = mix(before, k, clamp(0.5 + 0.5 * (last - hd) / gone, 0.0, 1.0));
      float there = glyph(start + run * between, r, hit);
      solid = top * raiseOf(hit.x) * hit.z;
      if (there < 0.0 && solid > 0.0 && top - between <= solid) { wall = true; k = between; break; }
    }
    if (k >= top) break;
    before = k;
    last = hd;
    float share = (top - k) / float(max(MARCH_STEPS - 1 - i, 1));
    k = min(k + max(clamp(hd, clamp(bare.x, 0.0015, 0.008), 0.06) * r.size / lateral, share), top);
  }
  if (wall && k > 0.0) {
    // Close in on the side itself, so that its foot is a clean line however near the camera is.
    float after = k;
    for (int i = 0; i < 6; i++) {
      k = 0.5 * (before + after);
      hd = glyph(start + run * k, r, hit);
      if (hd < 0.0 && top - k <= top * raiseOf(hit.x) * hit.z) after = k; else before = k;
    }
    k = after;
    q = start + run * k;
    hd = glyph(q, r, hit);
  }
  if (!wall) { k = top; q = vTable; hd = glyph(q, r, hit); }
  float h = top - k;
  vec3 at = vPoint + up * h;
  vec3 toLamp = normalize(LAMP - at);
  vec3 lampHere = vec3(toLamp.x, dot(toLamp, back), dot(toLamp, up));
  float rise = max(lampHere.z, 0.03) / length(lampHere.xy);
  vec2 to = normalize(lampHere.xy);
  float fromSphere = pastSphere(at, toLamp);
  float light = pool(at) * fromSphere;
  vec3 away = at - BALL;
  float under = SPHERE * SPHERE / max(dot(away, away), 0.64);
  float sphereAir = 1.0 - 0.62 * under * clamp(-normalize(away).y + 0.35, 0.0, 1.0) - 0.36 * smoothstep(0.62, 0.05, length(away.xz) / SPHERE);

  vec3 colour;
  if (wall && fade > 0.02) {
    vec2 g = vec2(glyph(q + vec2(e, 0.0), r, skip), glyph(q + vec2(0.0, e), r, skip)) - hd;
    g = length(g) > 1e-5 ? normalize(g) : -normalize(run + 1e-6);
    vec3 n = vec3(1, 0, 0) * g.x + back * g.y;
    float own = max(dot(n, toLamp), 0.0);
    float open = own > 0.0 ? shadowOf(q + g * 0.02 * r.size, h, top, to, rise, r) : 0.0;
    float depth = clamp(h / (top * max(raiseOf(hit.x), 0.05)), 0.0, 1.0);
    vec3 metal = mix(vec3(0.12, 0.115, 0.11), vec3(0.40, 0.38, 0.35), step(0.5, hit.x));
    colour = metal * (WARM * own * open * light * 0.9 + room(reflect(ray, n), 0.5) * 0.22 * depth * light + COOL * 0.010 * depth);
    #ifdef DIE
    if (hit.x > 1.5) colour = mix(colour, vec3(0.0047, 0.0045, 0.0044), onDie(q));
    #endif
  } else {
    float open = mix(1.0, shadowOf(q, 0.0, top, to, rise, r), fade);
    float near = hit.z * raiseOf(hit.x);
    float corner = mix(1.0, mix(0.35, 1.0, smoothstep(0.0, 0.10, hd)), near * fade);
    float close = far * uPixel;
    float grain = noise(q * 46.0) * 0.5 + noise(q * vec2(13.0, 150.0)) * 0.5
      + (noise(q * vec2(120.0, 1400.0)) - 0.5) * smoothstep(0.0016, 0.0004, close)
      + (noise(q * vec2(1900.0, 9000.0)) - 0.5) * 0.7 * smoothstep(0.0002, 0.00005, close);
    vec3 n = normalize(up + vec3(noise(q * 60.0) - 0.5, 0.0, noise(q * 60.0 + 7.0) - 0.5) * 0.05);
    vec3 stone = vec3(0.0062, 0.0063, 0.0066) * (0.75 + 0.5 * grain);
    float graze = pow(max(1.0 - down, 0.0), 4.0);
    colour = stone * (WARM * 9.0 * max(lampHere.z, 0.0) * open * light + COOL * 0.05 * corner)
      + room(reflect(ray, n), 0.42) * (0.010 + 0.16 * graze) * corner * mix(0.35, 1.0, open) * light;
    colour *= sphereAir;
  }
  if (fade < 1.0) colour = mix(vec3(0.0042, 0.0040, 0.0038) * light * 4.0, colour, fade);

  if (cover > 0.001) {
    // A face: planed metal, each letter set a hair differently, a small bevel that catches the lamp.
    vec2 lean = (vec2(faceInfo.y, fract(faceInfo.y * 57.31)) - 0.5) * 0.11 * fade;
    float brush = fade * noise(face / r.size * vec2(240.0, 9.0)) - 0.5;
    float bevel = (1.0 - smoothstep(0.0, 0.016, -d)) * fade;
    vec3 n = normalize(up + vec3(lean.x + brush * 0.05, 0.0, 0.0) + back * lean.y
      + (vec3(1, 0, 0) * dir.x + back * dir.y) * bevel * 0.8);
    float tone = faceInfo.x < 0.5 ? 0.22 : faceInfo.x < 1.5 ? 0.68 : 1.0;
    // The foreground stays quiet: the lines in front of the hero line sink into the dark.
    if (faceInfo.x < 0.5) tone *= mix(0.05, 1.0, smoothstep(-3.6, -0.5, face.y)) * mix(1.0, 0.10, smoothstep(0.8, 3.4, face.x) * smoothstep(0.2, -0.8, face.y));
    float worn = mix(1.0, 0.86 + 0.28 * noise(face / r.size * 7.0 + faceInfo.y * 90.0), fade);
    vec3 there = vPoint + up * height - ray * (height / down) * 0.0;
    float lit = pool(there) * mix(0.45, 1.0, pastSphere(there, toLamp));
    vec3 metal = vec3(0.98, 0.93, 0.86) * tone * worn;
    sphereAir = mix(sphereAir, 1.0, 0.4);
    vec3 sheen = metal * sphereAir * (room(reflect(ray, n), 0.24) * 0.85 + WARM * 0.9 * max(dot(n, toLamp), 0.0)) * lit;
    #ifdef DIE
    if (faceInfo.x > 1.5) sheen = dieOnType(sheen, face, far * uPixel);
    #endif
    colour = mix(colour, sheen, cover);
  }
  colour = throughAir(colour, ray, far);
  gl_FragColor = vec4(colour, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const SPHERE_VERTEX = /* glsl */ `
varying vec3 vPoint;
void main() {
  vPoint = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** The point: a small steel ball. It mirrors the table and its type, traced against the flat part of the table. */
export const SPHERE_FRAGMENT = /* glsl */ `
${COMMON}
varying vec3 vPoint;
uniform float uPaper;
uniform float uHeroZ;

vec3 mirrored(vec3 p, vec3 r) {
  if (r.y > -0.02) return room(r, 0.07);
  float s = (TABLE - p.y) / r.y;
  vec3 at = p + r * s;
  vec2 q = vec2(at.x, uHeroZ - at.z);
  Row row = rowAt(q);
  vec3 info;
  float d = glyph(q, row, info);
  float w = (0.03 + s * 0.05) / row.size;
  float cover = clamp(0.5 - d / w, 0.0, 1.0) * raiseOf(info.x);
  float light = pool(at) * pastSphere(at, normalize(LAMP - at));
  vec3 stone = vec3(0.0062, 0.0063, 0.0066) * WARM * 2.6;
  vec3 face = vec3(0.98, 0.93, 0.86) * (info.x < 0.5 ? 0.16 : info.x < 1.5 ? 0.4 : 0.7);
  return mix(mix(stone, face, cover) * light, room(r, 0.3) * 0.25, smoothstep(6.0, 30.0, s));
}

void main() {
  vec3 n = normalize(vPoint - BALL);
  vec3 ray = normalize(vPoint - cameraPosition);
  if (uMode > 0) {
    float rim = smoothstep(0.32, 0.22, -dot(ray, n));
    vec3 ground = uMode == 1 ? vec3(0.973, 0.973, 0.956) : NIGHT;
    vec3 inkOf = uMode == 1 ? vec3(0.0056) : vec3(0.62, 0.60, 0.55);
    gl_FragColor = vec4(mix(ground, inkOf, rim), 1.0);
  } else {
    // Turned on a lathe, then used: fine rings about a tilted axis, a few hairline marks across them.
    const vec3 AXIS = vec3(0.359, 0.798, 0.484);
    float turn = dot(n, AXIS);
    vec3 along = normalize(AXIS - n * turn + 1e-6);
    float px = length(vPoint - cameraPosition) * uPixel / SPHERE;
    float ring = (noise(vec2(turn * 150.0, 3.0)) - 0.5) * smoothstep(0.012, 0.003, px)
      + (noise(vec2(turn * 46.0, 9.0)) - 0.5) * 0.7;
    float mark = smoothstep(0.80, 0.93, noise(vec2(dot(n, vec3(0.7, -0.2, 0.68)) * 34.0, dot(n, vec3(0.1, 0.9, -0.3)) * 2.2)));
    vec3 r = reflect(ray, normalize(n + along * ring * 0.045 + mark * 0.018));
    float fresnel = pow(1.0 - clamp(-dot(ray, n), 0.0, 1.0), 5.0);
    vec3 steel = mix(vec3(0.30, 0.295, 0.29), vec3(1.0), fresnel);
    vec3 metal = mirrored(vPoint, r) * steel * (0.90 + 0.16 * ring) * (0.55 + 0.45 * smoothstep(-0.95, -0.2, n.y));
    float key = max(dot(n, normalize(LAMP - vPoint)), 0.0);
    metal += steel * WARM * 0.05 * key * uAwake;
    // As stop mesh leaves it: the same numbers as BALL_FRAGMENT there.
    float soft = max(dot(mat3(viewMatrix) * n, normalize(vec3(-0.55, 0.7, 0.55))) * 0.8 + 0.2, 0.0);
    vec3 paper = vec3(3.0, 3.0, 2.95) * (0.10 + 0.95 * soft * soft);
    gl_FragColor = vec4(mix(metal, paper, uPaper), 1.0);
  }
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const BACKDROP_FRAGMENT = /* glsl */ `
${COMMON}
varying vec3 vPoint;
void main() {
  vec3 dir = normalize(vPoint - cameraPosition);
  gl_FragColor = vec4(uMode == 1 ? vec3(0.973, 0.973, 0.956) : uMode == 2 ? NIGHT : air(dir), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
