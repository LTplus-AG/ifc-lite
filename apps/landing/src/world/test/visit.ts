/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * For tests: a visitor who does this and that on a slow card with a slow line. Things overlap as they do on a real page:
 * the index opens while the card is lost, a choice is taken back before the next picture, pictures come slowly in the
 * middle of a scroll. What must hold meanwhile is up to the test (`Rules`), but for one thing that is looked at here: on
 * a closed page nothing is told, drawn or waited for any more.
 */
import type { Object3D, WebGLRenderer } from 'three';
import type { WorldState } from '../api.js';
import { isIdle } from '../building.js';
import type { Mode } from '../contract.js';
import { STOPS } from '../journey.js';
import type { Shot } from '../shot.js';
import { testPage } from '../test-page.js';
import { APART, driver, Engine, FILES, GONE, pass, slow } from './slow.js';

const { Pipeline } = await import('../pipeline.js');
const MODES: readonly Mode[] = ['render', 'drawing', 'mesh'];
export const FRAME = 20;

/** The same numbers for the same seed. */
function dice(seed: number): () => number {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

/** What a test can see of the visit. */
export interface Visit {
  readonly engine: InstanceType<typeof Engine>;
  readonly renderer: WebGLRenderer;
  /** The index lies over the picture. */
  covered: boolean;
  /** Another tab is open. */
  hidden: boolean;
  /** The graphics card is gone. */
  lost: boolean;
  closed: boolean;
  /** The browser saves data. */
  saving: boolean;
  /** When the pass that shows two levels in one picture is ready. */
  readonly joins: 'soon' | 'late' | 'never';
  /** When a frame last did not come in time. */
  rough: number;
  /** For something that must not be. */
  complain(what: string): void;
}

/** What must hold. Each of these is called when that happens. */
export interface Rules {
  /** The page is told. */
  told?(state: Readonly<WorldState>): void;
  /** A picture is drawn from this, or it breaks. */
  picture?(shot: Shot): void;
  /** Something is given to the graphics card, also when only what lies over the picture is drawn anew. */
  drawn?(scene: Object3D): void;
  /** The page does this when the index opens and when it closes. */
  covers?(): void;
  /** The canvas is empty. */
  emptied?(): void;
  /** After every frame. */
  look?(): void;
  /** Nobody has done anything for so long that everything that can come is there. */
  calm?(): void;
  /** The page does this when it closes. */
  closes?(): void;
  /** The end, when nothing is on its way any more. */
  over?(): void;
}

type Doing = Generator<number, void>;

/** One visit. Returns what went wrong, in words, and what was done before it. */
export async function visit(seed: number, make: (visit: Visit) => Rules, actions = 16): Promise<string[]> {
  const roll = dice(seed);
  const [below, one] = [(n: number): number => Math.floor(roll() * n), <T>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]];
  const wrong: string[] = [];
  const done: string[] = [];
  const complain = (what: string): void => { if (wrong.length < 3) wrong.push(`seed ${seed}, at ${driver.now}: ${what} (${done.slice(-5).join(', ')})`); };

  const { canvas, renderer, frame } = testPage();
  driver.takes = one([20, 100, 400, 1500]);
  driver.fades = true;
  for (const { id } of STOPS) FILES.set(id, one([0, 300, 2000, 5000]));
  // In some visits the lines of one level can never be drawn. Often it is the storey, which fades in long after it is nearest.
  const hang = roll() < 0.3 ? (roll() < 0.5 ? STOPS[3] : one(STOPS)).id : null;
  if (hang) APART.add(hang);
  const joins = one(['soon', 'soon', 'soon', 'late', 'never'] as const);
  const wait = one([10_000, 25_000, 40_000]);
  const card = slow(renderer, (name, attributes) => {
    if (name.includes('parentDepth')) return joins === 'late' ? wait : joins === 'never';
    return name === 'MeshBasicMaterial' && !attributes.includes('normal');
  });
  const saving = roll() < 0.15;
  Object.defineProperty(navigator, 'connection', { value: { saveData: saving }, configurable: true });

  // Timers that are still to come. In a browser each has a number.
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let counted = 0;
  const [set, clear] = [globalThis.setTimeout, globalThis.clearTimeout];
  Object.assign(globalThis, {
    setTimeout: (next: () => void, milliseconds: number) => {
      const number = (counted += 1);
      timers.set(number, set(() => { timers.delete(number); next(); }, milliseconds));
      return number;
    },
    clearTimeout: (number: number) => { clear(timers.get(number)); timers.delete(number); },
  });

  let online = true;
  const line = one([10, 400, 3000]);
  /** Not all files are of the same size: some take two or three times as long, always the same ones. */
  const size = (file: string): number => 1 + ([...file].reduce((sum, letter) => sum + letter.charCodeAt(0), seed) % 3);
  globalThis.fetch = async (asked, init) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, line * size(String(asked)));
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal?.reason); }, { once: true });
    });
    if (!online) throw new TypeError('no network');
    // Without a body, for reading one takes real time, and the same seed would not be the same visit.
    return new Response(null, { headers: { 'content-type': String(asked) } });
  };
  Object.assign(globalThis, { createImageBitmap: async ({ type }: Blob) => ({ type, width: type.includes('-p') ? 8 : 16, height: type.includes('-p') ? 10 : 9, close: () => undefined }) });

  // The page's own scrolling. A browser tells of it just before the next frame, however often it was.
  let scrolled = false;
  Object.assign(document, { readyState: 'complete' });
  Object.assign(globalThis, {
    history: { scrollRestoration: 'auto' }, scrollY: 0,
    scrollTo: ({ top }: { top: number }) => { if (top !== scrollY) { scrolled = true; Object.assign(globalThis, { scrollY: top }); } },
  });
  const track = Object.assign(new EventTarget(), { style: {}, getBoundingClientRect: () => ({ top: -scrollY }) }) as unknown as HTMLElement;
  const scroll = (screens: number): void => {
    dispatchEvent(new Event('wheel'));
    scrollTo({ top: scrollY + screens * innerHeight });
  };

  let rules: Rules = {};
  let breaks = 0;
  const { error: report } = console;
  console.error = (...said: unknown[]) => { if (!said.join().includes('on purpose')) report(...said); };
  const { render } = Pipeline.prototype;
  Pipeline.prototype.render = function broken(shot, ...rest) {
    if (breaks > 0) {
      breaks -= 1;
      throw new Error('broken on purpose');
    }
    rules.picture?.(shot);
    render.call(this, shot, ...rest);
  };
  const draw = renderer.render.bind(renderer);
  renderer.render = (scene, camera) => {
    if (is.closed) complain('a closed page draws');
    rules.drawn?.(scene);
    draw(scene, camera);
  };

  const heard = (what: string): void => { if (is.closed) complain(`${what} is told to a closed page`); };
  const engine = new Engine(canvas, renderer, {
    start: below(10), track, quality: roll() < 0.8 ? 'high' : 'low', reducedMotion: roll() < 0.15,
    onFrame: (state) => { heard('a picture'); rules.told?.(state); }, onHover: () => heard('a thing'), onLost: () => heard('a loss'), onFail: () => heard('a failure'),
  });
  const is: Visit = { engine, renderer, covered: false, hidden: false, lost: false, closed: false, saving, joins, rough: driver.now, complain };
  rules = make(is);
  /** Milliseconds from one frame to the next. Some machines are never faster, and the page leaves out frames for them. */
  const usual = roll() < 0.2 ? one([160, 240, 300]) : FRAME;
  let pace = usual;

  /** Some are done at once, others go on for a while. */
  const acts: Record<string, () => Doing | undefined> = {
    * scroll() {
      const [far, steps] = [(roll() - 0.4) * 4, 3 + below(30)];
      for (let i = 0; i < steps; i += 1) { scroll(far / steps); yield FRAME; }
    },
    leap() { scroll((roll() - 0.4) * 12); },
    nudge() { scroll(0.1); },
    between() {
      engine.setPosition(below(10) + one([0.45, 0.52, 0.6, 0.7]));
      // There the lines need two levels in one picture.
      if (roll() < 0.5) engine.setMode(one(['drawing', 'mesh']));
    },
    fly() { void engine.flyTo(below(10), { way: one(['near', 'deeper', 'back'] as const) }); },
    * flights() { for (let i = 0; i < 4; i += 1) { void engine.flyTo((engine.state.stop + 1) % 10, { way: 'deeper' }); yield 1200 + below(1200); } },
    // A key ends a flight, sometimes before its first picture.
    * 'fly and stop'() { void engine.flyTo(below(10)); yield one([0, 20, 400]); dispatchEvent(new Event('keydown')); },
    jump() { engine.setPosition(below(10)); },
    * turn() { for (let i = 0; i <= below(3); i += 1) { Object.assign(canvas, { clientWidth: canvas.clientHeight, clientHeight: canvas.clientWidth }); Reflect.get(engine, 'invalidate')(); yield one([20, 200]); } },
    * mode() { for (let i = 0; i <= below(2); i += 1) { engine.setMode(one(MODES)); yield one([20, 500]); } },
    // Within the same frame, before the next one, or about when something would be said of it.
    * 'think twice'() {
      const { mode } = engine.state;
      engine.setMode(one(MODES));
      const wait = one([0, 0, FRAME, 1000, 1000, 1500]);
      if (wait) yield wait + below(5) * FRAME;
      engine.setMode(mode);
    },
    // Only one or two in a row: with more of them the page gives up.
    'break a frame'() { breaks = 1 + below(2); },
    * cover() {
      for (const covered of [true, false]) {
        is.covered = covered;
        rules.covers?.();
        engine.setCovered(covered);
        if (covered) yield one([20, 300, 2500]);
      }
    },
    * hide() {
      for (const hidden of [true, false]) {
        is.hidden = hidden;
        Object.assign(document, { hidden });
        document.dispatchEvent(new Event('visibilitychange'));
        if (hidden) yield one([300, 2500]);
      }
    },
    * 'hold up'() { pace = Infinity; yield one([300, 1500]); pace = usual; },
    * 'slow down'() { pace = one([80, 160, 240]); yield one([500, 2000, 4000]); pace = usual; },
    * offline() {
      online = false;
      for (const { id } of STOPS) GONE.add(id);
      yield one([500, 4000]);
      online = true;
      GONE.clear();
      dispatchEvent(new Event('online'));
    },
    * 'lose the card'() {
      is.lost = true;
      rules.emptied?.();
      canvas.dispatchEvent(new Event('webglcontextlost'));
      card.forget();
      yield one([20, 1000]);
      is.lost = false;
      canvas.dispatchEvent(new Event('webglcontextrestored'));
    },
  };

  /** What is being done, and when each goes on. */
  const doing = new Map<string, { steps?: Doing; next: number }>();
  const goOn = (): void => {
    for (const [name, one] of doing) {
      if (driver.now < one.next) continue;
      one.steps ??= acts[name]();
      const step = one.steps?.next();
      if (!step || step.done) doing.delete(name);
      else one.next = driver.now + step.value;
    }
  };
  let shown = driver.now;
  const go = (milliseconds: number, gap = FRAME): Promise<void> => pass(() => {
    if (is.hidden || driver.now - shown < pace) return;
    if (driver.now - shown > FRAME) is.rough = driver.now;
    shown = driver.now;
    if (scrolled) { scrolled = false; dispatchEvent(new Event('scroll')); }
    frame();
    rules.look?.();
  }, milliseconds, goOn, gap);

  await go(one([100, 1000, 6000]));
  for (let i = 0; i < actions && wrong.length === 0; i += 1) {
    // Now and then somebody looks at a place for a while, and then goes on far.
    const rests = roll() < 0.15;
    if (rests) await go(9000);
    const name = rests ? one(['leap', 'jump', 'fly', 'between']) : one(Object.keys(acts));
    if (!doing.has(name)) {
      done.push(`${name} at ${driver.now}`);
      doing.set(name, { next: driver.now });
    }
    // Mostly the next thing begins before this one is over.
    await go(one([0, FRAME, 200, 900, 1100, 2500, 6000]));
  }
  if (roll() < 0.5) {
    for (let i = 0; i < 400 && doing.size; i += 1) await go(100);
    if (hang && roll() < 0.5) {
      const place = STOPS.findIndex(({ id }) => id === hang) - one([0, 0.3, 0.4, 0.48]);
      done.push(`the lines of ${hang} at ${place}`);
      engine.setPosition(place);
      engine.setMode('mesh');
    } else if (joins !== 'soon') {
      // Two levels have their place in this picture.
      const place = below(10) + one([0.4, 0.6, 0.7]);
      done.push(`${joins} together at ${place}`);
      engine.setPosition(place);
      engine.setMode(one(['drawing', 'mesh']));
    }
    // A shader that never comes is given up after a minute, one after another.
    await go(hang || joins === 'never' ? 200_000 : 60_000, 100);
    await go(2000);
    if (wrong.length === 0) rules.calm?.();
  }
  // Or the page closes in the middle of it all. What the driver has in hand is still waited for.
  done.push(`close at ${driver.now}`);
  is.closed = true;
  rules.closes?.();
  engine.dispose();
  if (frame()) complain('a closed page wants another picture');
  await pass(() => { if (frame()) complain('a closed page wants another picture'); }, hang || joins !== 'soon' ? 80_000 : 20_000, goOn, 100);
  if (!isIdle(renderer)) complain('the card is still at work');
  if (timers.size) complain(`${timers.size} timers go on`);
  rules.over?.();

  Pipeline.prototype.render = render;
  console.error = report;
  Object.assign(globalThis, { setTimeout: set, clearTimeout: clear });
  return wrong;
}

/** Which visits to make. Anything but whole numbers from 1 on would make none, and that would pass. */
export function seeds({ SEED, SEEDS }: { SEED?: string; SEEDS?: string }): number[] {
  const whole = (name: string, value: string): number => {
    if (!/^[1-9]\d{0,8}$/.test(value)) throw new Error(`${name}=${value} is no whole number from 1 on`);
    return Number(value);
  };
  const first = SEED === undefined ? 1 : whole('SEED', SEED);
  const count = SEEDS === undefined ? (SEED === undefined ? 200 : 1) : whole('SEEDS', SEEDS);
  return Array.from({ length: count }, (_, i) => first + i);
}

/** Makes many of them, or the one that SEED names. Returns the faults. */
export async function visits(make: (visit: Visit) => Rules, reset: () => void): Promise<string[]> {
  const wrong: string[] = [];
  for (const seed of seeds(process.env)) {
    reset();
    wrong.push(...await visit(seed, make));
  }
  return wrong;
}
