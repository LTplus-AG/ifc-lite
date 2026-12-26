/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Contact shading in corners. The pass is a large file and only decent hardware uses it, so it comes after the first pictures. */
import { Color, type PerspectiveCamera, Scene, type Vector2, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import type { N8AOPass } from 'n8ao';
import type { Quality } from './contract.js';
import { RANK, type Ready } from './ready.js';

export class Occlusion {
  private pass: N8AOPass | null = null;
  private wanted = false;

  constructor(private readonly quality: Quality, private readonly camera: PerspectiveCamera, private readonly ready: Ready, private readonly again: () => void) {}

  /** Draws `picture` with its corners darkened into `into` and returns that, or `picture` itself while this is not ready. */
  draw(renderer: WebGLRenderer, picture: WebGLRenderTarget, into: WebGLRenderTarget, strength: number, size: Vector2): WebGLRenderTarget {
    if (!this.wanted) this.load(size);
    const { pass } = this;
    if (!pass) return picture;
    pass.beautyRenderTarget = picture;
    pass.configuration.intensity = 2.2 * strength;
    const draw = (card: WebGLRenderer): void => pass.render(card, into, picture, 0, false);
    if (!this.ready.has(this, RANK.occlusion, draw)) return picture;
    draw(renderer);
    return into;
  }

  private load(size: Vector2): void {
    this.wanted = true;
    void import('n8ao').then(({ N8AOPass: Pass }) => {
      const pass = new Pass(new Scene(), this.camera, size.x, size.y);
      pass.renderToScreen = false;
      Object.assign(pass.configuration, {
        autoRenderBeauty: false,
        transparencyAware: false,
        gammaCorrection: false,
        aoRadius: 0.05,
        distanceFalloff: 0.6,
        halfRes: this.quality !== 'high',
        color: new Color(0x06070a),
      });
      pass.setQualityMode(this.quality === 'high' ? 'Medium' : 'Low');
      pass.setSize(size.x, size.y);
      this.pass = pass;
      this.again();
    }, (error: unknown) => console.warn('[world] no ambient occlusion', error));
  }

  setSize(width: number, height: number): void {
    this.pass?.setSize(width, height);
  }

  dispose(): void {
    this.pass?.dispose();
  }
}
