/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What must hold for the large stills in every visit, whatever the visitor, the line and the card do:
 *
 * - At rest one is in memory at most, and never more than two. One that is still on screen for want of another picture
 *   comes on top of that, until there is one.
 * - One that was let go of is not given to the graphics card again, also where only what lies over the last picture is
 *   drawn anew.
 * - No file is asked for again while it is on its way, and no large one where the browser saves data.
 * - Whoever stays at a stop gets it, and it is freed with the page.
 * - The small still of a place whose level is not here is asked for at once, whatever else is on its way.
 *
 * SEED=17 for that visit alone, SEED=201 SEEDS=500 for five hundred others.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Texture } from 'three';
import { STOPS } from './journey.js';
import { wrap } from './route.js';
import { afterVisit, beforeVisit, driver } from './test/slow.js';
import { type Rules, type Visit, visits } from './test/visit.js';

const fileOf = (texture: Texture): string => String(Reflect.get(texture.image ?? {}, 'type') ?? '');
const isStill = (texture: unknown): texture is Texture => texture instanceof Texture && fileOf(texture).includes('/plate');
const isLarge = (file: string): boolean => !file.endsWith('-s.avif');

/** Stills that have been made and not freed. */
const held = new Set<Texture>();
const version = Object.getOwnPropertyDescriptor(Texture.prototype, 'needsUpdate');
Object.defineProperty(Texture.prototype, 'needsUpdate', { configurable: true, set(this: Texture, value: boolean) {
  if (isStill(this)) held.add(this);
  version?.set?.call(this, value);
} });
const free = Texture.prototype.dispose;
Texture.prototype.dispose = function dispose() {
  held.delete(this);
  free.call(this);
};

function rules(visit: Visit): Rules {
  const { engine, complain } = visit;
  held.clear();
  const coming = new Set<string>();
  const { fetch } = globalThis;
  globalThis.fetch = async (asked, init) => {
    const file = String(asked);
    if (coming.has(file)) complain(`${file} is asked for twice at a time`);
    if (visit.saving && isLarge(file)) complain(`${file} is asked for though data is saved`);
    coming.add(file);
    try {
      return await fetch(asked, init);
    } finally {
      coming.delete(file);
    }
  };
  const large = (): Texture[] => [...held].filter((texture) => isLarge(fileOf(texture)));
  /** What the last picture was made of. */
  let onScreen = new Set<Texture>();
  /** Since when the small still of the place is missing though nobody has asked for it. */
  let since: number | null = null;
  const missing = (): boolean => {
    const { plates, streamer } = Reflect.get(engine, 'parts');
    const near = wrap(Math.round((Reflect.get(engine, 'follow') as { value: number }).value));
    return !streamer.layer(near) && !plates.stills.has(plates.url(near, 'small'));
  };

  return {
    picture({ plates }) { onScreen = new Set(plates.map(({ texture }) => texture)); },
    drawn(scene) {
      scene.traverse((object) => {
        for (const { value } of Object.values(Reflect.get(Reflect.get(object, 'material') ?? {}, 'uniforms') ?? {}) as { value: unknown }[]) {
          if (isStill(value) && !held.has(value)) complain(`${fileOf(value)} is drawn after it was freed`);
        }
      });
    },
    look() {
      if (visit.lost || visit.closed) return;
      if (visit.covered || driver.now - visit.rough < 100 || !missing()) since = null;
      else if (driver.now - (since ??= driver.now) > 310) complain('nobody has asked for the small still of this place');
      const extra = large().filter((texture) => !onScreen.has(texture)).length;
      const flies = Reflect.get(engine, 'flight') !== null;
      const most = flies || visit.covered || driver.now - visit.rough < 100 ? 2 : 1;
      if (extra > most) complain(`${extra} large stills in memory beside the one on screen${flies ? '' : ', at rest'}`);
    },
    calm() {
      const { stop, quality, ready, resting, mode } = engine.state;
      // With reduced motion the picture stands at the stop also where the page is scrolled to a place beside it.
      const { value } = Reflect.get(engine, 'follow') as { value: number };
      const files = large().map(fileOf);
      if (files.length > 1) complain(`${files.join()} are left after a long rest`);
      if (Math.abs(value - Math.round(value)) > 0.05 || mode !== 'render' || !ready) return;
      if (quality === 'low' && !resting) complain(`${STOPS[stop].id} does not come to rest on its still, which is a small one here`);
      const wanted = !visit.saving && quality !== 'low';
      if (wanted && !(files[0]?.includes(`/${STOPS[stop].id}/`) && resting)) complain(`the large still of ${STOPS[stop].id} is not there after a long rest, but ${files.join() || 'none'}`);
    },
    over() { if (held.size) complain(`${held.size} stills are never freed`); },
  };
}

test('the rules for the large stills hold in every visit', async () => {
  const wrong = await visits(rules, () => { afterVisit(); beforeVisit(); });
  assert.deepEqual(wrong.slice(0, 40), [], `${wrong.length} faults`);
});
