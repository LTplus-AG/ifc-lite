/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The whole journey on a bare page: level.html?level=all&p=4.3&mode=render. `window.world` is the public API. */
import type { WorldState } from './world/api.js';
import type { Mode, Quality } from './world/contract.js';
import { createWorld, STOPS, type World } from './world/index.js';
import { loadPlaceholder } from './world/placeholder.js';
import { registry } from './world/registry.js';

declare global {
  interface Window {
    world?: World;
    /** Milliseconds between the last few hundred drawn frames, for judging smoothness. */
    frameTimes: number[];
  }
}

export function flyJourney(canvas: HTMLCanvasElement, note: HTMLElement, query: URLSearchParams): void {
  document.documentElement.style.cssText = document.body.style.cssText = 'overflow: auto; height: auto';
  canvas.style.cssText = 'position: fixed; inset: 0';
  note.style.zIndex = '2';
  const track = document.createElement('main');
  track.style.position = 'relative';
  const sections = STOPS.map((stop) => {
    const section = document.createElement('section');
    section.style.pointerEvents = 'none';
    section.innerHTML = `<h2 style="position:sticky;top:70vh;margin:0 0 0 6vw;font:800 4vw/1 sans-serif;color:#fcfcfa;mix-blend-mode:difference">${stop.id}</h2>`;
    track.append(section);
    return section;
  });
  document.body.append(track);
  window.frameTimes = [];
  let last = 0;
  const show = (s: Readonly<WorldState>): void => {
    const now = performance.now();
    if (last) window.frameTimes.push(now - last);
    if (window.frameTimes.length > 600) window.frameTimes.shift();
    last = now;
    note.hidden = query.get('note') === '0';
    note.textContent = `p ${s.p.toFixed(3)}  lap ${s.lap}  ${STOPS[s.stop].id}${s.ready ? '' : ' (stand-in)'}  1:${s.scaleDenominator.toPrecision(3)}  lum ${s.luminance.toFixed(2)}  ${s.ink}  ${s.quality}${s.resting ? '  resting on plate' : ''}`;
    document.documentElement.dataset.ready = 'true';
  };
  registry.greybox = query.has('grey');
  // Builders see a greybox where a level is broken. stills=1 shows what a visitor gets instead.
  if (!query.has('stills')) registry.standIn = loadPlaceholder;
  const quality = (query.get('quality') as Quality | null) ?? undefined;
  const world = createWorld(canvas, {
    track,
    sections,
    quality,
    start: Number(query.get('p') ?? 0),
    onFrame: show,
    onHover: (fact) => { canvas.title = fact ? `${fact.type} ${fact.name}` : ''; },
    onFail: (reason) => { note.textContent = reason; },
  });
  const mode = query.get('mode') as Mode | null;
  if (mode) world.setMode(mode);
  window.world = world;
}
