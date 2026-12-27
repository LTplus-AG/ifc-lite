/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A browser that cannot be asked whether a shader is ready, as Firefox: the page stands still for each, but never for many. */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, WebGLRenderTarget } from 'three';
import { build, suit } from './building.js';
import { testPage } from './test-page.js';
import { drew, driver, Engine, pass, slow } from './test/slow.js';

test('shaders are built one after another there too, with a breath in between, and each is used once before it is needed', async () => {
  // An Apple card is handed four at once, but not where the page would stand still for all four.
  for (const [mute, gpu] of [[false, ''], [true, ''], [true, 'Apple GPU']] as const) {
    Object.assign(driver, { mute, takes: 90, now: 1000 });
    const { renderer, frame } = testPage();
    const card = slow(renderer);
    suit(renderer, gpu);
    const news = mock.fn();
    const at: number[] = [];
    const things = Array.from({ length: 8 }, (_, i) => new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: `${i}` })));
    let done = 0;
    void build(renderer, new Scene().add(...things), new PerspectiveCamera(), new WebGLRenderTarget(4, 4), { rank: () => 0, onBuilt: news }).then(() => { done = driver.now; });
    await pass(frame, 3000, () => { if (at.length < card.handed.length) at.push(driver.now); }, 5);
    assert.deepEqual([card.handed.length, Math.max(...card.together), news.mock.callCount()], [8, 1, 8], `mute: ${mute}, ${gpu}`);
    const least = Math.min(...at.slice(1).map((time, i) => time - at[i]));
    assert.ok(least >= 130, `${least} milliseconds from one to the next, mute: ${mute}, ${gpu}`);
    assert.ok(done > 0);
  }
});

test('nothing is drawn there with a shader that is not ready, for all that wait would come at once', async () => {
  driver.mute = true;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 6000);
  engine.setMode('mesh');
  await pass(frame, 3000);
  engine.setPosition(5);
  await pass(frame, 6000);
  assert.deepEqual([engine.state.shown, engine.state.ready, card.early], ['mesh', true, []]);
  assert.ok(drew(card.drawn, 'out vec4 surface;'));
  engine.dispose();
});

test('whether the browser can be asked is asked anew when the graphics card comes back', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 5000);
  canvas.dispatchEvent(new Event('webglcontextlost'));
  card.forget();
  driver.mute = true;
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  await pass(frame, 6000);
  assert.deepEqual([engine.state.ready, card.early], [true, []]);
  engine.dispose();
});

test('where the card comes back at once without being able to be asked, the hands that were at work do not all go on', async () => {
  // In each part of the breath after a shader: all four of an Apple card wait there, and the new limit is one.
  for (const after of [0, 10, 20, 30]) {
    Object.assign(driver, { mute: false, takes: 90, sideBySide: true, now: 1000 });
    const { renderer, frame } = testPage();
    const card = slow(renderer);
    suit(renderer, 'Apple GPU');
    const things = Array.from({ length: 12 }, (_, i) => new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: `${i}` })));
    void build(renderer, new Scene().add(...things), new PerspectiveCamera(), new WebGLRenderTarget(4, 4), { rank: () => 0 });
    await pass(frame, 100 + after, undefined, 5);
    assert.equal(card.handed.length, 4);
    driver.mute = true;
    const at: number[] = [];
    // The page stands still for each: the clock goes on inside.
    await pass(frame, 3000, () => { while (at.length < card.handed.length - 4) at.push(driver.now); }, 5);
    assert.equal(at.length, 8);
    const least = Math.min(...at.slice(1).map((time, i) => time - at[i]));
    assert.ok(least >= 40, `${least} milliseconds from one to the next, back after ${after}`);
  }
});
