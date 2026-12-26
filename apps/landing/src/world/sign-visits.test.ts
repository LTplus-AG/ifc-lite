/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What must hold for the words "Model loading" in every visit, whatever the visitor, the line and the card do:
 *
 * - They are there exactly when the visitor has stood still for a second, also since the last click, and the picture is
 *   not the nearest level as it was chosen, though it can be had: never sooner, never in flight or under the index, and
 *   not longer than half a second after the level is there. Never for a way of drawing that is not chosen any more.
 * - They stay for half a second at least. Only another choice, a flight, another sheet, the index and the end of the page
 *   take them away at once.
 * - What is read out never says something else than what is written, and is read out where it can be heard.
 * - After a long rest they are gone, whatever failed.
 * - The letters are dark where the paper of a drawing covers most of the last picture that was drawn, else light.
 *
 * What is on screen is read off the pictures themselves, not off what the engine says about them.
 * SEED=17 for that visit alone, SEED=201 SEEDS=500 for five hundred others.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Coming } from '../ui/coming.js';
import type { Mode } from './contract.js';
import { STOPS } from './journey.js';
import type { Modes } from './modes.js';
import type { Parts } from './parts.js';
import { ScrollMap } from './scroll-map.js';
import type { Shot } from './shot.js';
import { testPage } from './test-page.js';
import { afterVisit, beforeVisit, driver, FADES } from './test/slow.js';
import { FRAME, type Rules, type Visit, visits } from './test/visit.js';

// It looks for the page as soon as it is there.
testPage();
const { TitleBlock } = await import('../ui/title-block.js');
/** Milliseconds, as the page promises them: standing still before the words come, and how long they stay at least. */
const [AFTER, LEAST] = [1000, 500];
/** Moving less than this, in stops, is what the last bit onto a stop may do within a second. */
const STEP = 0.04;
/** The same for the page itself, in screens. */
const SCROLL = 0.05;

interface Moment { at: number; stop: number; t: number; scroll: number; mode: Mode; flies: boolean; there: boolean }

