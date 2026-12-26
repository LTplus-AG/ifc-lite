/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** For tests: the whole engine on a card that takes its time. Importing this also sets the clock back before each test. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock } from 'node:test';
import { BoxGeometry, Color, Group, type Material, Mesh, MeshBasicMaterial, type Object3D, PerspectiveCamera, Scene, Texture, type WebGLRenderer, WebGLRenderTarget } from 'three';
import { LostFile } from '../again.js';
import { build } from '../building.js';
import type { Level, LevelContext } from '../contract.js';
import { STOPS } from '../journey.js';
import { testPage, withoutVite } from '../test-page.js';

/** Milliseconds the files of a level take, by its name. */
export const FILES = new Map<string, number>();
/** Levels that paint something for themselves while they load, by name: the shader for it is called `paint of` that name. */
export const PAINTS = new Set<string>();
/** The levels that were asked for, by name, one entry for each time. */
export const asked: string[] = [];
/** Levels whose shapes have another set of attributes, by name: the shaders that draw them in one material for all are then their own. */
export const APART = new Set<string>();
/** How the levels come and go, copied from their own files (levels/<name>/index.ts). For tests that ask for it: `driver.fades`. */
export const FADES: Record<string, Pick<Level, 'fade' | 'portal'>> = {
  city: { fade: { out: [0.765, 0.83] } },
  building: { fade: { in: [-0.66, -0.64], out: [0.74, 0.92], veil: true } },
  storey: { fade: { in: [-0.28, -0.12], out: [0.8, 0.92], thins: true } },
  space: { fade: { in: [-0.66, -0.38], out: [0.55, 0.85], whole: true } },
  node: { fade: { in: [-0.6, -0.25], out: [0.6, 0.9] } },
  mesh: { fade: { in: [-0.7, -0.4], out: [0.72, 0.92] } },
  bits: { portal: { flood: [0.66, 0.82] } },
};
/** Levels with a file that the server does not have, by name. */
export const GONE = new Set<string>();
const level = (id: string) => async (): Promise<{ load(context: LevelContext): Promise<Level> }> => ({
  load: async ({ renderer, turn }) => {
    asked.push(id);
    const wait = FILES.get(id);
    if (wait) await new Promise((resolve) => { setTimeout(resolve, wait); });
    if (GONE.has(id)) throw new LostFile(`${id}: 404`);
    if (PAINTS.has(id)) {
      const paint = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: `paint of ${id}` }));
      await build(renderer, new Scene().add(paint), new PerspectiveCamera(), new WebGLRenderTarget(4, 4), turn);
    }
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: id, map: new Texture({ width: 1, height: 1 }) }));
    // Another set of attributes is another shader, also for the passes that draw a level's shapes in their own material.
    if (id === STOPS[2].id) mesh.geometry.deleteAttribute('uv');
    if (APART.has(id)) mesh.geometry.deleteAttribute('normal');
    const alive = new Scene().add(new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: `life of ${id}` })));
    return {
      ...(driver.fades ? FADES[id] : {}),
      root: new Group().add(mesh, new Mesh(mesh.geometry, new MeshBasicMaterial({ name: `more of ${id}` }))), look: { exposure: 1, background: new Color(0), ink: 'light', bloom: 1, focus: { distance: 1, strength: 1 } },
      life: { scene: alive, update: () => undefined, dispose: () => undefined }, update: () => undefined, dispose: () => undefined,
    };
  },
});
withoutVite(STOPS.flatMap(({ id }) => ['', '-s', '-p', '-p-s'].map((kind) => `${id}/plate${kind}.avif`)), Object.fromEntries(STOPS.map(({ id }) => [id, level(id)])));
export const { Engine } = await import('../engine.js');

export const driver = {
  /** Milliseconds a new shader takes. */
  takes: 100,
  /** Whether it builds side by side what it is handed. */
  sideBySide: false,
  /** Whether the browser cannot be asked if a shader is ready. three then calls each one ready at once. */
  mute: false,
  /** Whether the levels come and go as the real ones do, and not all in the same way. */
  fades: false,
  now: 0,
};

/**
 * Gives the test card a driver: a shader is ready a while after it was handed over, or never. Drawing with one before is
 * written down. A number from `never` is so many milliseconds more for that one, which hold up no other.
 */
