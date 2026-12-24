/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One full-screen pass and the targets passes write to. */
import {
  AlwaysDepth,
  Camera,
  DepthTexture,
  FloatType,
  GLSL3,
  HalfFloatType,
  type IUniform,
  LinearFilter,
  Mesh,
  NearestFilter,
  NoBlending,
  NoColorSpace,
  PlaneGeometry,
  ShaderMaterial,
  Texture,
  type TextureDataType,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { build } from './building.js';
import { VERTEX } from './shaders/common.js';

export class Quad<U extends Record<string, IUniform>> {
  readonly material: ShaderMaterial;
  private readonly quad: FullScreenQuad;

  constructor(fragmentShader: string, readonly uniforms: U, writesDepth = false) {
    this.material = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERTEX,
      fragmentShader,
      uniforms,
      blending: NoBlending,
      depthTest: writesDepth,
      depthWrite: writesDepth,
      // The target still holds the depth of the frame before; every pixel is replaced.
      depthFunc: AlwaysDepth,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  draw(renderer: WebGLRenderer, target: WebGLRenderTarget | null): void {
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }

  /** Has the shader built in the background, so the first draw into a target like this one does not wait for it. */
  prepare(renderer: WebGLRenderer, target: WebGLRenderTarget): Promise<unknown> {
    const mesh = new Mesh(new PlaneGeometry(2, 2), this.material);
    return build(renderer, mesh, new Camera(), target).finally(() => mesh.geometry.dispose());
  }

  dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}

export interface TargetOptions {
  samples?: number;
  depth?: boolean;
  type?: TextureDataType;
  nearest?: boolean;
}

export function makeTarget(name: string, { samples = 0, depth = false, type = HalfFloatType, nearest = false }: TargetOptions = {}): WebGLRenderTarget {
  const filter = nearest ? NearestFilter : LinearFilter;
  const target = new WebGLRenderTarget(1, 1, {
    samples,
    type,
    minFilter: filter,
    magFilter: filter,
    depthBuffer: depth,
    colorSpace: NoColorSpace,
    generateMipmaps: false,
  });
  target.texture.name = name;
  if (depth) {
    const texture = new DepthTexture(1, 1, FloatType);
    texture.minFilter = texture.magFilter = NearestFilter;
    target.depthTexture = texture;
  }
  return target;
}

/** The depth texture of a target made with `depth: true`. */
export function depthOf(target: WebGLRenderTarget): Texture {
  if (!target.depthTexture) throw new Error(`${target.texture.name} has no depth texture`);
  return target.depthTexture;
}
