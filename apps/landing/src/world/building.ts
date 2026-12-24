/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every shader that is built in the background is built here. One rule for all of them: nothing is freed while a build
 * of it is running. The browser itself still has a question open for each such program, and a program that is gone by
 * the time it asks is an error on the graphics card.
 */
import type { Camera, Object3D, WebGLRenderer, WebGLRenderTarget } from 'three';

type Card = Pick<WebGLRenderer, 'compileAsync' | 'getRenderTarget' | 'setRenderTarget'> & { info?: { programs: readonly object[] | null } };

const running = new Map<object, Promise<unknown>>();

const isReady = (program: object): boolean => !('isReady' in program) || typeof program.isReady !== 'function' || program.isReady() !== false;

/**
 * three waits for one variant of each material, but glass drawn from both sides has two, and one that is not done would
 * hold the page up when it is first used. So once three has finished, every shader on the card has to be done, and this
 * waits three seconds for that at most. three's own wait before it has no limit.
 */
async function settled({ info }: Card): Promise<void> {
  for (let i = 0; i < 300 && !(info?.programs ?? []).every(isReady); i += 1) await new Promise((resolve) => { setTimeout(resolve, 10); });
}

/** For shaders that somebody else hands to three: `start` does so, `key` stands for them until they are done. */
export function buildBy(renderer: Card, key: object, target: WebGLRenderTarget, start: () => unknown): Promise<unknown> {
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  const started = start();
  renderer.setRenderTarget(before);
  const built = Promise.resolve(started).then(() => settled(renderer)).finally(() => {
    if (running.get(key) === built) running.delete(key);
  });
  running.set(key, built);
  return built;
}

/** Builds the shaders `scene` needs to be drawn into a target like this one. */
export function build(renderer: Card, scene: Object3D, camera: Camera, target: WebGLRenderTarget): Promise<unknown> {
  return buildBy(renderer, scene, target, () => renderer.compileAsync(scene, camera));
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
