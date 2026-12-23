/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every shader that is built in the background is built here. One rule for all of them: nothing is freed while a build
 * of it is running. The browser itself still has a question open for each such program, and a program that is gone by
 * the time it asks is an error on the graphics card.
 */
import type { Camera, Object3D, WebGLRenderer, WebGLRenderTarget } from 'three';

const running = new Map<Object3D, Promise<unknown>>();

/** Builds the shaders `scene` needs to be drawn into a target like this one. */
export function build(renderer: Pick<WebGLRenderer, 'compileAsync' | 'getRenderTarget' | 'setRenderTarget'>, scene: Object3D, camera: Camera, target: WebGLRenderTarget): Promise<unknown> {
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  const built = renderer.compileAsync(scene, camera).finally(() => {
    if (running.get(scene) === built) running.delete(scene);
  });
  running.set(scene, built);
  renderer.setRenderTarget(before);
  return built;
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
