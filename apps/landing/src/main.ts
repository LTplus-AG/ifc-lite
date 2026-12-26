/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { World } from './world/api.js';
import { STOPS } from './world/journey.js';
import { Address } from './ui/address.js';
import { Callout, spoken } from './ui/callout.js';
import { Coming } from './ui/coming.js';
import { setUpCopying } from './ui/copy.js';
import { get, isWorld, setWorld } from './ui/dom.js';
import { IndexSheet } from './ui/index-sheet.js';
import { setUpDemo } from './ui/parse-demo.js';
import type { Reading } from './ui/margin.js';
import { Patience } from './ui/patience.js';
import { elementOf, placeOf, type Place } from './ui/places.js';
import { resting } from './ui/resting.js';
import { Release } from './ui/release.js';
import { Ruler, ScaleBar } from './ui/ruler.js';
import { Sheets } from './ui/stops.js';
import { setUpTheme } from './ui/theme.js';
import { TitleBlock } from './ui/title-block.js';

/** So long without a picture and without news of one, and the visitor gets the plain document. */
const PATIENCE = 15_000;

setUpTheme();
setUpCopying();
// Paper shows all ten stills. Most of them wait until their sheet comes into view, which on paper never happens.
addEventListener('beforeprint', () => {
  for (const still of document.querySelectorAll<HTMLImageElement>('img[loading="lazy"]')) still.loading = 'eager';
});

const root = document.documentElement;
let address: Address | undefined;
const sheets = new Sheets(() => address?.changed());
let world: World | undefined;
const ownFile = setUpDemo(() => (isWorld() ? world : undefined));
const release = new Release();
/** Stops whose files did not come. */
const lost = new Set<number>();
/** The stop a key press is on its way to, so that three quick presses go three stops. */
let heading: number | undefined;
let patience: Patience | undefined;
let coming: Coming | undefined;

const index = new IndexSheet((covered) => {
  world?.setCovered(covered);
  // Nobody sees or hears it there. Its second begins again when the picture is back.
  coming?.end();
  patience?.hold('index', covered);
  if (!covered && isWorld()) address?.uncovered();
});

function plain(reason: string): void {
  if (!isWorld()) return;
  console.warn(`[page] showing the plain document: ${reason}`);
  setWorld('plain');
  patience?.end();
  coming?.end();
  // Or it goes on moving the page to where its picture would be.
  world?.dispose();
  world = undefined;
  sheets.release();
  index.drop();
  get('#track').removeAttribute('style');
  const place = placeOf(location.hash);
  (place ? elementOf(place) : root)?.scrollIntoView();
}

/** The visitor gets to a stop without its files. If a new release took them away, the page is loaded again right there. */
async function meet(stop: number): Promise<void> {
  lost.delete(stop);
  if (!(await release.replaced()) || !isWorld()) return;
  history.replaceState(null, '', sheets.addressOf(heading ?? world?.state.stop ?? stop));
  if (ownFile() || !release.renew()) plain('a new release has taken the place of this one');
}

function goTo(place: Place): void {
  if ('index' in place) {
    index.open(place.index);
    return;
  }
  index.close();
  if (place.depth) sheets.open(place.depth);
  void fly(place.stop);
}

async function fly(stop: number, way: 'near' | 'deeper' | 'back' = 'near'): Promise<void> {
  if (!world || !address) return;
  heading = stop;
  const arrived = await address.during(world.flyTo(stop, { way }));
  if (arrived && heading === stop) heading = undefined;
}

function travel(steps: number): void {
  if (!world) return;
  const from = heading ?? world.state.stop;
  void fly((from + steps + STOPS.length) % STOPS.length, steps > 0 ? 'deeper' : 'back');
}

