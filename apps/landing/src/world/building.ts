/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every shader that is built in the background is built here. One rule for all of them: nothing is freed while a build
 * of it is running. The browser itself still has a question open for each such program, and a program that is gone by
 * the time it asks is an error on the graphics card.
 */
import type { Camera, Material, Mesh, Object3D, WebGLRenderer, WebGLRenderTarget } from 'three';

export type Card = Pick<WebGLRenderer, 'compile' | 'getRenderTarget' | 'setRenderTarget' | 'properties'>;

/** Milliseconds a build is waited for. A shader that never says it is done must not keep a level from being shown. */
export const LONGEST = 60_000;

const running = new Map<object, Promise<unknown>>();

const isReady = (program: object): boolean => !('isReady' in program) || typeof program.isReady !== 'function' || program.isReady() !== false;

/**
 * Every shader of these materials, and no others: another level may be building too. three's own `compileAsync` waits
 * for one variant of each material only, but glass drawn from both sides has two, and it waits without a limit. The
 * limit here is real time, because a hidden tab runs its timers once a second.
 */
async function settled({ properties }: Card, materials: Iterable<Material>): Promise<void> {
  const programs = [...materials].flatMap((material) => {
    const { programs: made } = properties.get(material) as { programs?: Map<string, object> };
    return made ? [...made.values()] : [];
  });
  const end = performance.now() + LONGEST;
  while (!programs.every(isReady) && performance.now() < end) await new Promise((resolve) => { setTimeout(resolve, 10); });
}

/** For shaders that somebody else hands to three: `start` does so and tells the materials, `key` stands for them until they are done. */
export function buildBy(renderer: Card, key: object, target: WebGLRenderTarget, start: () => Iterable<Material>): Promise<void> {
  const build = async (): Promise<void> => {
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    let materials: Iterable<Material>;
    try {
      materials = start();
    } finally {
      renderer.setRenderTarget(before);
    }
    await settled(renderer, materials);
  };
  const built = build().finally(() => {
    if (running.get(key) === built) running.delete(key);
  });
  running.set(key, built);
  return built;
}

/** Builds the shaders `scene` needs to be drawn into a target like this one. */
export function build(renderer: Card, scene: Object3D, camera: Camera, target: WebGLRenderTarget): Promise<void> {
  return buildBy(renderer, scene, target, () => renderer.compile(scene, camera));
}

/** One thing as it will be drawn: what, in which material, seen by which camera, and into which target. */
export interface Step {
  object: Mesh;
  material: Material;
  /** Its lights and its fog belong to the shader. */
  scene: Object3D;
  camera: Camera;
  target: WebGLRenderTarget | null;
}

const isMesh = (object: Object3D): object is Mesh => 'isMesh' in object;

/**
 * What `draw` would draw, without drawing it. The passes build their shaders with this: a stand-in that differs from the
 * real thing in one attribute gets a shader of its own, and the real one is then built while the page waits.
 */
export function rehearse(renderer: WebGLRenderer, draw: (stand: WebGLRenderer) => void): Step[] {
  const steps: Step[] = [];
  const stand: WebGLRenderer = Object.create(renderer, {
    clear: { value: () => undefined },
    render: {
      value: (scene: Object3D, camera: Camera) => {
        const target = renderer.getRenderTarget();
        scene.traverseVisible((object) => {
          if (isMesh(object)) for (const material of [object.material].flat()) steps.push({ object, material, scene, camera, target });
        });
      },
    },
  });
  const before = renderer.getRenderTarget();
  try {
    draw(stand);
  } finally {
    renderer.setRenderTarget(before);
  }
  return steps;
}

export function isBuilding(scene: Object3D | undefined): boolean {
  return scene !== undefined && running.has(scene);
}

/** For the end of it all: resolves when no build is running any more, failed ones included. */
export async function allBuilt(): Promise<void> {
  while (running.size > 0) await Promise.allSettled(running.values());
}

/** Levels the visitor has left. They stay as they are until it is their turn to be freed, so one can be taken back. */
export class Leaving<T extends { index: number; abort: AbortController }> {
  private levels: T[] = [];

  /** `busy` tells that something of this level is still being built. */
  constructor(private readonly busy: (level: T) => boolean) {}

  get size(): number {
    return this.levels.length;
  }

  add(level: T): void {
    this.levels.push(level);
  }

  /** The visitor is back before the level was freed: it is the same one, not a second load. One that was given up is not. */
  back(index: number): T | undefined {
    return this.take(this.levels.findIndex((level) => level.index === index && !level.abort.signal.aborted));
  }

  /** The next one that may be freed now. */
  next(): T | undefined {
    return this.take(this.levels.findIndex((level) => !this.busy(level)));
  }

  /** Hands over all of them, whatever they are doing. */
  clear(): T[] {
    return this.levels.splice(0);
  }

  private take(at: number): T | undefined {
    return at < 0 ? undefined : this.levels.splice(at, 1)[0];
  }
}
