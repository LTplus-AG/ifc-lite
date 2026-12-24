/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="vite/client" />
declare module 'virtual:world-files' {
  /** Paths under public/world, such as `site/plate-s.avif`. */
  const files: string[];
  export default files;
  /** Published names of the folders that have one, such as `city-1a2b3c4d` for `city`. */
  export const folders: Record<string, string>;
}

declare module 'n8ao' {
  import type { Camera, Color, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';
  /** The parts of N8AOPass this app uses. */
  export class N8AOPass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    beautyRenderTarget: WebGLRenderTarget;
    scene: Scene;
    camera: Camera;
    renderToScreen: boolean;
    configuration: {
      aoRadius: number;
      distanceFalloff: number;
      intensity: number;
      color: Color;
      halfRes: boolean;
      gammaCorrection: boolean;
      autoRenderBeauty: boolean;
      transparencyAware: boolean;
      screenSpaceRadius: boolean;
    };
    setQualityMode(mode: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra'): void;
    setSize(width: number, height: number): void;
    render(renderer: WebGLRenderer, write: WebGLRenderTarget, read: WebGLRenderTarget, delta: number, mask: boolean): void;
    dispose(): void;
  }
}
