/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Keeps the levels around the visitor loaded: nearest first, then ahead. Everything else is let go. */
import type { WebGLRenderer, WebGLRenderTarget } from 'three';
import { isLeft } from './again.js';
import { build, builtShare, carryOn, isBuilding, Leaving, type Step, type Turn } from './building.js';
import { createContext } from './context.js';
import type { Quality } from './contract.js';
import { Lost, wantedAt } from './nearby.js';
import { RANK } from './ready.js';
import { loadLevel } from './registry.js';
import { poseIn, wrap } from './route.js';
import { LevelScene } from './scene.js';
import { materialsOf, type News, warm } from './warm.js';

interface Slot {
  index: number;
  abort: AbortController;
  release(): void;
  layer: LevelScene | null;
  steps: ReturnType<typeof warm> | null;
  news: News;
  ready: boolean;
  standIn: boolean;
  done: number;
  asked: number;
}

/** Loads running side by side. More would only slow the one the visitor is waiting for. */
const PARALLEL = 2;
/** When the shaders of the nearest level get their turn, and those of the next ones. */
const TURNS = [RANK.here, RANK.near, RANK.ahead] as const;

export class Streamer {
  private readonly slots = new Map<number, Slot>();
  /** The level itself, what moves on it, and its lines: all of them may be built with its materials. */
  private readonly leaving = new Leaving<Slot>(({ layer }) => layer !== null && isBuilding(this.renderer, layer.scene, layer.level.life?.scene, layer));
  /** Levels the visitor needs now, the nearest first. */
  private wanted: readonly number[] = [];
  private readonly lost = new Lost();
  quality: Quality;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly target: WebGLRenderTarget,
    quality: Quality,
    private readonly invalidate: () => void,
    private readonly onLost: (stop: number) => void,
  ) {
    this.quality = quality;
  }

  layer(k: number): LevelScene | null {
    const slot = this.slots.get(wrap(k));
    return slot?.ready ? slot.layer : null;
  }

  /** True once the real level, not a greybox, can be drawn. */
  isReal(k: number): boolean {
    const slot = this.slots.get(wrap(k));
    return Boolean(slot?.ready && !slot.standIn);
  }

  /** True once a level has all the files its picture is made of. What it waits for after that is the graphics card. */
  hasFiles(k: number): boolean {
    return Boolean(this.slots.get(wrap(k))?.layer);
  }

  /** True when the level could not be loaded. It is tried again when the visitor comes by the next time. */
  isLost(k: number): boolean {
    return this.lost.has(wrap(k));
  }

  /** Levels that could not be loaded are tried again, also where the visitor is now. */
  forgive(): void {
    this.lost.clear();
  }

  progress(k: number): number {
    const slot = this.slots.get(wrap(k));
    if (!slot) return 0;
    if (slot.ready) return 1;
    return (slot.asked ? (0.9 * slot.done) / slot.asked : 0) + 0.1 * builtShare(this.renderer);
  }

  /** `goal` is where a flight ends; what lies in between is only loaded if there is time. */
  update(p: number, heading: number, goal: number | null): void {
    const wanted = this.lost.among(wantedAt(p, heading, goal));
    if (wanted.join() !== this.wanted.join()) {
      this.wanted = wanted;
      carryOn(this.renderer);
    }
    for (const [index, slot] of this.slots) {
      const spare = !slot.ready || this.slots.size > 3;
      if (!wanted.includes(index) && spare) this.drop(slot);
    }
    let running = [...this.slots.values()].filter((slot) => !slot.ready).length;
    for (const index of wanted) {
      if (running >= PARALLEL) break;
      if (this.slots.has(index)) continue;
      this.start(index);
      running += 1;
    }
  }

  /** Uploads and frees for up to `budget` milliseconds. Returns whether there is more to do. */
  work(budget: number): boolean {
    const until = performance.now() + budget;
    let more = false;
    for (const slot of this.slots.values()) {
      if (!slot.steps || slot.ready) continue;
      let waits = false;
      while (!waits && performance.now() < until) {
        const { done, value } = slot.steps.next();
        if (value === 'next picture') return true;
        waits = value === 'news';
        if (!done) continue;
        slot.ready = true;
        slot.steps = null;
        this.invalidate();
        break;
      }
      more ||= !slot.ready && !waits;
    }
    if (!more && performance.now() < until) {
      const slot = this.leaving.next();
      if (slot) this.free(slot);
    }
    return more || this.leaving.size > 0;
  }

  private start(index: number): void {
    const back = this.leaving.back(index);
    if (back) {
      this.slots.set(index, back);
      return;
    }
    const abort = new AbortController();
    const onBuilt = (step: Step): void => {
      // A level also has shaders that paint something for it. Those are used at once.
      if (step.scene === slot.layer?.scene) slot.news.fresh.push(step);
      this.invalidate();
    };
    // Shaders of a level the visitor is not near any more are not begun.
    const turn: Turn = { rank: () => TURNS[this.wanted.indexOf(index)] ?? Infinity, signal: abort.signal, onBuilt };
    const context = createContext({
      renderer: this.renderer,
      quality: this.quality,
      signal: abort.signal,
      turn,
      invalidate: this.invalidate,
      onFile: (finished) => {
        if (finished) slot.done += 1;
        else slot.asked += 1;
        this.invalidate();
      },
    });
    const slot: Slot = { index, abort, release: context.release, layer: null, steps: null, news: { fresh: [], complete: false }, ready: false, standIn: false, done: 0, asked: 0 };
    this.slots.set(index, slot);
    loadLevel(index, context)
      .then(async ({ level, standIn }) => {
        slot.layer = new LevelScene(level, turn);
        slot.standIn = standIn !== undefined;
        if (abort.signal.aborted) {
          this.leaving.add(slot);
          return;
        }
        slot.layer.aim(poseIn(index, index), 16 / 9);
        // Its textures go to the card while the shaders are built.
        slot.steps = warm(this.renderer, slot.layer, this.target, slot.news);
        this.invalidate();
        await build(this.renderer, slot.layer.scene, slot.layer.camera, this.target, turn);
        slot.news.complete = true;
        this.invalidate();
      })
      .catch((error: unknown) => {
        // The visitor has left it meanwhile: it is freed with the others, and nobody misses it.
        if (slot.layer && this.slots.get(index) !== slot) {
          abort.abort();
          return;
        }
        if (this.slots.get(index) === slot) this.slots.delete(index);
        const left = abort.signal.aborted || isLeft(error);
        // Whatever this load has put on the graphics card already goes with it.
        this.free(slot);
        if (left) return;
        console.error('[world] a level could not be loaded, its still stays', error);
        this.lost.add(index);
        this.onLost(index);
        this.invalidate();
      });
  }

  private drop(slot: Slot): void {
    this.slots.delete(slot.index);
    // Without a layer yet, the load itself sees the abort and hands the slot over when it has settled.
    if (slot.layer) this.leaving.add(slot);
    else slot.abort.abort();
  }

  private free(slot: Slot): void {
    const { layer } = slot;
    slot.abort.abort();
    slot.ready = false;
    slot.steps = null;
    if (layer) {
      layer.level.dispose();
      // A net under each level's own dispose: whatever is still in its scene goes too.
      layer.scene.traverse((object) => {
        const { geometry } = object as { geometry?: { dispose(): void } };
        geometry?.dispose();
        for (const material of materialsOf(object)) material.dispose();
      });
      layer.scene.clear();
    }
    slot.release();
  }

  dispose(): void {
    for (const slot of this.slots.values()) this.drop(slot);
    for (const slot of this.leaving.clear()) this.free(slot);
  }
}
