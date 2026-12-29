/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** GLSL and materials for the layer that lies over the picture at rest. */
import {
  AddEquation, CustomBlending, DoubleSide, Matrix4, Mesh, OneFactor, PerspectiveCamera, PlaneGeometry, ShaderMaterial, type ShaderMaterialParameters, SrcAlphaFactor, type Texture, Vector2,
  ZeroFactor,
} from 'three';
import { STOPS } from '../journey.js';
import { poseIn } from '../route.js';
import { aim, PLATE_ASPECT } from '../scene.js';

/** The picture under the layer: its depth and how to get from there to level units. One set, filled before each draw. */
export const PICTURE = {
  pictureDepth: { value: null as Texture | null },
  pictureTexel: { value: new Vector2(1, 1) },
  pictureInverse: { value: new Matrix4() },
  pictureReversed: { value: false },
};

/** Needs PICTURE. `nothingAt` is true where the camera sees no geometry, `placeAt` gives level units. */
export const PICTURE_GLSL = /* glsl */ `
uniform highp sampler2D pictureDepth;
uniform vec2 pictureTexel;
uniform mat4 pictureInverse;
uniform bool pictureReversed;
float depthHere() { return texture2D(pictureDepth, gl_FragCoord.xy * pictureTexel).r; }
bool nothingAt(float depth) { return pictureReversed ? depth <= 0.0 : depth >= 1.0; }
vec3 placeAt(float depth) {
  vec2 at = gl_FragCoord.xy * pictureTexel * 2.0 - 1.0;
  vec4 p = pictureInverse * vec4(at, pictureReversed ? max(depth, 1e-7) : min(depth, 0.9999999) * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
/** Whether the picture shows something in front of this fragment. */
bool behindPicture() {
  float depth = depthHere();
  return pictureReversed ? depth > gl_FragCoord.z * 1.0002 : depth < gl_FragCoord.z - 2e-6;
}
/** For what lies on the water or is mirrored in it: whether the picture shows land there, or something that stands on it. */
bool onLand(float water) {
  float depth = depthHere();
  return !nothingAt(depth) && placeAt(depth).y > water;
}
/** 1 behind the white headline at the bottom left, 0 elsewhere. Nothing may get much brighter there. */
float behindHeadline() {
  vec2 at = gl_FragCoord.xy * pictureTexel;
  float wide = pictureTexel.y / pictureTexel.x;
  float right = wide < 1.0 ? 1.0 : 1.0 - smoothstep(0.56, 0.80, at.x);
  return right * (1.0 - smoothstep(0.31, 0.54, at.y));
}
`;

/**
 * Undoes the page's tone curve, changes the light and applies it again, so a path-traced still and the live picture
 * react the same. Pixels the layer leaves alone are passed on bit by bit. Needs TONE; \`life\` and \`lifeOn\` are uniforms.
 */
export const ALIVE = /* glsl */ `
uniform sampler2D life;
uniform float lifeOn;
vec3 unformed(vec3 shown) {
  vec3 c = clamp(shown, 0.0, 1.0);
  c = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  vec3 y = inverse(AGX_MIX) * pow(max(inverse(AGX_OUT) * c, 0.0), vec3(1.0 / 2.4)) - 0.53387;
  vec3 shoulder = step(0.0, y);
  vec3 room = mix(vec3(0.53387), vec3(1.17745 - 0.53387), shoulder);
  vec3 bend = mix(vec3(2.35369), vec3(1.18233), shoulder);
  vec3 w = min(abs(y) / room, 0.985);
  vec3 x = sign(y) * room * w / pow(1.0 - pow(w, bend), 1.0 / bend);
  return max(inverse(AGX_IN) * exp2(x / 0.152746 - 2.08861), 0.0);
}
vec3 alive(vec3 shown) {
  if (lifeOn < 0.5) return shown;
  vec4 change = texture(life, vUv);
  if (abs(change.a - 1.0) < 0.003 && max(change.r, max(change.g, change.b)) * exposure < 3e-4) return shown;
  vec3 light = unformed(shown);
  return clamp(shown + agx(light * change.a + change.rgb * exposure) - agx(light), 0.0, 1.0);
}
`;

/** A material that adds its rgb to the picture and keeps the share in its alpha. Overlapping ones combine in order. */
export function overlay(parameters: ShaderMaterialParameters): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
    toneMapped: false,
    blending: CustomBlending,
    blendEquation: AddEquation,
    blendSrc: OneFactor,
    blendDst: SrcAlphaFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: SrcAlphaFactor,
    ...parameters,
    uniforms: { ...PICTURE, ...parameters.uniforms },
  });
}

/** One quad over the whole picture, for light that falls on everything. The fragment shader finds its place by depth. */
export function sheet(parameters: ShaderMaterialParameters): Mesh<PlaneGeometry, ShaderMaterial> {
  const mesh = new Mesh(new PlaneGeometry(2, 2), overlay({ vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.5, 1.0); }', ...parameters }));
  mesh.frustumCulled = false;
  return mesh;
}

/** Level units to the picture of a stop's rest pose, 0..1 with y down: where a still 16:9 map of it holds a place. */
export function restView(stop: number): Matrix4 {
  const camera = new PerspectiveCamera();
  aim(camera, poseIn(stop, stop, PLATE_ASPECT), PLATE_ASPECT);
  return new Matrix4().set(0.5, 0, 0, 0.5, 0, -0.5, 0, 0.5, 0, 0, 1, 0, 0, 0, 0, 1)
    .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
}

/** Needs `restMatrix`. */
export const REST_GLSL = /* glsl */ `
uniform mat4 restMatrix;
/** Outside 0..1 where the wide picture does not reach. What lies behind its camera would come back mirrored. */
vec2 restUv(vec3 place) {
  vec4 at = restMatrix * vec4(place, 1.0);
  return at.w > 0.0 ? at.xy / at.w : vec2(-1.0);
}
`;

export const stopIndex = (id: string): number => STOPS.findIndex((stop) => stop.id === id);
