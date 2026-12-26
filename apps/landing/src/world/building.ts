/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every shader is built here, one after another. A driver may build only one at a time whatever it is handed, and the
 * browser needs shaders of its own while the page scrolls. Those would wait behind all of ours, and the page with them.
 * Only Apple's cards get a few at once: there they are built side by side.
 *
 * One rule for all of them: nothing is freed while a build of it is running. The browser itself still has a question
 * open for each such program, and a program that is gone by the time it asks is an error on the graphics card.
 */
import { BackSide, type Camera, DoubleSide, FrontSide, type Material, type Object3D, type Scene, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { GivenUp } from './again.js';

export type Card = Pick<WebGLRenderer, 'compile' | 'getRenderTarget' | 'setRenderTarget' | 'properties' | 'extensions' | 'getContext'>;

/** When something gets its turn. */
export interface Turn {
  /** The smallest number goes first; it is asked for anew before every shader. Infinity: not now, the visitor is elsewhere. */
  rank(): number;
  /** Nobody needs it any more: what is not begun by then stays undone. */
  signal?: AbortSignal;
  /** Called with every new shader once it is ready: what it is for. */
  onBuilt?(step: Step): void;
}
const NOW: Turn = { rank: () => 0 };

/** Milliseconds a shader holds up the others, once. Then they go on beside it, and only what needs it still waits. */
export const PATIENCE = 10_000;
/** Milliseconds after which a shader is given up, and with it whatever needs it. */
export const LONGEST = 60_000;
/** A shader that took longer than this many milliseconds was new to the card. */
const NEW = 20;
/** The browser gets this long for shaders of its own before the next of ours. */
const ROOM = 40;
/** How many shaders Apple's cards are handed at once. */
const SIDE_BY_SIDE = 4;
/** For so long after the last new shader the pace of the pictures says nothing yet about the card. */
export const AFTER = 1000;
/** After so long without such a break it does count: the card may also be too slow for its pixels. */
export const SPARED = 5000;

/** One thing as it will be drawn: what, in which material, seen by which camera, and into which target. */
export interface Step {
  object: Object3D & { material?: Material | Material[] };
  material: Material;
  /** Its lights and its fog belong to the shader. */
  scene: Object3D;
  camera: Camera;
  target: WebGLRenderTarget | null;
}

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, milliseconds); });
const isReady = (program: object): boolean => !('isReady' in program) || typeof program.isReady !== 'function' || program.isReady() !== false;

/**
 * Hands the shaders of one thing to the driver, and returns them. It is one for everything on this
 * page: three has two only for see-through things that are drawn from both sides, back and front apart. The material may
 * have more of them, for things of another shape. Those are not asked for: one that hangs would keep this thing back.
 */
function hand(renderer: Card, { object, material, scene, camera, target }: Step): object[] {
  const [before, own, children, { side }] = [renderer.getRenderTarget(), object.material, object.children, material];
  const sides = material.transparent && side === DoubleSide && !material.forceSinglePass ? [BackSide, FrontSide] : [side];
  const programs: object[] = [];
  renderer.setRenderTarget(target);
  // three builds for everything below an object, and with all of its materials. This is about one thing only. (No light
  // hangs below a mesh here: it would be missed.)
  Object.assign(object, { material, children: [] });
  try {
    for (const one of sides) {
      material.side = one;
      renderer.compile(object, camera, scene as Scene); // A pass draws a mesh alone, and three takes that as well.
      const { currentProgram } = renderer.properties.get(material) as { currentProgram?: object };
      if (currentProgram) programs.push(currentProgram);
    }
  } finally {
    material.side = side;
    Object.assign(object, { material: own, children });
    renderer.setRenderTarget(before);
  }
  return programs;
}

/** Stands still until this one is done: any question about it does, but for the one that Firefox does not know. */
function standStill(renderer: Card, { program }: { program?: WebGLProgram }): void {
  const gl = renderer.getContext();
  if (program) gl.getProgramParameter(program, gl.LINK_STATUS);
}

interface Job {
  key: object;
  turn: Turn;
  steps: readonly Step[];
  begun: number;
  /** What the driver has been handed. Each fails when it takes too long. */
  handed: Promise<void>[];
  /** Resolves the job, or fails it, once nothing of it is being built any more. */
  end(error?: unknown): void;
}

/** One shader that is not ready yet. */
interface Wait {
  /** Whether it was ready before the others had to go on without it. */
  inTime: Promise<boolean>;
  /** Fails when it takes too long. */
  ready: Promise<void>;
}