export function slow(renderer: WebGLRenderer, never: (name: string, attributes: readonly string[]) => boolean | number = () => false) {
  const ready = new Map<string, number>();
  const books = new Map<Material, { programs: Map<string, object>; currentProgram?: object }>();
  const [early, drawn, handed]: [string[], Set<string>, string[]] = [[], new Set(), []];
  /** How many were on their way whenever one more was handed over. */
  const together: number[] = [];
  /** What was drawn where nobody sees it: with a shader for the first time, and into how many samples. */
  const firsts: { name: string; at: number; samples: number }[] = [];
  const used = new Set<string>();
  const nameOf = (material: Material): string => material.name || (Reflect.get(material, 'fragmentShader') ?? material.type);
  const keyOf = (object: Mesh, material: Material): string => `${material.uuid} ${Object.keys(object.geometry.attributes).sort().join()}`;
  const each = (scene: Object3D, visit: (mesh: Mesh, material: Material) => void, all: 'traverse' | 'traverseVisible'): void =>
    scene[all]((object) => { if (object instanceof Mesh) for (const material of [object.material].flat()) visit(object, material); });
  let busy = 0;
  /** Which card this is, counted from the first. A browser calls every shader of one that is gone ready. */
  let card = 0;
  const draw = renderer.render.bind(renderer);
  // Where the browser cannot be asked, any question about a shader stands still until it is done.
  const getProgramParameter = ({ at }: { at: number }): boolean => { driver.now = Math.max(driver.now, at); return true; };
  const gl = { ...renderer.getContext(), LINK_STATUS: 1, getProgramParameter };
  Object.assign(renderer, {
    xr: { enabled: false },
    getContext: () => gl,
    extensions: { has: (name: string) => name !== 'KHR_parallel_shader_compile' || !driver.mute },
    initRenderTarget: () => undefined,
    initTexture: () => undefined,
    properties: { get: (material: Material) => books.get(material) ?? {} },
    compile(scene: Object3D) {
      each(scene, (mesh, material) => {
        const key = keyOf(mesh, material);
        const book = books.get(material) ?? { programs: new Map<string, object>() };
        books.set(material, book);
        const known = book.programs.get(key);
        book.currentProgram = known;
        if (known) return;
        handed.push(nameOf(material));
        // Most drivers build one at a time, however many they are handed.
        busy = (driver.sideBySide ? driver.now : Math.max(busy, driver.now)) + driver.takes;
        together.push([...ready.values()].filter((at) => at > driver.now).length + 1);
        const late = never(nameOf(material), Object.keys(mesh.geometry.attributes));
        const at = late === true ? Infinity : busy + Number(late);
        ready.set(key, at);
        const [{ mute }, its] = [driver, card];
        book.currentProgram = { isReady: () => mute || its !== card || driver.now >= (ready.get(key) ?? Infinity), program: { at } };
        book.programs.set(key, book.currentProgram);
      }, 'traverse');
      return new Set();
    },
    render(scene: Object3D, camera: Parameters<WebGLRenderer['render']>[1]) {
      const into = renderer.getRenderTarget();
      const unseen = into?.width === 8;
      each(scene, (mesh, material) => {
        if (!mesh.layers.test(camera.layers)) return;
        const key = keyOf(mesh, material);
        if (driver.now < (ready.get(key) ?? Infinity)) early.push(nameOf(material).slice(0, 200));
        if (unseen && !used.has(key)) firsts.push({ name: nameOf(material), at: driver.now, samples: into.samples });
        used.add(key);
        if (!unseen) drawn.add(nameOf(material));
      }, 'traverseVisible');
      draw(scene, camera);
    },
  });
  return { early, drawn, handed, firsts, together, forget: () => { card += 1; busy = 0; ready.clear(); books.clear(); used.clear(); } };
}

const failures = { warn: mock.fn(), error: mock.fn() };
/** Sets everything back. For a test of many visits it is there by name. */
export function beforeVisit(): void {
  FILES.clear();
  PAINTS.clear();
  GONE.clear();
  APART.clear();
  asked.length = 0;
  driver.takes = 100;
  driver.sideBySide = false;
  driver.mute = false;
  driver.fades = false;
  driver.now = 1000;
  mock.timers.enable({ apis: ['setTimeout'] });
  // Not a mock: those keep every call, and this one is called some hundred thousand times.
  performance.now = () => driver.now;
  mock.method(console, 'warn', failures.warn);
  mock.method(console, 'error', failures.error);
  globalThis.fetch = async () => new Response('a still');
}
beforeEach(beforeVisit);
export function afterVisit(): void {
  mock.timers.reset();
  mock.restoreAll();
  Reflect.deleteProperty(performance, 'now');
  const broken = failures.error.mock.calls.map((call) => String(call.arguments)).filter((said) => said.includes('a frame broke'));
  failures.warn.mock.resetCalls();
  failures.error.mock.resetCalls();
  assert.deepEqual(broken, []);
}
afterEach(afterVisit);

/** Lets time go by, a frame every 20 milliseconds or whatever `gap` says. */
export async function pass(frame: () => void, milliseconds: number, each: () => void = () => undefined, gap = 20): Promise<void> {
  for (const end = driver.now + milliseconds; driver.now < end;) {
    driver.now += gap;
    mock.timers.tick(gap);
    each();
    frame();
    await new Promise((resolve) => { setImmediate(resolve); });
  }
}

export function appleCard(): ReturnType<typeof testPage> {
  const page = testPage();
  const gl = { ...page.renderer.getContext(), getParameter: () => 'Apple GPU' };
  Object.assign(page.renderer, { getContext: () => gl });
  return page;
}

export const drew = (drawn: Set<string>, word: string): boolean => [...drawn].some((name) => name.includes(word));
