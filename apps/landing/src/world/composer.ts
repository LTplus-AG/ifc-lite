/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Decides what one frame shows: which levels, how far each has faded, whose look counts, which stills help out. */
import { Color, Group } from 'three';
import { afloat } from './afloat.js';
import type { Level, LevelLook, Mode } from './contract.js';
import { STOPS } from './journey.js';
import { nearAt } from './near.js';
import type { PlateView, Shot } from './pipeline.js';
import type { Plates } from './plates.js';
import { across, poseIn, type Pose, restAt, wrap } from './route.js';
import { aim, LevelScene } from './scene.js';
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

/** Something to draw when no level is ready: plain ground in the last level's colour. */
const emptyLook: LevelLook = { exposure: 1, background: new Color(0x0e0e0c), ink: 'light' };
const empty: Level = { root: new Group(), look: emptyLook, update() {}, dispose() {} };

export class Composer {
  private readonly blank = new LevelScene(empty);
  /** The levels in the last frame, front one first, for picking. */
  readonly shown: LevelScene[] = [];

  constructor(private readonly streamer: Pick<Streamer, 'layer'>, private readonly plates: Pick<Plates, 'get' | 'view'>) {}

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
  hasPicture(p: number): boolean {
    const base = Math.floor(p);
    const { streamer, plates } = this;
    if (streamer.layer(base) || streamer.layer(base + 1) || plates.get(wrap(base))) return true;
    return p - base >= 1 + STILL_IN[1] && plates.get(wrap(base + 1)) !== null;
  }

  compose(asked: View): Shot {
    const view = { ...asked, ...afloat(asked) };
    const base = Math.floor(view.p);
    const f = view.p - base;
    const [outer, inner] = [this.streamer.layer(base), this.streamer.layer(base + 1)];
    const loop = wrap(base + 1) === 0;
    const appear = outer?.level.portal?.appear ?? PORTAL.appear;
    const flood = outer?.level.portal?.flood ?? PORTAL.flood;
    let childWeight = inner ? within(loop ? appear : inner.level.fade?.in ?? FADE_IN, loop ? f : f - 1) : 0;
    let parentWeight = outer ? 1 - within(loop ? flood : outer.level.fade?.out ?? FADE_OUT, f) : 0;
    if (!inner) parentWeight = 1;
    if (!outer) childWeight = 1;
    const both = Boolean(outer && inner) && childWeight > 0 && parentWeight > 0;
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
      portal: loop && both ? { window: PORTAL.window, flood: within(flood, f) } : null,
      ...this.look(base, f, outer, inner),
      modeFrom: view.modeFrom,
      modeTo: view.modeTo,
      wipe: view.wipe,
      plates: this.stills(view, base, f),
    };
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
  private stills(view: View, base: number, f: number): PlateView[] {
    const near = Math.round(view.p);
    const views: PlateView[] = [];
    for (const k of [base, base + 1]) {
      const t = k === base ? f : f - 1;
      let alpha = k === near ? view.refine : 0;
      if (!this.streamer.layer(k)) {
        // Enlarged it soon turns to blur, so it leaves as early as the next level can fill the picture. The next still
        // cannot: it has soft edges until it arrives, and with nothing under them the picture would go black.
        const next = k === base ? this.streamer.layer(base + 1) : null;
        const over = t < 0 ? within(STILL_IN, t) : next ? 1 - within(next.level.fade?.veil ? STILL_OUT_LATE : STILL_OUT, t) : 1;
        alpha = Math.max(alpha, over);
      }
      const still = alpha > 0 ? this.plates.view(wrap(k), this.pose(k, view), view.aspect, alpha, aim) : null;
      // The lowest one has to fill the screen where neither level is there: see `alone` in shaders/finish.ts.
      const alone = views.length === 0 && !this.streamer.layer(base) && !this.streamer.layer(base + 1);
      if (still) views.push(alone ? { ...still, feather: -1 } : still);
    }
    return views;
  }
}