function listen(): void {
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
    if (!link || !isWorld() || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (link.dataset.deeper !== undefined) {
      event.preventDefault();
      travel(1);
      return;
    }
    const place = placeOf(link.hash);
    if (!place) return;
    event.preventDefault();
    history.replaceState(null, '', link.hash);
    goTo(place);
  });
  addEventListener('hashchange', () => {
    const place = placeOf(location.hash);
    if (place && isWorld()) goTo(place);
  });
  addEventListener('keydown', (event) => {
    const steps = { PageDown: 1, PageUp: -1 }[event.key];
    if (!steps || !isWorld() || index.isOpen || event.defaultPrevented) return;
    event.preventDefault();
    travel(steps);
  });
  for (const type of ['wheel', 'touchstart', 'pointerdown']) {
    addEventListener(type, () => { heading = undefined; }, { passive: true });
  }
  // An open note scrolls by itself, and such a scroll does not bubble: caught on the way down.
  addEventListener('scroll', () => address?.scrolled(), { capture: true, passive: true });
  // The first for another tab, the second for another page: which of the two comes, and when, differs between browsers.
  document.addEventListener('visibilitychange', () => { if (document.hidden) address?.leave(); });
  addEventListener('pagehide', () => address?.leave());
  // Tabbing into the text of another sheet travels there.
  get('#track').addEventListener('focusin', (event) => {
    const section = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-stop]') : null;
    const stop = Number(section?.dataset.stop);
    if (section && isWorld() && world && stop !== world.state.stop) void fly(stop);
  });
}

async function open(): Promise<void> {
  const block = new TitleBlock(travel);
  coming = new Coming((mode) => block.waitsFor(mode), (mode) => block.say(mode), () => scrollY / innerHeight);
  const ruler = new Ruler();
  const bar = new ScaleBar();
  const callout = new Callout();
  const canvas = get<HTMLCanvasElement>('#world');
  const nameIt = get('#name-it');
  const place = placeOf(location.hash);
  const start = place && 'stop' in place ? place.stop : 0;
  const waiting = (patience = new Patience(PATIENCE, () => world?.state.progress ?? 0, () => plain('the picture took too long')));

  sheets.close();
  if (place && 'stop' in place && place.depth) sheets.open(place.depth);
  address = new Address({
    // The world moves before it has a picture to show, and tells `onFrame` nothing until then.
    stop: () => world?.state.stop ?? start,
    addressOf: (stop) => sheets.addressOf(stop),
    busy: () => !isWorld() || index.isOpen,
  });
  index.lift();
  // The instruments read true from the first second, before there is a picture.
  const read = (state: Reading): void => {
    block.frame(state);
    ruler.frame(state);
    bar.frame(state);
  };
  read(resting(start));

  const { createWorld } = await import('./world/index.js');
  if (!isWorld()) return;
  waiting.renew();
  const created = createWorld(canvas, {
    track: get('#track'),
    sections: sheets.sections,
    start,
    onFrame(state) {
      if (!world || !isWorld()) return;
      waiting.end();
      setWorld('live');
      read(state);
      block.drawnAs(state.mode);
      coming?.frame(state);
      sheets.frame(state);
      address?.at(state.stop);
      if (lost.has(state.stop)) void meet(state.stop);
    },
    onLost: (stop) => void lost.add(stop),
    onHover(fact, at) {
      callout.show(fact, at);
      // Read out when it was asked for with a key. A pointer passing over things stays silent.
      if (fact && document.activeElement === nameIt) get('#where').textContent = spoken(fact);
    },
    onFail(reason) {
      plain(reason);
    },
  });
  if (!isWorld()) return;
  world = created;
  block.connect(created);
  nameIt.addEventListener('click', () => created.inspect(true));
  nameIt.addEventListener('keydown', ({ key }) => { if (key === 'Escape') created.inspect(false); });
  listen();
  if (place && 'index' in place) index.open(place.index);
}

if (isWorld()) {
  open().catch(async (error: unknown) => {
    // A page restored from the browser's memory may ask for scripts of an earlier release.
    if ((await release.replaced()) && release.renew()) return;
    plain(error instanceof Error ? error.message : String(error));
  });
} else {
  const place = placeOf(location.hash);
  if (place) elementOf(place)?.scrollIntoView();
}

// The shell takes the picture's styles away again if it does not hear this, see index.html.
dispatchEvent(new Event('page-script'));
