/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Color, Group, Texture } from 'three';
import { Composer, type View } from './composer.js';
import type { Level } from './contract.js';
import { LevelScene } from './scene.js';

const layerWith = (fade: Level['fade']): LevelScene =>
  new LevelScene({ root: new Group(), look: { exposure: 1, background: new Color(0), ink: 'light' }, fade, update() {}, dispose() {} });

const still = new Texture();
const viewAt = (p: number): View => ({
  p, aspect: 1.6, orbit: { azimuth: 0, elevation: 0 }, nudge: { x: 0, y: 0 }, pointer: { x: 0, y: 0 }, time: 0, dt: 0, lap: 0,
  refine: 0, modeFrom: 'render', modeTo: 'render', wipe: 1,
});

/** How strongly the stills of both stops lie over the picture at p, when only these levels have loaded. */
function stills(p: number, loaded: Record<number, LevelScene>): Record<number, number> {
  const seen: Record<number, number> = {};
  const streamer = { layer: (k: number) => loaded[k] ?? null };
  const plates = { get: () => still, view: (k: number, _pose: unknown, _aspect: number, alpha: number) => { seen[k] = alpha; return null; } };
  new Composer(streamer, plates).compose(viewAt(p));
  return seen;
}

test('while neither level has loaded, one still lies whole under the other, so black never shows', () => {
  for (let f = 0.02; f < 1; f += 0.02) for (const k of [1, 2, 5]) assert.equal(stills(k + f, {})[k], 1, `p = ${k + f}`);
});

test('the still of a missing level is gone before the next stop, once the next level is there', () => {
  assert.equal(stills(5.2, { 6: layerWith({}) })[5], 1);
  assert.equal(stills(5.7, { 6: layerWith({}) })[5] ?? 0, 0);
});

test('it stays until a level that spreads out by itself has done so', () => {
  assert.equal(stills(1.7, { 2: layerWith({ veil: true }) })[1], 1);
  assert.equal(stills(1.9, { 2: layerWith({ veil: true }) })[1] ?? 0, 0);
});

test('a level that has loaded needs no still on the way', () => {
  assert.deepEqual(stills(5.5, { 5: layerWith({}), 6: layerWith({}) }), {});
});

test('until two levels can be joined, the nearer one is in the picture', () => {
  const [five, six] = [layerWith({}), layerWith({})];
  const streamer = { layer: (k: number) => ({ 5: five, 6: six })[k] ?? null };
  for (const [p, near] of [[5.45, five], [5.55, six]] as const) {
    const composer = new Composer(streamer, { get: () => null, view: () => null }, { shows: () => true, fails: () => false, canJoin: false });
    const { parent, child } = composer.compose(viewAt(p));
    assert.deepEqual([parent === near, child], [true, null], `p = ${p}`);
    assert.ok(composer.shown.length === 1 && composer.shown[0] === near);
  }
});

test('a level is missing from the picture only where it would be seen, and looking for it asks for no shaders', () => {
  const [one, two] = [layerWith({}), layerWith({})];
  const streamer = { layer: (k: number) => ({ 5: one, 6: two })[k] ?? null };
  const lacks = (failed: LevelScene, p: number): boolean => new Composer(streamer, { get: () => null, view: () => null }, {
    shows: () => { throw new Error('this puts shaders in the line'); }, fails: (layer, mode) => layer === failed && mode === 'mesh', canJoin: true,
  }).lacks(p, 'mesh');
  // The next level is loaded long before it opens over this one, and what is left of this one goes before the next stop.
  assert.deepEqual([4.5, 5, 5.2, 5.4, 5.8, 6, 6.5].map((p) => lacks(two, p)), [false, false, false, true, true, true, true]);
  assert.deepEqual([4.2, 4.5, 5, 5.5, 5.95, 6, 6.5].map((p) => lacks(one, p)), [true, true, true, true, false, false, false]);
});

/** Whether p counts as a picture when only these stills and levels are there. */
const pictured = (p: number, stills: number[], levels: number[] = []): boolean => {
  const streamer = { layer: (k: number) => (levels.includes(k) ? layerWith({}) : null) };
  const plates = { get: (k: number) => (stills.includes(k) ? still : null), view: () => null };
  return new Composer(streamer, plates).hasPicture(p);
};

test('the still of the next stop is no picture before it covers the screen', () => {
  assert.equal(pictured(0, [1]), false);
  assert.equal(pictured(0.02, [1]), false);
  assert.equal(pictured(0.6, [1]), false);
  assert.equal(pictured(0.8, [1]), true);
  assert.equal(pictured(9.8, [0]), true);
});

test('a level, or the still of the stop just passed, is a picture', () => {
  assert.equal(pictured(0.02, [0]), true);
  assert.equal(pictured(0.02, [], [0]), true);
  assert.equal(pictured(0.02, []), false);
});
