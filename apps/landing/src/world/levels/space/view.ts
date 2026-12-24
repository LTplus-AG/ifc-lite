/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What lies beyond the glass: a panorama of the lake and the Alps that only shows through the glazing, and the panes. */
import { BackSide, DoubleSide, Mesh, ShaderMaterial, SphereGeometry, Texture, Vector3, Vector4 } from 'three';
import { followWires, ROOM_GLSL, roomUniforms, type Room } from './baked.js';

/** An opening in the facade, in level units: its plane (`axis` 0 is x, 2 is z), and its extent along the wall and up. */
export interface Opening {
  axis: 0 | 2;
  at: number;
  from: number;
  to: number;
  low: number;
  high: number;
}

export interface Panorama {
  texture: Texture;
  scale: number;
  /** Part of the sphere the file covers, in turns: u0, u1 (azimuth, east is 0.5) and v0, v1 (from the zenith). */
  window: [number, number, number, number];
}

/** `panorama()` looks up both pictures; `sharp` is the share of the fine one. */
export const PANORAMA_GLSL = /* glsl */ `
uniform sampler2D view, around;
uniform float scale, aroundScale;
uniform vec4 part;
vec3 decode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 panorama(vec3 d, out float sharp) {
  vec2 uv = vec2(atan(d.z, d.x) / 6.2831853 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / 3.14159265);
  // The seam of atan lies due west, behind the rest view: no mip levels, so it cannot show as a line.
  vec3 far = decode(textureLod(around, uv, 0.0).rgb) * aroundScale;
  vec2 near = (uv - part.xz) / (part.yw - part.xz);
  vec2 edge = smoothstep(vec2(0.0), vec2(0.03), near) * smoothstep(vec2(0.0), vec2(0.03), 1.0 - near);
  sharp = edge.x * edge.y;
  return mix(far, decode(textureGrad(view, clamp(near, 0.0, 1.0), dFdx(near), dFdy(near)).rgb) * scale, sharp);
}`;

const DOME_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 clip = projectionMatrix * viewMatrix * vec4(position * RADIUS + cameraPosition, 1.0);
  // Behind everything: the engine may run its depth buffer either way round.
  #ifdef USE_REVERSED_DEPTH_BUFFER
    gl_Position = vec4(clip.xy, 0.0, clip.w);
  #else
    gl_Position = clip.xyww;
  #endif
}`;

const DOME_FRAGMENT = /* glsl */ `
${PANORAMA_GLSL}
uniform vec4 openings[2];
uniform vec2 planes;
uniform float open, wired;
varying vec3 vDir;
void main() {
  if (wired > 0.5) discard;
  vec3 d = normalize(vDir);
  // East wall (x) and south wall (z): keep the ray only when it leaves the room through the glass.
  float tx = (planes.x - cameraPosition.x) / d.x, tz = (planes.y - cameraPosition.z) / d.z;
  vec2 e = cameraPosition.zy + d.zy * tx, s = cameraPosition.xy + d.xy * tz;
  bool east = tx > 0.0 && d.x > 0.0 && e.x > openings[0].x && e.x < openings[0].y && e.y > openings[0].z && e.y < openings[0].w;
  bool south = tz > 0.0 && d.z > 0.0 && s.x > openings[1].x && s.x < openings[1].y && s.y > openings[1].z && s.y < openings[1].w;
  bool outside = cameraPosition.x > planes.x || cameraPosition.z > planes.y;
  if (!(east || south) && (open < 0.5 || outside)) discard;
  float sharp;
  gl_FragColor = vec4(panorama(d, sharp), 1.0);
}`;

/** `sharp` covers the lake as the rest pose sees it, `around` the whole sphere for every other way out. */
export function dome(sharp: Panorama, around: Panorama, east: Opening, south: Opening, radius: number): Mesh {
  const window = (o: Opening): Vector4 => new Vector4(o.from, o.to, o.low, o.high);
  const material = new ShaderMaterial({
    vertexShader: DOME_VERTEX,
    fragmentShader: DOME_FRAGMENT,
    defines: { RADIUS: radius.toFixed(1) },
    uniforms: {
      view: { value: sharp.texture },
      scale: { value: sharp.scale },
      part: { value: new Vector4(...sharp.window) },
      around: { value: around.texture },
      aroundScale: { value: around.scale },
      openings: { value: [window(east), window(south)] },
      planes: { value: [east.at, south.at] },
      open: { value: 0 },
      wired: { value: 0 },
    },
    side: BackSide,
    depthWrite: false,
  });
  const mesh = new Mesh(new SphereGeometry(1, 48, 24), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.name = 'View';
  followWires(mesh);
  return mesh;
}

const PANE_VERTEX = /* glsl */ `
varying vec3 vAt, vN;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vAt = world.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const PANE_FRAGMENT = /* glsl */ `
${ROOM_GLSL}
uniform vec3 tint;
uniform float wired;
varying vec3 vAt, vN;
void main() {
  if (vAt.y > top) discard;
  if (wired > 0.5) { gl_FragColor = vec4(1.0); return; }
  vec3 v = normalize(cameraPosition - vAt);
  vec3 n = dot(v, vN) > 0.0 ? vN : -vN;
  // Two surfaces, as in glass() of world/blender/space_kit.py: insulating glass with a coating against reflections.
  float r = fresnel(dot(v, n), 0.04), f = 2.0 * r / (1.0 + r);
  // Panes bow a little: the reflection leans with the height on the glass.
  vec3 bowed = normalize(n + vec3(0.0018 * sin(vAt.y * 1.9 + vAt.x * 0.7), 0.0024 * sin(vAt.x * 1.3 + vAt.z), 0.0));
  // The probe holds the sun patches at one spot only; held back, so they do not flare where the real ones would not.
  vec3 mirror = min(roomLight(vAt, reflect(-v, bowed), 0.0), vec3(0.4)) * f;
  gl_FragColor = vec4(mirror, 1.0 - tint.g * (1.0 - f));
}`;

/** One sheet per lite. Premultiplied: what passes through is dimmed, what is reflected is added. */
export function paneMaterial(room: Room): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: PANE_VERTEX,
    fragmentShader: PANE_FRAGMENT,
    uniforms: { ...roomUniforms(room), tint: { value: new Vector3(0.9, 0.925, 0.915) }, wired: { value: 0 } },
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    side: DoubleSide,
  });
}
