/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One level on its own, for the people who build it.
 * level.html?level=node&t=0&mode=render&quality=high   see also: time, x, y, grey, plate, note.
 * Life at rest: life=12.5 shows that second and holds it (pointer from x and y if given), live=1 lets it run.
 * level.html?level=all&p=4.3 is the whole journey with its scroll track, see journey-harness.ts.
 */
import { WebGLRenderer } from 'three';
import type { Mode, Quality } from './world/contract.js';
import { assetUrl, createContext, hasAsset } from './world/context.js';
import { STOPS } from './world/journey.js';
import { loadPlaceholder } from './world/placeholder.js';
import { loadLevel, registry } from './world/registry.js';
import type { Moment } from './world/life/types.js';
import { poseIn } from './world/route.js';
import { isIdle } from './world/building.js';
import { Pipeline } from './world/pipeline.js';
import { LevelScene } from './world/scene.js';

const query = new URLSearchParams(location.search);
const number = (name: string, fallback: number): number => {
  const value = Number(query.get(name) ?? Number.NaN);
  return Number.isFinite(value) ? value : fallback;
};
const oneOf = <T extends string>(name: string, options: readonly T[], fallback: T): T =>
  options.find((option) => option === query.get(name)) ?? fallback;

const index = Math.max(0, STOPS.findIndex((stop) => stop.id === (query.get('level') ?? 'building')));
const stop = STOPS[index];
const mode = oneOf<Mode>('mode', ['render', 'drawing', 'mesh'], 'render');
const quality = oneOf<Quality>('quality', ['low', 'medium', 'high'], 'high');
let t = Math.min(1, Math.max(-1, number('t', 0)));
const time = number('time', 0);

const canvas = document.querySelector<HTMLCanvasElement>('#view');
const note = document.querySelector<HTMLElement>('#note');
if (!canvas || !note) throw new Error('level.html lost its canvas');
if (query.get('level') === 'all') {
  const { flyJourney } = await import('./journey-harness.js');
  flyJourney(canvas, note, query);
  // The rest of this file is for one level; stop here without an error page.
  await new Promise(() => undefined);
}

if (query.has('plate')) {
  // The plate alone, cover-cropped like the page does it, to compare against the live picture.
  const plate = new Image();
  plate.src = assetUrl(`${stop.id}/plate.avif`, quality);
  plate.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;object-fit:cover';
  if (hasAsset(`${stop.id}/plate.avif`)) canvas.after(plate);
  else console.error(`no public/world/${stop.id}/plate.avif`);
}

const renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', reversedDepthBuffer: true });
const abort = new AbortController();
let queued = 0;
const context = createContext({ renderer, quality, signal: abort.signal, invalidate: () => draw() });
registry.standIn = loadPlaceholder;
registry.greybox = query.has('grey');
const { level, standIn } = await loadLevel(index, context);
const layer = new LevelScene(level);
const pipeline = new Pipeline(renderer, quality, () => draw());
/** Pointer over the picture in -1..1, y up, or null. */
let place: { x: number; y: number } | null = query.has('x') || query.has('y') ? { x: number('x', 0), y: number('y', 0) } : null;
if (query.has('life')) pipeline.life.frozen = number('life', 0);
const alive = query.has('life') || query.get('live') === '1';
const moment = (): Moment => ({ now: performance.now(), t, place: place && { x: (place.x + 1) / 2, y: (1 - place.y) / 2 }, still: false });

function render(): void {
  queued = 0;
  pipeline.setSize(Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio), devicePixelRatio);
  // With life on, x and y are the pointer over a picture at rest, and the camera stands still as it does there.
  const pointer = alive ? { x: 0, y: 0 } : { x: number('x', 0), y: number('y', 0) };
  const pose = poseIn(index, index + t, innerWidth / innerHeight);
  pose.azimuth += pointer.x * 4;
  pose.elevation += pointer.y * 2.5;
  layer.aim(pose, innerWidth / innerHeight);
  layer.update({ t, time, dt: 0, pointer, mode, lap: number('lap', 0) });
  const { look } = level;
  // It is drawn once everything it needs is there; the pipeline asks for another picture then.
  if (![pipeline.canDraw, pipeline.shows(layer, mode)].every(Boolean)) return;
  pipeline.render({
    parent: layer,
    child: null,
    parentWeight: 1,
    childWeight: 0,
    portal: null,
    bloom: look.bloom ?? 0,
    occlusion: look.occlusion ?? 1,
    focus: { at: (look.focus?.distance ?? stop.distance) / stop.distance, strength: look.focus?.strength ?? 0 },
    modeFrom: mode,
    modeTo: mode,
    wipe: 1,
    plates: [],
  }, alive ? moment() : null);
  const { calls, triangles } = renderer.info.render;
  note!.textContent = `${stop.id}${standIn ? ` GREYBOX: ${standIn}` : ''}  t ${t.toFixed(2)}  ${mode} ${quality}  ${calls} calls  ${(triangles / 1000).toFixed(0)} k triangles`;
  note!.hidden = query.get('note') === '0';
  if (isIdle(renderer)) document.documentElement.dataset.ready = 'true';
}
function draw(): void {
  queued ||= requestAnimationFrame(render);
}

const harness = {
  renderer,
  level,
  layer,
  pipeline,
  /** Move without reloading: harness.go(-0.5). */
  go(next: number): void {
    t = Math.min(1, Math.max(-1, next));
    render();
  },
  /** Shows this second of life at once, with the pointer at x, y or none: harness.life(12.5, 0.3, -0.2). */
  life(seconds: number, x?: number, y?: number): void {
    pipeline.life.frozen = seconds;
    place = x === undefined || y === undefined ? null : { x, y };
    pipeline.refresh(moment());
  },
};
declare global {
  interface Window { harness: typeof harness }
}
window.harness = harness;
addEventListener('resize', draw);
addEventListener('wheel', (event) => harness.go(t + event.deltaY * 0.0005), { passive: true });
draw();
if (query.get('live') === '1') {
  addEventListener('pointermove', (event) => { place = { x: (event.clientX / innerWidth) * 2 - 1, y: 1 - (event.clientY / innerHeight) * 2 }; });
  const run = (): void => {
    if (!queued) pipeline.refresh(moment());
    requestAnimationFrame(run);
  };
  requestAnimationFrame(run);
}
