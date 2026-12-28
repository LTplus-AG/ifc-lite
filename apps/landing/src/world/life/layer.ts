/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** Draws a level's life into a layer over its picture, and says when the next picture is due. */
import { HalfFloatType, LinearFilter, Color, NoColorSpace, type Texture, type Vector2, type WebGLRenderer, WebGLRenderTarget } from 'three';
import { isLeft } from '../again.js';
import { build } from '../building.js';
import { drawFirst } from '../first-draw.js';
import type { LevelScene } from '../scene.js';
import { LifeClock, presence } from './clock.js';
import { PICTURE } from './overlay.js';
import type { Life, Moment } from './types.js';

const BLACK = new Color(0);
/** Seconds a scene takes to appear once its shaders are ready. */
const BIRTH = 1.5;

export class LifeLayer {
  private readonly target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, colorSpace: NoColorSpace, generateMipmaps: false, depthBuffer: true,
  });
  private readonly clock: LifeClock;
  private readonly ages = new WeakMap<Life, number>();
  private readonly pointer = { x: 0, y: 0, near: 0 };
  private place: Moment['place'] = null;
  private seen = Number.NaN;
  private current: Life | null = null;

  /** Shows this second of life and holds it, pointer included. For screenshots and tests. */
  frozen: number | null = null;

  /** `rate` is the most pictures per second. `ready` is called when a scene can be shown for the first time. */
  constructor(rate: number, still: boolean, private readonly ready: () => void) {
    this.target.texture.name = 'life';
    this.clock = new LifeClock(rate, still);
  }

  /** Milliseconds until the picture should be refreshed, or null when nothing here moves. */
  due(now: number): number | null {
    return this.current && this.frozen === null ? this.clock.due(now) : null;
  }

  /** A drawing or a merged picture has no overlay to refresh. Keep its clock for the return. */
  hide(): void {
    this.current = null;
  }

  /** `size` is that of the picture, `depth` its depth. Null when there is nothing to lay over it. */
  draw(renderer: WebGLRenderer, layer: LevelScene, depth: Texture, size: Vector2, moment: Moment): Texture | null {
    const life = layer.level.life ?? null;
    this.notice(moment);
    this.clock.step(moment.now);
    const strength = presence(moment.t);
    this.current = strength > 0 ? life : null;
    if (!life || strength === 0) return null;
    const { camera } = layer;
    const share = life.share ?? 1;
    const [width, height] = [Math.max(1, Math.round(size.x * share)), Math.max(1, Math.round(size.y * share))];
    if (this.target.width !== width || this.target.height !== height) this.target.setSize(width, height);
    const age = this.ages.get(life);
    if (age === undefined) {
      this.prepare(renderer, life, layer);
      return null;
    }
    if (age < 0) return null;
    // Under reduced motion time stands still, and the scene is simply there.
    const grown = moment.still || this.frozen !== null ? BIRTH : age + this.clock.dt;
    this.ages.set(life, grown);
    PICTURE.pictureDepth.value = depth;
    PICTURE.pictureTexel.value.set(1 / width, 1 / height);
    PICTURE.pictureInverse.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    PICTURE.pictureReversed.value = camera.reversedDepth;
    const born = Math.min(1, grown / BIRTH);
    life.update({ time: this.frozen ?? this.clock.time, dt: this.clock.dt, strength: strength * born * born * (3 - 2 * born), pointer: this.pointer, camera });
    renderer.setRenderTarget(this.target);
    // Alpha is the share of the picture that stays.
    renderer.setClearColor(BLACK, 1);
    renderer.clear();
    renderer.render(life.scene, camera);
    return this.target.texture;
  }

  /** Input is a pointer that moved or a camera that did. */
  private notice({ now, t, place, still }: Moment): void {
    const { pointer } = this;
    const moved = place?.x !== this.place?.x || place?.y !== this.place?.y;
    if (moved || Math.abs(t - this.seen) > 1e-6 || Number.isNaN(this.seen)) this.clock.poke(now);
    this.place = place && { ...place };
    this.seen = t;
    if (still) return;
    if (this.frozen !== null) {
      Object.assign(pointer, place ? { x: place.x * 2 - 1, y: 1 - place.y * 2, near: 1 } : { x: 0, y: 0, near: 0 });
      return;
    }
    const { dt } = this.clock;
    if (place) {
      // A pointer that comes in from outside brings its light with it instead of dragging it across.
      const ease = pointer.near < 0.02 ? 1 : 1 - Math.exp(-dt * 4);
      pointer.x += (place.x * 2 - 1 - pointer.x) * ease;
      pointer.y += (1 - place.y * 2 - pointer.y) * ease;
    }
    pointer.near += ((place ? 1 : 0) - pointer.near) * (1 - Math.exp(-dt * 2));
  }

  /** Has the shaders built in the background; until then the picture stands as it is. */
  private prepare(renderer: WebGLRenderer, life: Life, { camera, turn }: LevelScene): void {
    this.ages.set(life, -1);
    // After the level itself, and before the next one.
    build(renderer, life.scene, camera, this.target, { rank: () => (turn?.rank() ?? 0) + 0.5, signal: turn?.signal, onBuilt: (step) => drawFirst(renderer, step) }).then(
      () => {
        this.ages.set(life, 0);
        this.ready();
      },
      (error: unknown) => { if (!turn?.signal?.aborted && !isLeft(error)) console.warn('[life] shaders failed, the picture stays still', error); },
    );
  }

  dispose(): void {
    this.target.dispose();
  }
}
