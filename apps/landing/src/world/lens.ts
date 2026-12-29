/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Bloom and depth of field. Both read the merged picture; the finishing pass mixes them in. */
import type { Texture, WebGLRenderer, WebGLRenderTarget } from 'three';
import { Matrix4, Vector2 } from 'three';
import { makeTarget, Quad } from './quad.js';
import { GROW, LENS_GATHER, LENS_PREPARE, SHRINK } from './shaders/lens.js';

const LEVELS = 6;

export class Bloom {
  private readonly down: WebGLRenderTarget[] = [];
  private readonly up: WebGLRenderTarget[] = [];
  private readonly shrink = new Quad(SHRINK, { source: { value: null as Texture | null }, texel: { value: new Vector2() }, first: { value: true } });
  private readonly grow = new Quad(GROW, {
    source: { value: null as Texture | null },
    finer: { value: null as Texture | null },
    texel: { value: new Vector2() },
    spread: { value: 0.62 },
  });

  constructor() {
    for (let i = 0; i < LEVELS; i += 1) {
      this.down.push(makeTarget(`bloom down ${i}`));
      if (i < LEVELS - 1) this.up.push(makeTarget(`bloom up ${i}`));
    }
  }

  get texture(): Texture {
    return this.up[0].texture;
  }

  setSize(width: number, height: number): void {
    for (let i = 0; i < LEVELS; i += 1) {
      const w = Math.max(1, width >> (i + 1));
      const h = Math.max(1, height >> (i + 1));
      this.down[i].setSize(w, h);
      this.up[i]?.setSize(w, h);
    }
  }

  render(renderer: WebGLRenderer, source: WebGLRenderTarget): void {
    let from = source;
    this.down.forEach((to, i) => {
      this.shrink.uniforms.source.value = from.texture;
      this.shrink.uniforms.texel.value.set(1 / from.width, 1 / from.height);
      this.shrink.uniforms.first.value = i === 0;
      this.shrink.draw(renderer, to);
      from = to;
    });
    for (let i = LEVELS - 2; i >= 0; i -= 1) {
      this.grow.uniforms.source.value = from.texture;
      this.grow.uniforms.finer.value = this.down[i].texture;
      this.grow.uniforms.texel.value.set(1 / from.width, 1 / from.height);
      this.grow.draw(renderer, this.up[i]);
      from = this.up[i];
    }
  }

  dispose(): void {
    for (const target of [...this.down, ...this.up]) target.dispose();
    this.shrink.dispose();
    this.grow.dispose();
  }
}

export class Lens {
  private readonly prepared = makeTarget('lens prepared');
  private readonly gathered = makeTarget('lens gathered');
  private readonly prepare = new Quad(LENS_PREPARE, {
    source: { value: null as Texture | null },
    depth: { value: null as Texture | null },
    texel: { value: new Vector2() },
    focusAt: { value: 1 },
    unprojection: { value: new Matrix4() },
    reversed: { value: false },
  });
  private readonly gather = new Quad(LENS_GATHER, {
    source: { value: null as Texture | null },
    texel: { value: new Vector2() },
    radius: { value: 0 },
  });

  get texture(): Texture {
    return this.gathered.texture;
  }

  setSize(width: number, height: number): void {
    this.prepared.setSize(width >> 1, height >> 1);
    this.gathered.setSize(width >> 1, height >> 1);
  }

  /** `strength` 1 blurs the far distance over 1.6 % of the picture height. */
  render(renderer: WebGLRenderer, source: Texture, depth: Texture, space: { unprojection: Matrix4; reversed: boolean }, focusAt: number, strength: number): void {
    const { prepare, gather, prepared } = this;
    prepare.uniforms.source.value = source;
    prepare.uniforms.depth.value = depth;
    prepare.uniforms.texel.value.set(0.5 / prepared.width, 0.5 / prepared.height);
    prepare.uniforms.focusAt.value = focusAt;
    prepare.uniforms.unprojection.value = space.unprojection;
    prepare.uniforms.reversed.value = space.reversed;
    prepare.draw(renderer, prepared);
    gather.uniforms.source.value = prepared.texture;
    gather.uniforms.texel.value.set(1 / prepared.width, 1 / prepared.height);
    gather.uniforms.radius.value = strength * prepared.height * 0.016;
    gather.draw(renderer, this.gathered);
  }

  dispose(): void {
    this.prepared.dispose();
    this.gathered.dispose();
    this.prepare.dispose();
    this.gather.dispose();
  }
}
