/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Draws a level's own triangles as lines, hidden ones removed. Alpha holds how much of a pixel they cover. */
import {
  BackSide,
  Color,
  DoubleSide,
  LinearMipmapLinearFilter,
  Material,
  Mesh,
  MeshBasicMaterial,
  ShaderMaterial,
  UnsignedByteType,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { makeTarget } from './quad.js';
import type { LevelScene } from './scene.js';

const wire = new MeshBasicMaterial({ color: 0xffffff, wireframe: true, toneMapped: false, fog: false });
const solid = new MeshBasicMaterial({ colorWrite: false, fog: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const black = new Color(0);

/** Materials that move their vertices must keep their own shader, or the lines would not sit on the surface. */
const movesVertices = (material: Material): boolean =>
  material instanceof ShaderMaterial || Object.hasOwn(material, 'onBeforeCompile');

/** A surface seen only from within is a painted sky, not a part of the model. */
const isBackdrop = (material: Material | Material[]): boolean => !Array.isArray(material) && material.side === BackSide;

/** Smaller versions of the picture tell the last pass how crowded the lines around a pixel are. */
export function withCrowding(target: WebGLRenderTarget): WebGLRenderTarget {
  target.texture.generateMipmaps = true;
  target.texture.minFilter = LinearMipmapLinearFilter;
  return target;
}

export class Wires {
  private readonly targets: [WebGLRenderTarget, WebGLRenderTarget] = [
    withCrowding(makeTarget('wires parent', { samples: 4, type: UnsignedByteType })),
    withCrowding(makeTarget('wires child', { samples: 4, type: UnsignedByteType })),
  ];

  constructor() {
    for (const target of this.targets) target.depthBuffer = true;
  }

  setSize(width: number, height: number): void {
    for (const target of this.targets) target.setSize(width, height);
  }

  render(renderer: WebGLRenderer, layer: LevelScene, slot: 0 | 1): WebGLRenderTarget {
    const target = this.targets[slot];
    const { scene, camera } = layer;
    const { background, fog } = scene;
    const restore: Array<() => void> = [];
    const swap = (pass: 'solid' | 'wire'): void => {
      // Also what is hidden: its shaders are built with the others, for when it shows.
      scene.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        const own = object.material as Material | Material[];
        if (isBackdrop(own)) {
          const { visible } = object;
          object.visible = false;
          restore.push(() => { object.visible = visible; });
          return;
        }
        const next = (material: Material): Material => {
          if (!movesVertices(material)) return pass === 'solid' ? solid : wire;
          const flags = material as Material & { wireframe?: boolean };
          const { colorWrite, polygonOffset, polygonOffsetFactor, polygonOffsetUnits, wireframe } = flags;
          restore.push(() => Object.assign(flags, { colorWrite, polygonOffset, polygonOffsetFactor, polygonOffsetUnits, wireframe }));
          Object.assign(flags, pass === 'solid'
            ? { colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }
            : { wireframe: true });
          return flags;
        };
        object.material = Array.isArray(own) ? own.map(next) : next(own);
        restore.push(() => { object.material = own; });
      });
    };
    const undo = (): void => {
      for (const step of restore.reverse()) step();
      restore.length = 0;
    };
    scene.background = null;
    scene.fog = null;
    renderer.setRenderTarget(target);
    renderer.setClearColor(black, 0);
    renderer.clear();
    swap('solid');
    renderer.render(scene, camera);
    undo();
    swap('wire');
    renderer.render(scene, camera);
    undo();
    scene.background = background;
    scene.fog = fog;
    return target;
  }

  dispose(): void {
    for (const target of this.targets) target.dispose();
  }
}
