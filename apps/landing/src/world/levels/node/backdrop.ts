/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The room behind the connection, out of focus: a panorama from the rest eye on a sphere around it. */
import { BackSide, Mesh, ShaderMaterial, SphereGeometry, Texture, Vector3 } from 'three';
import { followWires } from '../space/baked.js';

const VERTEX = /* glsl */ `
uniform vec3 restEye;
varying vec3 vDir;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vDir = world.xyz - restEye;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `
uniform sampler2D view;
uniform float scale, wired;
varying vec3 vDir;
vec3 decode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  if (wired > 0.5) discard;
  vec3 d = normalize(vDir);
  float u = atan(d.z, d.x) / 6.2831853 + 0.5, v = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
  gl_FragColor = vec4(decode(textureLod(view, vec2(u, v), 0.0).rgb) * scale, 1.0);
}`;

/** `eye` in level units. The sphere is as large as the room is deep, so the background slides a little as you move. */
export function backdrop(view: Texture, scale: number, eye: Vector3, radius = 34): Mesh<SphereGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: { view: { value: view }, scale: { value: scale }, restEye: { value: eye }, wired: { value: 0 } },
    side: BackSide,
    // No depth: the drawing takes it for paper, and the lens for far away.
    depthWrite: false,
  });
  const mesh = new Mesh(new SphereGeometry(radius, 64, 32), material);
  mesh.position.copy(eye);
  mesh.name = 'Backdrop';
  followWires(mesh);
  return mesh;
}
