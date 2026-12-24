/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The sky as a dome that rides with the camera. */
import { BackSide, Mesh, ShaderMaterial, SphereGeometry } from 'three';
import { DAYLIGHT_GLSL, type DaylightUniforms } from './daylight.js';

export function createSky(uniforms: DaylightUniforms): Mesh<SphereGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    name: 'sky',
    side: BackSide,
    depthWrite: false,
    uniforms,
    vertexShader: /* glsl */ `
varying vec3 vRay;
void main() {
  vRay = position;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position * 100.0, 1.0);
}`,
    fragmentShader: `${DAYLIGHT_GLSL}
varying vec3 vRay;
void main() {
  vec3 ray = normalize(vRay);
  vec3 above = skyColour(vec3(ray.x, max(ray.y, 0.0), ray.z));
  gl_FragColor = vec4(mix(above, farAir(ray, 0.0), smoothstep(0.0, -0.05, ray.y)), 1.0);
}`,
  });
  const dome = new Mesh(new SphereGeometry(1, 48, 24), material);
  dome.name = 'sky';
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  return dome;
}
