/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Decides what one frame shows: which levels, how far each has faded, whose look counts, which stills help out. */
import { Color, Group } from 'three';
import { afloat } from './afloat.js';
import type { Level, LevelLook, Mode } from './contract.js';
import { STOPS } from './journey.js';
import { nearAt } from './near.js';
import type { Pipeline } from './pipeline.js';
import type { Plates } from './plates.js';
import { across, poseIn, type Pose, restAt, wrap } from './route.js';
import { aim, LevelScene } from './scene.js';
import type { PlateView, Shot } from './shot.js';
import type { Picture } from './state.js';
import type { Streamer } from './streamer.js';

const FADE_IN: [number, number] = [-0.7, -0.35];
const FADE_OUT: [number, number] = [0.6, 0.9];
/** When the still of a level that is not there comes in, counted from its stop. */
const STILL_IN = [-0.62, -0.25] as const;
/** When the still of a level that is not there gives way to the next level; later where that one spreads out by itself. */
const STILL_OUT = [0.35, 0.62] as const;
const STILL_OUT_LATE = [0.74, 0.88] as const;
/**
 * The first level seen inside the last. The last one paints a small picture of it until the window is large enough
 * for the real scene to be more than noise; that fills the frame just before its own rest pose.
 */
const PORTAL = { window: 0.5, appear: [0.44, 0.6], flood: [0.78, 0.93] } as const;

export const ramp = (from: number, to: number, x: number): number => {
  const k = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return k * k * (3 - 2 * k);
};
const within = ([from, to]: readonly [number, number], x: number): number => ramp(from, to, x);
const mix = (a: number, b: number, k: number): number => a + (b - a) * k;

export interface View {
  p: number;
  aspect: number;
  /** Degrees added by the hand. */
  orbit: { azimuth: number; elevation: number };
  /** Sideways shift of the focus as a share of the camera distance, right and up. */
  nudge: { x: number; y: number };
  pointer: { x: number; y: number };
  time: number;
  dt: number;
  lap: number;
  /** 0..1, how far the still of the nearest stop has replaced the live picture. */
  refine: number;
  modeFrom: Mode;
  modeTo: Mode;
  wipe: number;
}

/** How it is drawn, maybe in the middle of a wipe. */
type Way = Pick<View, 'modeFrom' | 'modeTo' | 'wipe'>;
const only = (mode: Mode): Way => ({ modeFrom: mode, modeTo: mode, wipe: 1 });

/** Something to draw when no level is ready: plain ground in the last level's colour. */
const emptyLook: LevelLook = { exposure: 1, background: new Color(0x0e0e0c), ink: 'light' };
const empty: Level = { root: new Group(), look: emptyLook, update() {}, dispose() {} };

export class Composer {
  private readonly blank = new LevelScene(empty);
  /** The levels in the last frame, front one first, for picking. */
  readonly shown: LevelScene[] = [];

  /** `can` tells what has its shaders: a level in some mode, and the pass that shows two levels in one picture. */
  constructor(
    private readonly streamer: Pick<Streamer, 'layer'>,
    private readonly plates: Pick<Plates, 'get' | 'view'>,
    private readonly can: Pick<Pipeline, 'shows' | 'fails' | 'canJoin' | 'neverJoins'> = { shows: () => true, fails: () => false, canJoin: true, neverJoins: false },
  ) {}

  /** The level of a stop, if it can be drawn. */
  private layer(k: number, { modeFrom, modeTo, wipe }: Way): LevelScene | null {
    const layer = this.streamer.layer(k);
    return layer && this.can.shows(layer, modeTo) && (wipe >= 1 || this.can.shows(layer, modeFrom)) ? layer : null;
  }

  /** Whether what is on screen can be drawn in this mode now, if there is anything yet. Null: it never can. */
  draws(mode: Mode): boolean | null {
    if (this.shown.length === 0) return false;
    if (this.shown.some((layer) => this.can.fails(layer, mode))) return null;
    return this.shown.every((layer) => this.can.shows(layer, mode));
  }

  /**
   * Whether a level that has its place in the picture at p is left out of it, because it can never be drawn in this
   * mode. The nearest one counts also where it would only just fade in: its still lies there instead, and would stay
   * for as long as the visitor does. Only looks: nothing is put in the line for it.
   */
  lacks(p: number, mode: Mode): boolean {
    return [...this.placed(p), this.streamer.layer(Math.round(p))].some((layer) => layer && this.can.fails(layer, mode));
  }

