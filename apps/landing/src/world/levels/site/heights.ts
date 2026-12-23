/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Draws the relief from straight above into a texture of heights, so water can mirror the hills round it. */
import { DoubleSide, HalfFloatType, Mesh, NearestFilter, LinearFilter, type Object3D, OrthographicCamera, RedFormat, Scene, ShaderMaterial, type Texture, type WebGLRenderer, WebGLRenderTarget } from 'three';

export interface Heights {
  texture: Texture;
  dispose(): void;
}

/** `root` must hold `land` in metres or any unit whose scale leads to kilometres; the texture is in kilometres. */
export function drawHeights(renderer: WebGLRenderer, root: Object3D, land: readonly Mesh[], reach: number, size: number): Heights {
  const material = new ShaderMaterial({
    side: DoubleSide, // the camera below is mirrored, which turns every face round
    vertexShader: `varying float vUp; void main() { vec4 at = modelMatrix * vec4(position, 1.0); vUp = at.y; gl_Position = projectionMatrix * viewMatrix * at; }`,
    fragmentShader: `varying float vUp; void main() { gl_FragColor = vec4(vUp, 0.0, 0.0, 1.0); }`,
  });
  const smooth = renderer.extensions.has('OES_texture_half_float_linear') || renderer.capabilities.isWebGL2;
  const target = new WebGLRenderTarget(size, size, { type: HalfFloatType, format: RedFormat, minFilter: smooth ? LinearFilter : NearestFilter, magFilter: smooth ? LinearFilter : NearestFilter });
  // Looking down with +x right and +z down the picture, so v runs with z.
  const camera = new OrthographicCamera(-reach, reach, -reach, reach, 0.1, 200);
  camera.position.set(0, 100, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const scene = new Scene();
  root.updateMatrixWorld(true);
  for (const mesh of land) {
    const copy = new Mesh(mesh.geometry, material);
    copy.matrixAutoUpdate = false;
    copy.matrix.copy(mesh.matrixWorld);
    copy.frustumCulled = false;
    scene.add(copy);
  }
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(before);
  material.dispose();
  return { texture: target.texture, dispose: () => target.dispose() };
}