class Line {
  private jobs: Job[] = [];
  /** The time belongs to the shader. Everything drawn with it waits for the same one, however late it comes. */
  private readonly waits = new WeakMap<object, Wait>();
  /** What is being built, with how many shaders. */
  readonly open = new Map<object, number>();
  /** How many may be in hand at once where nobody has to stand still for them, and how many are. The others wait for those. */
  wide = 1;
  private hands = 0;
  /** How many were waited for and are done. */
  done = 0;
  /** When the last new shader was done, and when the first one after a break was begun. */
  private last = -Infinity;
  private since = 0;
  /** Set when the page is closed. From then on nothing is begun, and nobody hears that something failed. */
  private closed: DOMException | null = null;

  /**
   * The browser cannot be asked whether a shader is ready, and three calls each one ready at once. The page stands still
   * for it sooner or later. That may as well be here: for one at a time, and with a breath after it.
   */
  private get mute(): boolean {
    return !this.renderer.extensions.has('KHR_parallel_shader_compile');
  }

  private get most(): number { return this.mute ? 1 : this.wide; }

  constructor(private readonly renderer: Card) {}

  add(key: object, steps: readonly Step[], turn: Turn): Promise<void> {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      const job: Job = {
        key, turn, steps, begun: 0, handed: [],
        end: (error) => {
          if (!this.jobs.includes(job)) return;
          this.jobs = this.jobs.filter((other) => other !== job);
          void Promise.allSettled(job.handed).then((all) => {
            const failed = all.find((one) => one.status === 'rejected');
            if (error === undefined && !failed) resolve();
            else reject(this.closed ?? error ?? failed?.reason);
          });
        },
      };
      this.jobs.push(job);
      const { signal } = turn;
      signal?.addEventListener('abort', () => job.end(signal.reason), { once: true });
      if (signal?.aborted) job.end(signal.reason);
      else if (steps.length === 0) job.end();
      else this.run();
    });
  }

  busy(now: number): boolean {
    return (this.hands > 0 || now - this.last < AFTER) && now - this.since < SPARED;
  }

  /** Goes on, if it stood still because nobody was waiting. */
  run(): void {
    const now = performance.now();
    if (this.hands === 0 && now - this.last >= AFTER) this.since = now;
    while (this.hands < this.most && this.next()) void this.takeTurns();
  }

  private async takeTurns(): Promise<void> {
    this.hands += 1;
    try {
      // The card may have come back meanwhile, and with it other limits: then the hands that are too many stop.
      for (let job = this.next(); job && this.hands <= this.most; job = this.next()) if (await this.step(job)) await pause(ROOM);
    } finally {
      this.hands -= 1;
    }
  }

  /** Has one shader built. Returns whether it was new to the card. */
  private step(job: Job): Promise<boolean> | false {
    const step = job.steps[job.begun];
    const begun = performance.now();
    let programs: object[] = [];
    try {
      programs = hand(this.renderer, step);
      if (this.mute) for (const program of programs) standStill(this.renderer, program);
      programs = programs.filter((program) => !isReady(program));
    } catch (error) {
      job.end(error);
    }
    job.begun += 1;
    let followed = programs.length > 0 && this.follow(job, step, programs);
    if (this.mute && performance.now() - begun > NEW) {
      this.last = performance.now();
      this.tell(job, step);
      followed = Promise.resolve(true);
    }
    if (job.begun >= job.steps.length) job.end();
    return followed;
  }

  private wait(program: object): Wait {
    const known = this.waits.get(program);
    if (known) return known;
    // Time in which the page itself stood still, as on a computer that slept, is not the shader's.
    let [waited, asked] = [0, performance.now()];
    const within = async (limit: number): Promise<boolean> => {
      while (!isReady(program)) {
        const now = performance.now();
        waited += Math.min(1000, now - asked);
        asked = now;
        if (waited >= limit) return false;
        // In some browsers the question itself waits for the card, so it is not asked more often than it is worth.
        await pause(waited < PATIENCE ? Math.min(12, Math.max(4, waited / 16)) : 250);
      }
      return true;
    };
    const inTime = within(PATIENCE);
    const ready = inTime.then(async (is) => {
      if (!is && !(await within(LONGEST))) throw new GivenUp('A shader was not ready in time.');
    });
    const made = { inTime, ready };
    this.waits.set(program, made);
    return made;
  }

  /** Open until each of these is ready or given up: the driver is asked till then. Returns whether they were new to the card. */
  private async follow(job: Job, step: Step, programs: readonly object[]): Promise<boolean> {
    const begun = performance.now();
    const waits = programs.map((program) => this.wait(program));
    this.open.set(job.key, (this.open.get(job.key) ?? 0) + 1);
    const all = Promise.allSettled(waits.map(({ ready }) => ready)).then((settled) => {
      const left = (this.open.get(job.key) ?? 1) - 1;
      if (left > 0) this.open.set(job.key, left);
      else this.open.delete(job.key);
      this.done += 1;
      if (performance.now() - begun > NEW) this.last = performance.now();
      for (const one of settled) if (one.status === 'rejected') throw one.reason;
      if (performance.now() - begun > NEW) this.tell(job, step);
    });
    job.handed.push(all);
    all.catch((error: unknown) => job.end(error));
    await Promise.all(waits.map(({ inTime }) => inTime));
    return performance.now() - begun > NEW;
  }

  /** This one was new to the card and is ready now. */
  private tell({ turn }: Job, step: Step): void {
    if (!this.closed && !turn.signal?.aborted) turn.onBuilt?.(step);
  }

  private next(): Job | undefined {
    let first: Job | undefined;
    let least = Infinity;
    for (const job of this.jobs) {
      const rank = job.turn.rank();
      if (rank < least) [first, least] = [job, rank];
    }
    return first;
  }

  get idle(): boolean {
    return this.jobs.length === 0 && this.open.size === 0;
  }

  async close(): Promise<void> {
    this.closed ??= new DOMException('The page is closed.', 'AbortError');
    for (const job of this.jobs) job.end(this.closed);
    while (this.open.size > 0) await pause(10);
  }
}

