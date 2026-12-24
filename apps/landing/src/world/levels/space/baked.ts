/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Surfaces whose light was path-traced and baked with colour, seen from the rest pose. The picture is exact there.
 * When the camera moves, `sheen` adds what the reflection gains or loses against the rest view, taken from a probe of
 * the room, so oak and steel still answer to the eye.
 */
import { FrontSide, Matrix4, Mesh, ShaderMaterial, Texture, Vector3 } from 'three';

export interface Room {
  /** Equirectangular probe of the room, sRGB-encoded, and the linear value white stands for. */
  probe: Texture;
  probeScale: number;
  /** Where the probe stood, and the box its picture is painted on, in level units. */
  center: Vector3;
  min: Vector3;
  max: Vector3;
  /** Camera position the light was baked for. */
  eye: Vector3;
  /** Height in level units above which nothing stands yet: the section of the level around it. */
  top: { value: number };
}

export interface Sheen {
  /** 0 mirror, 1 matt: picks the blur of the probe. */
  roughness: number;
  strength: number;
}

/** `top` of a room that is whole. */
export const NO_SECTION = 1e6;

/** Sampling the probe on the walls of a box, shared by floor, steel and glass. */
export const ROOM_GLSL = /* glsl */ `
uniform sampler2D probe;
uniform float probeScale;
uniform vec3 roomCenter, roomMin, roomMax;
uniform float top;
const float PI_ROOM = 3.14159265;
vec3 decodeLight(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 roomLight(vec3 at, vec3 dir, float blur) {
  vec3 inv = 1.0 / (abs(dir) + 1e-5) * sign(dir + 1e-9);
  vec3 far = max((roomMax - at) * inv, (roomMin - at) * inv);
  vec3 d = normalize(at + dir * min(min(far.x, far.y), far.z) - roomCenter);
  vec2 uv = vec2(atan(d.z, d.x) / (2.0 * PI_ROOM) + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI_ROOM);
  return decodeLight(textureLod(probe, uv, blur * 6.5).rgb) * probeScale;
}
float fresnel(float cosine, float f0) { return f0 + (1.0 - f0) * pow(1.0 - clamp(cosine, 0.0, 1.0), 5.0); }
`;

export const roomUniforms = (room: Room) => ({
  probe: { value: room.probe },
  probeScale: { value: room.probeScale },
  roomCenter: { value: room.center },
  roomMin: { value: room.min },
  roomMax: { value: room.max },
  restEye: { value: room.eye },
  top: room.top,
});

const VERTEX = /* glsl */ `
varying vec2 vAtlas;
varying vec3 vAt, vNormalW;
void main() {
  vAtlas = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vAt = world.xyz;
  vNormalW = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `
${ROOM_GLSL}
uniform sampler2D light;
uniform float scale, roughness, strength, wired;
uniform vec3 restEye;
varying vec2 vAtlas;
varying vec3 vAt, vNormalW;
vec3 shine(vec3 eye, vec3 n) {
  vec3 v = normalize(eye - vAt);
  float c = dot(v, n);
  if (c <= 0.0) return vec3(0.0);
  return roomLight(vAt, reflect(-v, n), roughness) * fresnel(c, 0.04) * (1.0 - 0.6 * roughness);
}
void main() {
  if (vAt.y > top) discard;
  if (wired > 0.5) { gl_FragColor = vec4(1.0); return; }
  vec3 baked = decodeLight(texture2D(light, vAtlas).rgb) * scale;
  #ifdef SHEEN
    vec3 n = normalize(vNormalW);
    vec3 gain = (shine(cameraPosition, n) - shine(restEye, n)) * strength;
    baked = max(baked + gain, baked * 0.35);
  #endif
  gl_FragColor = vec4(baked, 1.0);
}`;

/** `light` holds the bake, sRGB-encoded; `scale` is the linear value its white stands for. */
export function bakedMaterial(light: Texture, scale: number, room: Room, sheen?: Sheen): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    // Sheets seen from both sides have their back in the file, so no surface is drawn on top of itself.
    side: FrontSide,
    defines: sheen ? { SHEEN: '' } : {},
    uniforms: {
      ...roomUniforms(room),
      light: { value: light },
      scale: { value: scale },
      roughness: { value: sheen?.roughness ?? 1 },
      strength: { value: sheen?.strength ?? 0 },
      wired: { value: 0 },
    },
  });
}

/** The engine draws mesh mode by turning `wireframe` on: lines are white then, whatever light the surface carries. */
export function followWires(mesh: Mesh): void {
  mesh.onBeforeRender = (_renderer, _scene, _camera, _geometry, material) => {
    if (!(material instanceof ShaderMaterial) || !material.uniforms.wired) return;
    material.uniforms.wired.value = material.wireframe ? 1 : 0;
    material.uniformsNeedUpdate = true;
  };
}

/** IFC (x east, y north, z up) in metres to a level's axes: Y up, origin at `focus`, one unit is `unit` metres. */
export function ifcToLevel(focus: readonly [number, number, number], unit: number): Matrix4 {
  const k = 1 / unit;
  const [x, y, z] = focus;
  return new Matrix4().set(k, 0, 0, -x * k, 0, 0, k, -z * k, 0, -k, 0, y * k, 0, 0, 0, 1);
}
