/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Calms railings, curtain folds and leaf edges while the camera moves, by mixing each picture with the one before. */
import { Matrix4, type Texture, Vector2, Vector3, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import type { Shot } from './pipeline.js';
import { makeTarget, Quad } from './quad.js';
import type { LevelScene } from './scene.js';
import { STEADY } from './shaders/steady.js';

/** The most of a picture that comes from the ones before. */
const HELD = 0.8;
/** Frames in which the last of it goes once the camera stands still. */
const FRAMES = 10;

type Handover = Pick<Shot, 'parentWeight' | 'childWeight' | 'portal' | 'modeFrom' | 'modeTo' | 'wipe'> & { child: Pick<LevelScene, 'level'> | null };
const partly = (weight: number): boolean => weight > 0 && weight < 1;

/**
 * Whether two frames show the same things. Not while one level gives way to another, and never in a drawing. A child that
 * came in as a whole stands complete behind its parent, so that one may still be leaving.
 */
export function lasting({ child, parentWeight, childWeight, portal, modeFrom, modeTo, wipe }: Handover): boolean {
  if (modeTo !== 'render' || (modeFrom !== 'render' && wipe < 1)) return false;
  if (!child) return true;
  const complete = childWeight >= 1 && child.level.fade?.whole;
  return !portal && !partly(childWeight) && (!partly(parentWeight) || Boolean(complete));
}

/** How much to keep of the frames before: quickly more while moving, evenly less at rest. `frames` have been seen so far. */
export const holdAfter = (hold: number, moving: boolean, frames: number): number =>
  moving ? Math.min(HELD, frames / (frames + 1)) : Math.max(0, Math.min(hold, HELD) - HELD / FRAMES);

const tex = (): { value: Texture | null } => ({ value: null });

export class Steady {
  private hold = 0;
  /** Pictures in a row that belong together. */
  private frames = 0;
  private exposure = 1;
  /** Level units to clip space, for each level in the frame before. */
  private before = new Map<LevelScene, Matrix4>();
  private readonly lakes = new WeakMap<LevelScene, number | null>();
  private targets: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  /** The two extra buffers could not be made, so this stays out of the way. */
  private broken = false;
  /** The shader is built in the background. Until then the picture stays as it is, instead of standing still for it. */
  private shader: 'none' | 'building' | 'built' = 'none';
  private readonly quad: Quad<ReturnType<typeof uniforms>>;

  /** `again` asks for one more frame while the last of the older pictures goes. */
  constructor(space: { unprojection: { value: Matrix4 }; reversed: { value: boolean } }, private readonly again: () => void) {
    this.quad = new Quad(STEADY, uniforms(space));
  }

  /** Has the buffers and the shader made while nothing moves, so the first movement does not wait for them. */
  prepare(renderer: WebGLRenderer, size: Vector2): void {
    const targets = this.fit(renderer, size);
    if (!targets || this.shader !== 'none') return;
    this.shader = 'building';
    void this.quad.prepare(renderer, targets[0]).finally(() => { this.shader = 'built'; });
  }

  /** Returns `source` itself, or a calmer copy of it. */
  draw(renderer: WebGLRenderer, shot: Shot, source: WebGLRenderTarget, depth: Texture, exposure: number, size: Vector2): WebGLRenderTarget {
    const targets = lasting(shot) ? this.fit(renderer, size) : null;
    if (targets) this.prepare(renderer, size);
    if (!targets || this.shader !== 'built') {
      this.forget();
      return source;
    }
    const layers = shot.child ? [shot.parent, shot.child] : [shot.parent];
    // Both levels are seen by the same camera, so any one that was there before tells how it moved.
    const known = layers.find((layer) => this.before.has(layer));
    const last = known && this.before.get(known);
    const u = this.quad.uniforms;
    let moving = false;
    if (!known || !last) {
      this.frames = 0;
    } else {
      moving = !clipOf(known).elements.every((v, i) => Math.abs(v - last.elements[i]) <= 1e-7 * Math.max(1, Math.abs(v)));
      u.toBefore.value.copy(last).multiply(known.fromView(new Matrix4()));
    }
    this.hold = this.frames === 0 ? 0 : holdAfter(this.hold, moving, this.frames);
    this.frames = this.hold > 0 || moving ? this.frames + 1 : 1;
    const wet = layers.find((layer) => this.lakeOf(layer) !== null);
    u.lakeOn.value = Boolean(wet);
    if (wet) {
      u.lake.value = this.lakeOf(wet) ?? 0;
      wet.fromView(u.toLevel.value);
    }
    u.source.value = source.texture;
    u.before.value = targets[1].texture;
    u.depth.value = depth;
    u.held.value = this.hold;
    u.exposure.value = exposure;
    u.exposureBefore.value = this.exposure;
    u.texel.value.set(1 / size.x, 1 / size.y);
    this.quad.draw(renderer, targets[0]);
    targets.reverse();
    this.exposure = exposure;
    this.before = new Map(layers.map((layer) => [layer, clipOf(layer)]));
    if (this.hold > 0) this.again();
    return targets[1];
  }

  /** The two buffers at this size, or null where the memory for them is not there. */
  private fit(renderer: WebGLRenderer, { x, y }: Vector2): [WebGLRenderTarget, WebGLRenderTarget] | null {
    if (this.broken) return null;
    if (this.targets && this.targets[0].width === x && this.targets[0].height === y) return this.targets;
    this.targets ??= [makeTarget('steady'), makeTarget('steady before')];
    this.frames = 0;
    const gl = renderer.getContext();
    // What went wrong before this is not about these buffers. A lost context would report for ever.
    for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i += 1);
    for (const target of this.targets) {
      target.setSize(x, y);
      renderer.setRenderTarget(target);
      this.broken ||= gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE;
    }
    this.broken ||= gl.getError() !== gl.NO_ERROR;
    if (!this.broken) return this.targets;
    this.targets.forEach((target) => target.dispose());
    this.targets = null;
    return null;
  }

  /** The next picture has nothing to do with the last one. */
  forget(): void {
    this.hold = this.frames = 0;
    this.before.clear();
  }

  /** Height of the lake in a level's own units, if it has one. */
  private lakeOf(layer: LevelScene): number | null {
    const found = this.lakes.get(layer);
    if (found !== undefined) return found;
    const lake = layer.scene.getObjectByName('lake');
    const height = lake ? lake.getWorldPosition(new Vector3()).y : null;
    this.lakes.set(layer, height);
    return height;
  }

  dispose(): void {
    this.targets?.forEach((target) => target.dispose());
    this.quad.dispose();
  }
}

const clipOf = ({ camera }: LevelScene): Matrix4 => new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

const uniforms = (space: { unprojection: { value: Matrix4 }; reversed: { value: boolean } }) => ({
  ...space,
  source: tex(), before: tex(), depth: tex(),
  toBefore: { value: new Matrix4() }, toLevel: { value: new Matrix4() },
  lake: { value: 0 }, lakeOn: { value: false }, held: { value: 0 },
  exposure: { value: 1 }, exposureBefore: { value: 1 }, texel: { value: new Vector2() },
});