  /** Whether every level that has its place in the picture at p can be drawn in this mode now. */
  has(p: number, mode: Mode): boolean {
    return this.placed(p).every((layer) => this.can.shows(layer, mode));
  }

  /** The levels that are loaded and have their place in the picture at p. */
  private placed(p: number): LevelScene[] {
    const base = Math.floor(p);
    const { outer, inner, parentWeight, childWeight } = this.pair(this.streamer.layer(base), this.streamer.layer(base + 1), wrap(base + 1) === 0, p - base);
    return [parentWeight > 0 ? outer : null, childWeight > 0 ? inner : null].filter((layer) => layer !== null);
  }

  pose(k: number, view: View): Pose {
    const pose = poseIn(k, view.p, view.aspect);
    pose.azimuth += view.orbit.azimuth;
    pose.elevation = Math.min(88, pose.elevation + view.orbit.elevation);
    if (view.nudge.x || view.nudge.y) {
      const [x, y, z] = across(pose.azimuth, pose.elevation, view.nudge.x * pose.distance, view.nudge.y * pose.distance);
      pose.focus = [pose.focus[0] + x, pose.focus[1] + y, pose.focus[2] + z];
    }
    return pose;
  }

  /** Where the section plane stands on the way to a stop behind walls, as a share of the camera distance. */
  private clearance(stretch: readonly [number, number], k: number, view: View): number {
    const spare = 1 - restAt(k, view.aspect).distance / this.pose(k, view).distance;
    return spare * within(stretch, view.p - k);
  }

  /** Whether this place can be shown: by a level, or by a still that covers the screen on its own. */
  hasPicture(p: number, way = only('render')): boolean {
    const base = Math.floor(p);
    const { plates } = this;
    if (this.layer(base, way) || this.layer(base + 1, way) || plates.get(wrap(base))) return true;
    return p - base >= 1 + STILL_IN[1] && plates.get(wrap(base + 1)) !== null;
  }

  /**
   * How a picture at p looks when it is drawn in this way: a photograph where a still that stands in covers more of it
   * than what is drawn below. Only for a place that has a picture.
   */
  shownAs(p: number, way: Way): Mode {
    const base = Math.floor(p);
    const levels = this.levels(base, p - base, way);
    return [0, 1].some((at) => this.instead(at, p - base, levels) >= 0.5 && this.plates.get(wrap(base + at))) ? 'render' : way.modeTo;
  }

  /** The two levels a picture between their stops is made of, each only if it can be drawn. */
  private levels(base: number, f: number, way: Way): readonly [LevelScene | null, LevelScene | null] {
    const [outer, inner] = [this.layer(base, way), this.layer(base + 1, way)];
    // Until the pass that joins two levels is ready, the nearer one is there alone, and the other one's still if need be.
    if (!this.pair(outer, inner, wrap(base + 1) === 0, f).both || this.can.canJoin) return [outer, inner];
    return f < 0.5 ? [outer, null] : [null, inner];
  }

  /** How far the still of the first or the second of these stops covers for its level, which is not here yet. */
  private instead(at: number, f: number, levels: readonly [LevelScene | null, LevelScene | null]): number {
    if (levels[at]) return 0;
    if (at === 1) return within(STILL_IN, f - 1);
    // Enlarged it soon turns to blur, so it leaves as early as the next level can fill the picture. The next still
    // cannot: it has soft edges until it arrives, and with nothing under them the picture would go black.
    const next = levels[1];
    return next ? 1 - within(next.level.fade?.veil ? STILL_OUT_LATE : STILL_OUT, f) : 1;
  }

  /** What a picture at p shows when it is drawn in this way, or null where there is nothing to show. */
  picture(p: number, way: Way): Picture | null {
    if (!this.hasPicture(p, way)) return null;
    const [near, base, mode] = [Math.round(p), Math.floor(p), way.modeTo];
    const levels = this.levels(base, p - base, way);
    const shown = this.shownAs(p, way);
    // Where the nearest level is there and the picture is a photograph all the same, that is the one of its neighbour.
    const other = near + (near > p ? -1 : 1);
    // One that could be drawn is only left out until two can be joined, or for good if they never can.
    const waits = (): boolean => shown !== mode && !levels[other - base] && !(this.can.neverJoins && this.layer(other, way));
    const lacks = !levels[near - base] ? wrap(near) : waits() ? wrap(other) : null;
    return { shown, last: { stop: wrap(near), mode, lacks }, ink: this.streamer.layer(near)?.level.look.ink };
  }