function rules(visit: Visit): Rules {
  const { engine, complain } = visit;
  const elements = new Map<string, { textContent: string }>();
  const element = (selector: string): { textContent: string } => {
    if (!elements.has(selector)) elements.set(selector, Object.assign(new EventTarget(), { textContent: '' }));
    return elements.get(selector) as { textContent: string };
  };
  Object.assign(document, { querySelector: element, querySelectorAll: () => [] });
  const block = new TitleBlock(() => undefined);
  const inside = <T>(name: string): T => Reflect.get(engine, name) as T;
  const chosen = (): Mode => inside<Modes>('modes').chosen;
  const flies = (): boolean => inside<object | null>('flight') !== null;

  let picture: { stop: number; levels: string[]; mode: Mode; still: number } | null = null;
  let sign: Mode | null = null;
  /** When and where they came up, and since when another way of drawing is chosen. */
  let [came, sheet, other] = [0, -1, Infinity];
  /** The page itself takes them away. */
  let ends = false;
  const past: Moment[] = [];
  /** Since when the reason for the words is there, and since when it is gone. */
  let [opened, lacking, content] = [Infinity, Infinity, -Infinity];
  /** When there last was a frame. A machine that is always slow has one every 300 milliseconds. */
  let looked = 0;
  /** Another way of drawing was chosen last, though it may have been taken back before the next frame. */
  let clicked = -Infinity;
  const { setMode, setPosition, flyTo } = engine;
  engine.setMode = (mode) => {
    if (mode !== chosen()) [clicked, lacking] = [driver.now, Infinity];
    setMode.call(engine, mode);
  };
  engine.setPosition = (p) => {
    lacking = Infinity;
    setPosition.call(engine, p);
  };
  // A flight may be over again before the next frame, by a key. The second begins anew all the same.
  engine.flyTo = (...to) => {
    lacking = Infinity;
    return flyTo.apply(engine, to);
  };

  const { lap } = new ScrollMap(innerHeight);
  /** How far the page has been scrolled since it stood here. Whole laps the page takes back by itself. */
  const screens = (from: number): number => {
    const away = Math.abs(scrollY - from) % lap;
    return Math.min(away, lap - away) / innerHeight;
  };

  const fits = (what: string, mode: Mode): void => {
    if (visit.closed || visit.covered) complain(`${what} ${visit.closed ? 'on a closed page' : 'under the index'}`);
    if (mode !== chosen()) complain(`${what} for ${mode}, and ${chosen()} is chosen`);
    if (flies()) complain(`${what} in flight`);
  };
  const coming = new Coming((mode) => {
    if (mode) fits('the sign comes up', mode);
    const { stop, t } = engine.state;
    const early = (then: Moment): boolean => then.at > driver.now - AFTER + 2 * FRAME && (then.flies || then.there || then.mode !== mode || then.stop !== stop || Math.abs(then.t - t) >= STEP || screens(then.scroll) >= SCROLL);
    if (mode && !sign && (driver.now - clicked < AFTER || past.some(early))) complain(`the sign for ${mode} comes too early`);
    if (mode && !sign) [came, sheet] = [driver.now, stop];
    if (!mode && !ends && !flies() && stop === sheet && sign === chosen() && driver.now - came < LEAST) complain(`the sign for ${sign} goes after ${driver.now - came} milliseconds`);
    sign = mode;
    block.waitsFor(mode);
  }, (mode) => {
    fits('something is read out', mode);
    block.say(mode);
  });

  const end = (): void => {
    ends = true;
    coming.end();
    ends = false;
  };

  return {
    picture({ parent, child, plates, modeTo }) {
      const nameOf = (layer: Shot['parent']): string => Reflect.get(layer.level.root.children[0] ?? {}, 'material')?.name ?? '';
      const levels = [parent, ...(child ? [child] : [])].map(nameOf).filter(Boolean);
      picture = { stop: engine.state.stop, levels, mode: modeTo, still: Math.max(0, ...plates.map(({ instead }) => instead)) };
    },
    told(state) {
      opened = Math.min(opened, driver.now);
      if (visit.covered) complain('the page is told something under the index');
      coming.frame(state);
      block.frame({ ...state, scaleDenominator: 0 });
      // The page puts a still of its own on an empty canvas.
      const paper = picture !== null && picture.mode === 'drawing' && picture.levels.length > 0 && picture.still < 0.5;
      if ((state.ink === 'dark') !== paper || (state.shown === 'drawing') !== paper) complain(`${state.ink} letters, told of ${state.shown}, on ${paper ? 'paper' : 'a photograph'}`);
    },
    covers() {
      end();
      // Its second begins again.
      lacking = Infinity;
    },
    emptied() { picture = null; },
    look() {
      const { stop, t } = engine.state;
      const mode = chosen();
      // While the page is held up nothing can be seen of what happens to it: a card that comes back, a picture that breaks.
      if (driver.now - looked > 310) lacking = Infinity;
      looked = driver.now;
      other = sign && sign !== mode ? Math.min(other, driver.now) : Infinity;
      const { id } = STOPS[stop];
      const { streamer } = inside<Parts>('parts');
      const drawn = picture?.stop === stop && picture.levels.includes(id) && picture.mode === mode;
      // The level is there, but the photograph of the one beside it covers more of the picture.
      const covers = drawn && mode !== 'render' && picture !== null && picture.still >= 0.5;
      const beside = stop + (t < 0 ? -1 : 1);
      const there = drawn && (!covers || streamer.isLost(beside));
      // It is loaded and stays away for ever. When the page finds that out is its own affair: see `calm`.
      const never = covers && visit.joins === 'never' && streamer.layer(beside) !== null;
      // Before a level fades in the picture is right without it, and does not tell whether it is ready.
      const unseen = t < (FADES[id]?.fade?.in?.[0] ?? -0.7) && picture?.mode === mode;
      const lacks = (streamer.isLost(stop) && !covers) || there ? false : unseen || never ? null : true;
      const last = past.at(-1);
      // Without a card, or where a picture breaks, the page hears of nothing.
      if (!visit.lost && inside<{ row: number }>('faults').row === 0) past.push({ at: driver.now, stop, t, scroll: scrollY, mode, flies: flies(), there });
      if (past.length > 100) past.shift();
      const moved = !last || last.stop !== stop || Math.abs(last.t - t) > 1e-6 || last.scroll !== scrollY || last.mode !== mode;
      const still = !flies() && !moved && !visit.covered && !visit.hidden && !visit.lost && opened < driver.now;
      lacking = lacks && still ? Math.min(lacking, driver.now) : Infinity;
      const another = last?.stop !== stop || last.mode !== mode;
      content = lacks !== false || visit.lost ? Infinity : another ? driver.now : Math.min(content, driver.now);
      // The world itself leaves out pictures where they take long.
      if (inside<number>('queued') < 0) visit.rough = driver.now;
      const slack = driver.now - visit.rough < 4000 ? 700 : 3 * FRAME;
      if (!sign && driver.now - lacking > AFTER + slack) complain(`nothing says that ${mode} of ${id} is still to come`);
      if (sign && driver.now - content > LEAST + slack) complain(`the sign for ${sign} stays though it is there`);
      if (sign && flies()) complain('the sign is there in flight');
      if (sign && driver.now - other > FRAME) complain(`the sign for ${sign} stays though ${mode} is chosen`);
      if (sign && visit.covered) complain('the sign is there under the index');
      const [seen, heard] = [element('#wait').textContent, element('#where').textContent];
      if (heard.endsWith('loading') && heard !== seen) complain(`"${heard}" is read out and "${seen}" is written`);
    },
    calm() { if (sign) complain(`the sign for ${sign} stays for ever, at ${engine.state.p.toFixed(2)}`); },
    closes: end,
  };
}

test('the rules for the sign hold in every visit', async () => {
  const wrong = await visits(rules, () => { afterVisit(); beforeVisit(); });
  assert.deepEqual(wrong.slice(0, 40), [], `${wrong.length} faults`);
});