const lines = new WeakMap<Card, Line>();
function lineOf(renderer: Card): Line {
  let line = lines.get(renderer);
  if (!line) lines.set(renderer, (line = new Line(renderer)));
  return line;
}

/**
 * How many shaders at once is told by the name of the card. It cannot be measured on the way: where they are built one
 * at a time the second of two may still be done first, and one takes forty milliseconds, the next one a second. Any name
 * but Apple's gets one, also none at all: a page that moves matters more than a level that comes sooner.
 */
export function suit(renderer: Card, gpu: string): void {
  lineOf(renderer).wide = /\bapple\b/i.test(gpu) ? SIDE_BY_SIDE : 1;
}

/**
 * What `draw` would draw, without drawing it. The passes build their shaders with this: a stand-in that differs from the
 * real thing in one attribute gets a shader of its own, and the real one is then built while the page waits.
 */
export function rehearse(renderer: WebGLRenderer, draw: (stand: WebGLRenderer) => void): Step[] {
  const steps: Step[] = [];
  const stand: WebGLRenderer = Object.create(renderer, {
    clear: { value: () => undefined },
    render: { value: (scene: Object3D, camera: Camera) => { steps.push(...stepsOf(scene, camera, renderer.getRenderTarget())); } },
  });
  const before = renderer.getRenderTarget();
  try {
    draw(stand);
  } finally {
    renderer.setRenderTarget(before);
  }
  return steps;
}

/** Everything in `scene`, also what is hidden now: it may be shown later. */
function stepsOf(scene: Object3D, camera: Camera, target: WebGLRenderTarget | null): Step[] {
  const steps: Step[] = [];
  scene.traverse((object: Step['object']) => {
    for (const material of [object.material ?? []].flat()) steps.push({ object, material, scene, camera, target });
  });
  return steps;
}

/**
 * Builds the shaders of these steps when their turn comes. `key` stands for them until they are done. Fails when one is
 * not ready in time: what needs it is then not to be drawn.
 */
export function buildSteps(renderer: Card, key: object, steps: readonly Step[], turn: Turn = NOW): Promise<void> {
  return lineOf(renderer).add(key, steps, turn);
}

/** Builds the shaders `scene` needs to be drawn into a target like this one. */
export function build(renderer: Card, scene: Object3D, camera: Camera, target: WebGLRenderTarget, turn?: Turn): Promise<void> {
  return buildSteps(renderer, scene, stepsOf(scene, camera, target), turn);
}

/** Whether something is being built that was asked for with one of these keys. */
export function isBuilding(renderer: Card, ...keys: (object | undefined)[]): boolean {
  const { open } = lineOf(renderer);
  return keys.some((key) => key !== undefined && open.has(key));
}

/** Whether nothing is being built, and nothing waits for its turn either. */
export function isIdle(renderer: Card): boolean {
  return lineOf(renderer).idle;
}

/** 0 to 1, a little more with every shader that is done: a slow card is at work, it does not hang. */
export function builtShare(renderer: Card): number {
  const { done } = lineOf(renderer);
  return done / (done + 1);
}

/** Whether new shaders keep the card busy, or did so a moment ago, and the pace of the pictures says nothing about it. */
export function isBusy(renderer: Card, now: number): boolean {
  return lineOf(renderer).busy(now);
}

/** The visitor has moved on, so somebody else may be first now. */
export function carryOn(renderer: Card): void {
  lineOf(renderer).run();
}

/** For the end of it all: nothing more is begun. Resolves when no build is running any more, failed ones included. */
export function allBuilt(renderer: Card): Promise<void> {
  return lineOf(renderer).close();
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
