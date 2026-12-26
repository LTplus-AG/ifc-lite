/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Runs the world: one loop that wakes when something moves and sleeps when nothing does. */
import type { WebGLRenderer } from 'three';
import type { HoverPoint, World, WorldOptions, WorldState } from './api.js';
import { allBuilt, isBusy, suit } from './building.js';
import { ramp, type View } from './composer.js';
import { watchContext } from './context-loss.js';
import type { IfcFact, Mode } from './contract.js';
import { Eyes } from './eyes.js';
import { Faults } from './faults.js';
import { cardOf, Governor, sizeUp } from './governor.js';
import { Hand } from './hand.js';
import { STOPS } from './journey.js';
import type { Moment } from './life/types.js';
import { Modes } from './modes.js';
import { Flight, Follow } from './motion.js';
import { Parts } from './parts.js';
import type { Plates } from './plates.js';
import { COUNT, wrap } from './route.js';
import { leanTo } from './scene.js';
import { ScrollDriver, wayTo } from './scroll.js';
import { opening, show, tell, whileOpen } from './state.js';

/** Milliseconds of loading work allowed inside one animation frame. */
const WORK = 3.5;
/** A picture this close to a stop may settle onto its exact rest pose. */
const SETTLE = 0.09;

export class Engine implements World {
  readonly state: WorldState;
  private parts: Parts;
  private readonly governor: Governor;
  private readonly hand: Hand;
  private readonly scroll: ScrollDriver | null;
  private readonly follow: Follow;
  private readonly still: boolean;
  private readonly watching = new AbortController();
  private readonly resize: ResizeObserver;
  private readonly eyes: Eyes;
  /** To be called with every picture: the canvas may have been empty before it. */
  private readonly pictured: () => void;
  private readonly faults = new Faults((reason) => { this.lost = true; this.options.onFail?.(reason); });
  private free: number;
  private laps = 0;
  private flight: Flight | null = null;
  private nudge = { x: 0, y: 0 };
  private settle = 0;
  private refine = 0;
  private readonly modes = new Modes();
  private queued = 0;
  private last = 0;
  private gap = 0;
  private time = 0;
  private wanted = true;
  private covered = false;
  private lost = false;
  private drawn = 0;
  private unread = false;
  private opened = false;
  private breath = 0;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly renderer: WebGLRenderer, private options: WorldOptions) {
    this.options = options = whileOpen(this.watching.signal, options);
    const start = options.start ?? 0;
    this.eyes = new Eyes(options.onHover);
    const gpu = cardOf(renderer.getContext());
    suit(renderer, gpu);
    const machine = sizeUp(gpu, matchMedia('(pointer: coarse)').matches, Math.min(screen.width, screen.height));
    if (options.quality) machine.quality = machine.files = options.quality;
    this.still = options.reducedMotion ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.governor = new Governor(machine, options.quality !== undefined);
    this.free = start;
    this.follow = new Follow(start, 13);
    this.state = opening(start, machine.quality);
    this.parts = this.build();
    const sections = Array.from(options.sections ?? []);
    this.scroll = options.track
      ? new ScrollDriver(options.track, sections, start, {
          onInput: () => { if (this.flight) { this.endFlight(false); this.say(); } }, // Maybe no picture follows.
          onRelocate: (laps) => this.relocate(laps),
          onScroll: () => { this.state.scrolled = wrap(this.scroll?.p ?? start); this.wake(); },
          onJump: (stop) => { if (Math.abs(stop - this.follow.value) > 0.04) void this.fly(stop, { x: 0, y: 0 }, 0.8); },
        })
      : null;
    const surfaces: EventTarget[] = [canvas, document.body, document.documentElement, ...sections, ...(options.track ? [options.track] : [])];
    this.hand = new Hand(canvas, surfaces, {
      onMove: () => this.wake(),
      onClick: (x, y) => this.clicked(x, y),
      onTap: (x, y) => { if (!this.flight) this.eyes.tap({ x, y }, this.position, this.look); },
    });
    this.resize = new ResizeObserver(() => this.invalidate());
    this.resize.observe(canvas);
    this.pictured = this.watch();
    this.invalidate();
  }

  private build(): Parts {
    const { machine: { quality, files, software } } = this.governor;
    return new Parts(this.renderer, { quality, files, calm: this.still || software, invalidate: this.invalidate, onLost: (stop) => this.options.onLost?.(stop), onStuck: (error) => this.faults.end(error) });
  }

  private watch(): () => void {
    const { signal } = this.watching;
    document.addEventListener('visibilitychange', () => this.resume(), { signal });
    // What could not be had is asked for again when the network is back, not only once the visitor has moved on.
    addEventListener('online', () => {
      this.parts.forgive();
      this.invalidate();
    }, { signal });
    return watchContext(this.canvas, signal, {
      lost: () => {
        this.lost = true;
        // Everything on the GPU is gone already; let go of it while deleting is still a no-op.
        this.parts.dispose();
        show(this.state, { shown: 'render', last: null });
        this.say();
      },
      back: () => {
        // Start over with what is in the browser cache.
        this.parts = this.build();
        this.modes.restart();
        this.lost = this.unread = false;
        this.resume();
      },
      gone: () => this.options.onFail?.('The graphics context was lost.'),
    });
  }

  /** Ask for one more picture. */
  private readonly invalidate = (): void => {
    this.wanted = true;
    this.wake();
  };

  private wake(): void {
    clearTimeout(this.breath);
    if (this.queued || this.lost || this.covered || document.hidden || this.watching.signal.aborted) return;
    const next = (): void => { this.queued = requestAnimationFrame((now) => this.frame(now)); };
    // A machine this slow would do nothing but draw. Leave it as long again for everything else on the page.
    if (this.gap > 120) this.queued = -window.setTimeout(next, Math.min(500, this.gap));
    else next();
  }

  private resume(): void {
    this.last = 0;
    this.governor.reset();
    this.faults.restart();
    this.invalidate();
  }

  private frame(now: number): void {
    this.queued = 0;
    if (!this.lost && this.faults.during(() => this.step(now))) this.invalidate();
  }

  private step(now: number): void {
    const gap = this.last ? now - this.last : 16.7;
    // The pause given to a slow machine is not part of what the frame took.
    this.gap = this.gap > 120 ? gap - Math.min(500, this.gap) : gap;
    this.last = now;
    // A single late frame must not make the picture leap; a machine that is always late must still keep time.
    const dt = Math.min(this.gap > 120 ? 0.4 : 0.05, gap / 1000);
    const moved = this.move(now, dt);
    const { streamer, plates } = this.parts;
    const [p, goal] = [this.position, this.flight?.goal ?? null];
    streamer.update(this.still ? Math.round(p) : p, this.follow.heading, goal);
    plates.aspect = this.size.width / this.size.height;
    plates.plan(p, streamer, this.flight ? 0 : this.still ? 1 : this.settle, goal);
    // Time runs on through the short wait before settling, so the water has to run on with it, or it would jump.
    const draw = moved || this.wanted || (!this.still && this.waiting(now, plates));
    this.wanted = false;
    if (draw) {
      this.draw(p, dt);
      plates.tidy();
      // While new shaders are built the pace says nothing about how much this card can draw.
      if (moved && !isBusy(this.renderer, performance.now()) && this.governor.frame(gap, now)) this.invalidate();
    } else if ((this.parts.pipeline.life.due(performance.now()) ?? Infinity) <= 4) {
      this.parts.pipeline.refresh(this.moment(p));
    }
    const busy = this.flight || this.hand.dragging || Math.abs(this.follow.speed) > 0.05;
    this.eyes.hover(now, this.hand.place, p, Boolean(busy), this.look);
    let more = streamer.work(this.flight ? 1.5 : WORK);
    // Once the first place is on screen and nobody is moving, get the rest of the pipeline ready.
    if (this.opened && !moved && !more) more = !this.parts.steps.next().done;
    if (moved || more || this.wanted || this.waiting(now, plates)) this.wake();
    else this.rest();
  }

  /** The picture stands still now: read its brightness once more, or the page would keep that of some frames ago. */
  private rest(): void {
    this.last = 0;
    const due = this.parts.pipeline.life.due(performance.now());
    if (due !== null) this.breath = window.setTimeout(() => this.wake(), Math.max(0, due - 8));
    if (!this.unread) return;
    this.unread = false;
    this.eyes.measure(this.parts.pipeline, (luminance) => {
      this.state.luminance = luminance;
      this.say();
    });
  }

  private moment(p: number): Moment {
    const { hand: { place }, canvas: { clientWidth, clientHeight } } = this;
    return { now: performance.now(), t: p - Math.round(p), place: place && { x: place.x / clientWidth, y: place.y / clientHeight }, still: this.still };
  }

  private get size(): { width: number; height: number } {
    return { width: this.canvas.clientWidth || innerWidth, height: this.canvas.clientHeight || innerHeight };
  }

  private get position(): number {
    const { value } = this.follow;
    const near = Math.round(value);
    if (this.still) return near;
    return value + (near - value) * ramp(0, 1, this.settle);
  }

  /** Moves everything on by one step. Returns whether the picture changes. */
  private move(now: number, dt: number): boolean {
    const { hand, follow, scroll, flight } = this;
    let busy = false;
    const [before, from] = [this.position, follow.value];
    if (flight) {
      const { p, nudge } = flight.step(dt);
      follow.jump(p);
      this.nudge = nudge;
      scroll?.scrollTo(p);
      if (!scroll) this.free = p;
      if (flight.done) this.endFlight(true);
      busy = true;
    } else {
      busy = follow.step(scroll ? scroll.p : this.free, dt);
    }
    const away = Math.abs(follow.value - Math.round(follow.value));
    const quiet = !this.flight && !busy && (scroll?.quiet(now) ?? 1000) > 450;
    const calm = quiet && away < SETTLE && hand.calm(now) > 900;
    // The still may only lie over a camera that stands exactly at the rest pose, so the hand waits for it to go.
    const swaying = hand.step(dt, calm || this.still || this.refine > 0.04);
    const step = (from: number, up: boolean, rise: number, fall: number): number =>
      Math.min(1, Math.max(0, from + (up ? dt / rise : -dt / fall)));
    const settle = step(this.settle, calm, 1.4, 0.5);
    const near = wrap(Math.round(follow.value));
    const exact = settle === 1 && !swaying && this.modes.plain && this.parts.plates.hasFull(near);
    const refine = step(this.refine, exact && calm, 0.9, 0.14);
    const { composer } = this.parts;
    const turned = this.modes.step(dt, this.still, (mode) => composer.lacks(this.position, mode) ? null : composer.draws(mode), (mode) => composer.lacks(this.position, mode), (mode) => composer.has(this.position, mode));
    busy ||= swaying || settle !== this.settle || refine !== this.refine || turned;
    [this.settle, this.refine] = [settle, refine];
    this.time += this.still ? 0 : dt;
    // Not that of the position: it is drawn to the nearest stop, and falls back from it when the visitor goes on.
    follow.went(follow.value - from);
    return busy || this.position !== before;
  }

  /** Something will start on its own soon, such as settling: keep going until then. Always ends by itself. */
  private waiting(now: number, plates: Plates): boolean {
    const near = Math.round(this.follow.value);
    if (this.modes.chosen !== 'render' || Math.abs(this.follow.value - near) >= SETTLE) return false;
    if (this.settle === 1 && (this.refine === 1 || !plates.hasFull(wrap(near)))) return false;
    return (this.scroll?.quiet(now) ?? 1000) < 600 || this.hand.calm(now) < 1000 || this.settle < 1;
  }

  private tell(p: number): void {
    const { size: { width, height }, laps, refine, flight, modes: { chosen: mode } } = this;
    tell(this.state, this.parts.streamer, {
      p, height, aspect: width / height, laps, mode, refine, flying: flight !== null, start: this.options.start ?? 0,
    });
  }

  /** How things are now. The page hears of it at once, unless it has no picture yet or something covers it. */
  private say(): void {
    this.tell(this.position);
    if (this.opened && !this.covered) this.options.onFrame?.(this.state);
  }

  private draw(p: number, dt: number): void {
    const { parts: { pipeline, composer }, size: { width, height }, refine, time, modes: { from: modeFrom, to: modeTo, wipe } } = this;
    const picture = pipeline.canDraw ? composer.picture(p, { modeFrom, modeTo, wipe }) : null;
    this.tell(p);
    // With nothing to show, the page keeps its poster at first and the last picture later on. A new size would wipe it.
    Object.assign(pipeline.effects, this.governor.effects);
    if (!picture) return this.say();
    const ratio = this.governor.ratio(width, height);
    pipeline.setSize(Math.round(width * ratio), Math.round(height * ratio), ratio);
    const view: View = {
      p, dt, time, modeFrom, modeTo, refine, nudge: this.nudge, orbit: this.hand.orbit, pointer: this.hand.pointer,
      aspect: width / height, lap: this.state.lap, wipe: ramp(0, 1, wipe),
    };
    pipeline.render(composer.compose(view), this.moment(p));
    show(this.state, picture);
    this.pictured();
    // Only now is there a picture on the canvas: the page takes its poster away at the first call.
    this.opened = true;
    this.say();
    this.drawn += 1;
    this.unread = true;
    if (this.drawn % 12 === 1) this.eyes.measure(pipeline, (luminance) => { this.state.luminance = luminance; });
  }

  private relocate(laps: number): void {
    this.laps += laps;
    this.follow.value -= laps * COUNT;
    this.free -= laps * COUNT;
    this.flight?.shift(-laps * COUNT);
  }

  private endFlight(arrived: boolean): void {
    const { flight } = this;
    if (!flight) return;
    this.flight = null;
    this.nudge = { x: 0, y: 0 };
    this.scroll?.hold(false);
    flight.finish(arrived);
  }

  setMode(mode: Mode): void {
    if (mode === this.modes.chosen) return;
    this.modes.choose(mode);
    this.say();
    this.invalidate();
  }

  flyTo(stop: number, { way = 'near', seconds }: { way?: 'near' | 'deeper' | 'back'; seconds?: number } = {}): Promise<boolean> {
    return this.fly(this.follow.value + wayTo(this.follow.value, wrap(stop), way), { x: 0, y: 0 }, seconds);
  }

  private fly(to: number, lean: { x: number; y: number }, seconds?: number): Promise<boolean> {
    this.endFlight(false);
    const goal = Math.round(to);
    if (this.still || Math.abs(goal - this.follow.value) < 1e-4) {
      this.setPosition(goal);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      this.flight = new Flight(this.position, goal, resolve, lean, seconds);
      this.settle = 0;
      this.scroll?.hold(true);
      this.say(); // The next picture may be half a second away.
      this.wake();
    });
  }

  private clicked(x: number, y: number): void {
    if (this.flight) return;
    const p = this.follow.value;
    void this.fly(Math.floor(p + 0.12) + 1, leanTo(x, y, this.size, STOPS[wrap(Math.round(p))].fov));
  }

  setPosition(p: number): void {
    this.endFlight(false);
    const near = this.follow.value + wayTo(this.follow.value, wrap(p), 'near');
    this.free = near;
    this.follow.jump(near);
    this.settle = this.refine = 0;
    this.scroll?.scrollTo(near);
    // The page has to know where the visitor is before the next picture, which a hidden tab or a slow machine draws late.
    this.say();
    this.invalidate();
  }

  private readonly look = ({ x, y }: HoverPoint): IfcFact | null => this.pick(x, y);

  inspect(on: boolean): void {
    if (!on) this.eyes.putAway();
    else if (!this.flight) this.eyes.tapMiddle(this.canvas.clientWidth, this.canvas.clientHeight, this.position, this.look);
  }

  pick(x: number, y: number): IfcFact | null {
    return this.eyes.pick(this.parts.composer.shown, x, y, this.canvas.clientWidth, this.canvas.clientHeight);
  }

  luminanceIn(left: number, top: number, right: number, bottom: number): number {
    return this.eyes.luminance(left, top, right, bottom);
  }

  setCovered(covered: boolean): void {
    this.covered = covered;
    if (this.lost) this.say(); // No picture will.
    if (!covered) this.resume();
  }

  dispose(): void {
    this.endFlight(false);
    if (this.queued > 0) cancelAnimationFrame(this.queued);
    else clearTimeout(-this.queued);
    clearTimeout(this.breath);
    this.watching.abort();
    this.resize.disconnect();
    this.scroll?.dispose();
    this.hand.dispose();
    void allBuilt(this.renderer).then(() => {
      this.parts.dispose();
      this.renderer.dispose();
    });
  }
}
