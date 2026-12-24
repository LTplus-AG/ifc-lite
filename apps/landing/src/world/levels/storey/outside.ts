/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * On the way into the corner room lake, boats and mountains become those its windows show, so that there is one view outside.
 * The picture is laid over garden, lake and sky before the house is drawn. What is below the horizon in it lies flat on the
 * ground, seen from where the camera is, and only settles into the picture of the room as the camera gets there.
 */
import { BackSide, CustomBlending, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, SphereGeometry, SrcAlphaFactor, Vector3, Vector4, ZeroFactor } from 'three';
import type { LevelContext } from '../../contract.js';
import { json, originOf } from '../building/house.js';
import { PANORAMA_GLSL, type Panorama } from '../space/view.js';

/** Building axes, metres: EYE in world/city/outlook.py, and the lawn, which lies a little above the lake. */
const TAKEN = new Vector3(8, 8.4, 2.5);
const GROUND = -0.9;

type Picture = Pick<Panorama, 'scale' | 'window'>;

export interface Outside {
  mesh: Mesh<SphereGeometry, ShaderMaterial>;
  /** Shares of 0 to 1: how much of it is there, and how far it has settled. */
  show(there: number, settled: number): void;
  dispose(): void;
}

/** `exposure` is that of the level it is shown in over that of the room; `order` puts it behind the house. */
export async function outside(context: LevelContext, exposure: number, order: number): Promise<Outside> {
  const [sheet, view, around] = await Promise.all([
    json<{ view: Picture; around: Picture }>(context, 'space/space.json'),
    context.texture('space/view.webp', 'data'),
    context.texture('space/around.webp', 'data'),
  ]);
  const origin = originOf('storey');
  const material = new ShaderMaterial({
    name: 'outside the room',
    side: BackSide,
    depthTest: false,
    depthWrite: false,
    // The alpha in the picture says how much of the house is left (leave.ts): all of what is out here.
    blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
    uniforms: {
      view: { value: view }, scale: { value: sheet.view.scale / exposure }, part: { value: new Vector4(...sheet.view.window) },
      around: { value: around }, aroundScale: { value: sheet.around.scale / exposure },
      taken: { value: TAKEN.clone().sub(origin) }, ground: { value: GROUND - origin.y }, there: { value: 0 }, settled: { value: 0 },
    },
    vertexShader: /* glsl */ `
varying vec3 vRay;
void main() {
  vRay = position;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
}`,
    fragmentShader: /* glsl */ `
#define FAR 400.0
uniform vec3 taken;
uniform float ground, there, settled;
varying vec3 vRay;
${PANORAMA_GLSL}
void main() {
  vec3 ray = normalize(vRay);
  // Further out than the boats all of it stands upright, or what the lake mirrors there would run into long streaks.
  float reach = ray.y < 0.0 ? clamp((ground - cameraPosition.y) / ray.y, 1.0, FAR) : FAR;
  ray = normalize(cameraPosition + ray * reach - mix(taken, cameraPosition, settled));
  float sharp;
  vec3 light = panorama(ray, sharp);
  // The coarse part around it is for the corner of an eye that is in the room already.
  gl_FragColor = vec4(light, there * mix(sharp, 1.0, settled));
}`,
  });
  const mesh = new Mesh(new SphereGeometry(100, 48, 24), material);
  mesh.name = 'outside';
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  mesh.raycast = () => undefined;
  mesh.visible = false;
  return {
    mesh,
    show(there, settled) {
      mesh.visible = there > 0;
      material.uniforms.there.value = there;
      material.uniforms.settled.value = settled;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
