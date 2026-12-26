/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A graphics card for tests: draws nothing, but keeps the books on what lies on it and who has freed what. */
import { type Camera, Color, type Material, Mesh, type Object3D, WebGLRenderer, WebGLRenderTarget } from 'three';

type Freed = WebGLRenderTarget | Material | Mesh['geometry'];

export interface Work {
  kind: 'build' | 'clear' | 'draw';
  into: WebGLRenderTarget | null;
  /** Visible meshes, for a build or a draw. */
  meshes: Mesh[];
  autoClear: boolean;
}

/** `onWork` is called with every build, clear and draw, after it has been written down. */
export function testCard(onWork: (work: Work, count: number) => void = () => undefined) {
  /** What was put on the card and has not been freed, as three does it: a `dispose` event takes it off. */
  const held = new Set<Freed>();
  const done: Work[] = [];
  const hold = (thing: Freed): void => {
    if (held.has(thing)) return;
    held.add(thing);
    const off = (): void => {
      held.delete(thing);
      thing.removeEventListener('dispose', off);
    };
    thing.addEventListener('dispose', off);
  };
  const seen = (scene: Object3D): Mesh[] => {
    const meshes: Mesh[] = [];
    scene.traverseVisible((object) => { if (object instanceof Mesh) meshes.push(object); });
    return meshes;
  };
  const holdMaterials = (meshes: readonly Mesh[]): void => {
    for (const { material } of meshes) for (const one of [material].flat()) hold(one);
  };
  let target: WebGLRenderTarget | null = new WebGLRenderTarget(1, 1);
  const write = (kind: Work['kind'], meshes: Mesh[] = []): void => {
    done.push({ kind, into: target, meshes, autoClear: card.autoClear });
    onWork(done[done.length - 1], done.length);
  };
  const card = {
    autoClear: true,
    capabilities: { isWebGL2: true, reversedDepthBuffer: false },
    extensions: { has: () => true },
    shadowMap: { autoUpdate: true, needsUpdate: false },
    getRenderTarget: () => target,
    setRenderTarget(next: WebGLRenderTarget | null) {
      target = next;
      if (next && next !== screen) hold(next);
    },
    clearColour: new Color(0x123456),
    clearAlpha: 0.5,
    getClearColor: (into: Color) => into.copy(card.clearColour),
    getClearAlpha: () => card.clearAlpha,
    setClearColor(colour: Color | number, alpha: number) {
      card.clearColour.set(colour);
      card.clearAlpha = alpha;
    },
    clear: () => write('clear'),
    render(scene: Object3D, _camera: Camera) {
      const meshes = seen(scene);
      holdMaterials(meshes);
      for (const { geometry } of meshes) hold(geometry);
      write('draw', meshes);
    },
    properties: { get: () => ({}) },
    compile(scene: Object3D) {
      const meshes = seen(scene);
      holdMaterials(meshes);
      write('build', meshes);
      return new Set(meshes.flatMap(({ material }) => material));
    },
  };
  const screen = target;
  // Without the real one's constructor, which wants a canvas.
  const renderer: WebGLRenderer = Object.setPrototypeOf(card, WebGLRenderer.prototype);
  return {
    card,
    renderer,
    screen,
    done,
    /**
     * What is on the card now, by name: a failed comparison of the things themselves would print whole levels. The
     * painter of the height pictures is shared by all of them and stays on purpose.
     */
    held: () => [...held].map((thing) => ('name' in thing && thing.name) || ('type' in thing ? thing.type : 'target')).filter((name) => name !== 'heights'),
  };
}