  compose(asked: View): Shot {
    const view = { ...asked, ...afloat(asked) };
    const base = Math.floor(view.p);
    const f = view.p - base;
    const loop = wrap(base + 1) === 0;
    const levels = this.levels(base, f, view);
    const { outer, inner, both, parentWeight, childWeight, flood } = this.pair(...levels, loop, f);
    const single = childWeight > 0 && inner && (!outer || parentWeight <= 0) ? inner : outer ?? this.blank;
    const parent = both && outer ? outer : single;
    const child = both ? inner : null;

    const cut = inner?.level.clears && !loop ? this.clearance(inner.level.clears, base + 1, view) : 0;
    const near = Math.max(nearAt(view.p, view.orbit, view.nudge), cut);
    for (const layer of new Set([parent, child])) {
      if (!layer) continue;
      const k = layer === inner ? base + 1 : base;
      layer.aim(this.pose(k, view), view.aspect, near);
      layer.update({ t: view.p - k, time: view.time, dt: view.dt, pointer: view.pointer, mode: view.modeTo, lap: view.lap });
    }
    this.shown.length = 0;
    if (child && childWeight > 0.5) this.shown.push(child, parent);
    else this.shown.push(parent, ...(child ? [child] : []));

    return {
      parent,
      child,
      parentWeight,
      childWeight,
      portal: loop && both ? { window: PORTAL.window, flood } : null,
      ...this.look(base, f, outer, inner),
      modeFrom: view.modeFrom,
      modeTo: view.modeTo,
      wipe: view.wipe,
      plates: this.stills(view, base, f, levels),
    };
  }

  /** How much there is to see of two levels between their stops. */
  private pair(outer: LevelScene | null, inner: LevelScene | null, loop: boolean, f: number) {
    const appear = outer?.level.portal?.appear ?? PORTAL.appear;
    const flood = within(outer?.level.portal?.flood ?? PORTAL.flood, f);
    const childWeight = !outer ? 1 : inner ? within(loop ? appear : inner.level.fade?.in ?? FADE_IN, loop ? f : f - 1) : 0;
    const parentWeight = !inner ? 1 : outer ? 1 - (loop ? flood : within(outer.level.fade?.out ?? FADE_OUT, f)) : 0;
    return { outer, inner, flood, parentWeight, childWeight, both: Boolean(outer && inner) && childWeight > 0 && parentWeight > 0 };
  }

  private look(base: number, f: number, outer: LevelScene | null, inner: LevelScene | null): Pick<Shot, 'bloom' | 'occlusion' | 'focus'> {
    const read = (layer: LevelScene | null, k: number): { bloom: number; occlusion: number; at: number; strength: number } => {
      const look = layer?.level.look ?? emptyLook;
      const rest = STOPS[wrap(k)].distance;
      return {
        bloom: look.bloom ?? 0,
        occlusion: look.occlusion ?? 1,
        at: (look.focus?.distance ?? rest) / rest,
        strength: look.focus?.strength ?? 0,
      };
    };
    const a = read(outer ?? inner, outer ? base : base + 1);
    const b = read(inner ?? outer, inner ? base + 1 : base);
    const k = ramp(0.15, 0.85, f);
    return {
      bloom: mix(a.bloom, b.bloom, k),
      occlusion: mix(a.occlusion, b.occlusion, k),
      focus: { at: mix(a.at, b.at, k), strength: mix(a.strength, b.strength, k) },
    };
  }

  /** Stills cover for levels that are not here yet, and take over from the live picture at rest. */
  private stills(view: View, base: number, f: number, levels: readonly [LevelScene | null, LevelScene | null]): PlateView[] {
    const near = Math.round(view.p);
    const views: PlateView[] = [];
    for (const k of [base, base + 1]) {
      const instead = this.instead(k - base, f, levels);
      const alpha = Math.max(instead, k === near ? view.refine : 0);
      const still = alpha > 0 ? this.plates.view(wrap(k), this.pose(k, view), view.aspect, alpha, aim) : null;
      // The lowest one has to fill the screen where neither level is there: see `alone` in shaders/finish.ts.
      const alone = views.length === 0 && !levels[0] && !levels[1];
      if (still) views.push({ ...still, instead, feather: alone ? -1 : still.feather });
    }
    return views;
  }
}
