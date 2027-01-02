/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** The whole engine on a card that takes its time: nothing may be drawn with a shader that is not ready. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, Camera, Mesh, MeshBasicMaterial } from 'three';
import { isBusy, isIdle } from './building.js';
import { STOPS } from './journey.js';
import { Ready } from './ready.js';
import { testPage } from './test-page.js';
import { appleCard, drew, driver, Engine, FILES, pass, slow } from './test/slow.js';

test('from the start through two levels and all modes nothing is drawn before its shader is ready', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high' });
  await pass(frame, 6000);
  assert.ok(card.drawn.has('site'), 'there never was a picture, so this shows nothing');
  void engine.flyTo(1, { seconds: 3 });
  await pass(frame, 6000);
  assert.ok(card.drawn.has('city') && drew(card.drawn, 'parentDepth'), 'the two levels were never in one picture');
  for (const part of ['life of city', 'sceneDiffuse', 'exposureBefore']) assert.ok(drew(card.drawn, part), `${part} was never drawn, so this shows nothing about it`);
  engine.setMode('mesh');
  assert.equal(engine.state.stop, 1);
  await pass(frame, 4000);
  engine.setMode('drawing');
  await pass(frame, 4000);
  assert.equal(engine.state.shown, 'drawing');
  let frames = 0;
  await pass(() => { if (frame()) frames += 1; }, 1000);
  assert.equal(frames, 0, 'the hidden life of the photograph must not keep a settled drawing awake');
  card.drawn.clear();
  engine.setMode('render');
  await pass(frame, 2000);
  assert.ok(card.drawn.has('life of city'), 'the animation returns with the photograph');
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('another way of drawing starts when it can be drawn: the level never leaves the picture', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 6000);
  let without = 0;
  let traced = 0;
  const each = (): void => {
    if (drew(card.drawn, 'out vec4 surface;')) {
      traced += 1;
      if (!card.drawn.has('city')) without += 1;
    }
    card.drawn.clear();
  };
  each();
  engine.setMode('mesh');
  await pass(frame, 4000, each);
  assert.equal(engine.state.mode, 'mesh');
  assert.ok(traced > 10);
  assert.equal(without, 0);
  // On to a level that has never been drawn like this.
  void engine.flyTo(2, { seconds: 0.5 });
  await pass(frame, 4000);
  assert.ok(card.drawn.has(STOPS[2].id));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('what the picture lacks now is built before the next levels', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  for (let i = 0; i < 200 && !card.drawn.has('city'); i += 1) await pass(frame, 20);
  engine.setMode('drawing');
  await pass(frame, 9000);
  const place = (word: string): number => card.handed.findIndex((name) => name.includes(word));
  const next = place(STOPS[2].id);
  assert.ok(next > 0);
  for (const part of ['focusAt', 'out vec4 surface;']) assert.ok(place(part) > 0 && place(part) < next, `${part.slice(0, 30)} came at ${place(part)}, the next level at ${next}`);
  engine.dispose();
});

test('while a slow card builds the shaders of the first picture, the page hears that it goes on', async () => {
  driver.takes = 3000;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  const heard: number[] = [];
  for (let i = 0; i < 2000 && !card.drawn.has('city'); i += 1) await pass(frame, 20, () => { if (engine.state.progress !== heard.at(-1)) heard.push(engine.state.progress); });
  assert.ok(card.drawn.has('city'));
  assert.ok(heard.length >= card.handed.indexOf('more of city') + 1, `${heard.length} times news of ${card.handed.length} shaders`);
  assert.deepEqual(heard, [...heard].sort((a, b) => a - b));
  engine.dispose();
});

test('a jump while all is new: the levels left behind get no more shaders, the goal is next', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const names = STOPS.map(({ id }) => id);
  // While the goal's own files are on their way the line has time, and still nothing is built for a place left behind.
  FILES.set(names[6], 4000);
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high' });
  await pass(frame, 300);
  engine.setPosition(6);
  await pass(frame, 12_000);
  assert.ok(card.drawn.has(names[6]));
  assert.ok(!card.handed.includes(names[1]) && !card.handed.includes(names[2]), card.handed.map((name) => name.slice(0, 20)).join());
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('a level that is left while one of its shaders is built gets no other', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  FILES.set(STOPS[6].id, 9000);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  for (let i = 0; i < 200 && !card.handed.includes('city'); i += 1) await pass(frame, 20);
  assert.equal(card.handed.at(-1), 'city');
  engine.setPosition(6);
  frame();
  // No picture for a while: the line goes on before the level can be freed.
  await pass(() => undefined, 5000);
  await pass(frame, 3000);
  assert.ok(!card.handed.includes('more of city'));
  engine.setPosition(1);
  await pass(frame, 5000);
  assert.ok(card.drawn.has('more of city'));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('after a lost card, and with reduced motion, it is the same', async () => {
  for (const reducedMotion of [false, true]) {
    const { canvas, renderer, frame } = testPage();
    const card = slow(renderer);
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', reducedMotion });
    await pass(frame, 700);
    canvas.dispatchEvent(new Event('webglcontextlost'));
    card.forget();
    card.drawn.clear();
    card.handed.length = 0;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    await pass(frame, 8000);
    assert.ok(card.drawn.has('city'), 'no picture came back');
    const again = card.handed.filter((name) => name.includes('parentDepth')).length;
    assert.equal(again, 1, 'shaders of the lost pictures were built as well');
    engine.setPosition(2);
    await pass(frame, 6000);
    assert.ok(card.drawn.has(STOPS[2].id));
    assert.deepEqual(card.early, [], `reduced motion: ${reducedMotion}`);
    engine.dispose();
  }
});

test('a level whose shader never gets ready keeps its still, and the way goes on past it', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name === 'city');
  const lost: number[] = [];
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high', onLost: (stop) => lost.push(stop) });
  await pass(frame, 5000);
  engine.setPosition(1);
  await pass(frame, 75_000);
  assert.deepEqual(lost, [1]);
  engine.setPosition(2);
  await pass(frame, 14_000);
  assert.ok(card.drawn.has(STOPS[2].id), 'the line stands still');
  assert.ok(!card.drawn.has('city'));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('without the pass that joins two levels the way goes on with one at a time', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name.includes('parentDepth'));
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high' });
  await pass(frame, 25_000);
  void engine.flyTo(1, { seconds: 3 });
  await pass(frame, 6000);
  assert.ok(card.drawn.has('city'));
  assert.ok(!drew(card.drawn, 'parentDepth'));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('a glow whose shader never gets ready stays away for good, and the picture is there without it', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name.includes('uniform bool first'));
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 66_000);
  card.drawn.clear();
  engine.setPosition(2);
  await pass(frame, 6000);
  assert.ok(card.drawn.has(STOPS[2].id));
  assert.ok(!drew(card.drawn, 'uniform bool first'));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('when what every picture needs never gets ready, the page is told after a minute', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name.includes('plateFeather'));
  const told: string[] = [];
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high', onFail: (reason) => told.push(reason) });
  await pass(frame, 58_000);
  assert.deepEqual(told, []);
  await pass(frame, 5000);
  assert.equal(told.length, 1);
  assert.match(told[0], /cannot be drawn/);
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('while shaders are built a slow pace costs no pixels; later on it does', async () => {
  const { canvas, renderer, frame } = testPage();
  slow(renderer);
  const widths: number[] = [];
  Object.assign(renderer, { setSize: (width: number) => { widths.push(width); } });
  const engine = new Engine(canvas, renderer, { start: 0 });
  let building = 0;
  const each = (): void => { if (isBusy(renderer, driver.now)) building += 1; };
  for (const goal of [1, 2, 3]) {
    void engine.flyTo(goal, { seconds: 1.4 });
    await pass(frame, 1400, each, 40);
  }
  assert.ok(building > 90, `built in ${building} of 105 pictures only, so this shows nothing`);
  assert.deepEqual(widths, [900]);
  await pass(frame, 6000);
  for (const goal of [2, 3, 2, 3]) {
    void engine.flyTo(goal, { seconds: 2 });
    await pass(frame, 2000, undefined, 40);
  }
  assert.ok(Math.min(...widths) < 900, 'the pace never counts');
  engine.dispose();
});

test('a card too slow for its pixels gets fewer, also when the visitor goes from one new level to the next', async () => {
  for (const rest of [2500, 4000]) {
    driver.takes = 600;
    const { canvas, renderer, frame } = testPage();
    slow(renderer);
    let smaller = 0;
    const begun = driver.now;
    Object.assign(renderer, { setSize: (width: number) => { if (width < 900) smaller ||= driver.now - begun; } });
    const engine = new Engine(canvas, renderer, { start: 0 });
    let [building, all] = [0, 0];
    for (let goal = 1; goal < 10 && !smaller; goal += 1) {
      void engine.flyTo(goal, { seconds: 2 });
      await pass(frame, rest, () => {
        all += 1;
        if (!isIdle(renderer)) building += 1;
      }, 100);
    }
    assert.ok(building > all * 0.6, `built in ${building} of ${all} pictures only, so this shows nothing`);
    assert.ok(smaller > 0 && smaller < 9000, `a stop every ${rest}: smaller after ${smaller} milliseconds`);
    engine.dispose();
    await pass(frame, 2000);
  }
});

test('every new shader is used once out of sight before it is needed, and those of a level each in a picture of its own', async () => {
  // Both shaders of the level are ready at the same time.
  driver.sideBySide = true;
  const { canvas, renderer, frame } = appleCard();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  const missing = new Set<string>();
  await pass(frame, 6000, () => {
    for (const name of card.drawn) if (!card.firsts.some((first) => first.name === name)) missing.add(name.slice(0, 200));
  }, 80);
  assert.ok(card.drawn.has('city') && card.drawn.has('life of city'));
  // The last step goes to the canvas itself, which has no such rehearsal.
  assert.deepEqual([...missing].filter((name) => !name.includes('SMAANeighborhoodBlendingPS')), []);
  const level = card.firsts.filter(({ name }) => ['city', 'more of city'].includes(name));
  assert.equal(level.length, 2);
  assert.notEqual(level[0].at, level[1].at, 'both in one picture');
  assert.deepEqual(level.map(({ samples }) => samples), [4, 4], 'not the kind of target a level is drawn into');
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('a rehearsal that goes wrong does no harm: every part of the picture is there, and no level comes too early', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const draw = renderer.render.bind(renderer);
  let broken = 0;
  renderer.render = (scene, camera) => {
    draw(scene, camera);
    if (renderer.getRenderTarget()?.width !== 8) return;
    broken += 1;
    throw new Error('no picture');
  };
  const failed: string[] = [];
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onFail: (reason) => failed.push(reason), onLost: (stop) => failed.push(`level ${stop}`) });
  await pass(frame, 9000);
  assert.ok(broken > 10);
  assert.deepEqual(failed, []);
  for (const part of ['city', 'life of city', 'plateFeather', 'uniform bool first', 'exposureBefore']) assert.ok(drew(card.drawn, part), `${part} is missing`);
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('shaders the card knows already cost a level no picture', async () => {
  driver.takes = 5;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 3000);
  const level = card.firsts.filter(({ name }) => ['city', 'more of city'].includes(name));
  assert.equal(level.length, 2);
  assert.equal(level[0].at, level[1].at);
  engine.dispose();
});

test('the textures of a level go to the card while its shaders are built', async () => {
  driver.takes = 500;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const sent: { at: number; handed: number }[] = [];
  Object.assign(renderer, { initTexture: () => { sent.push({ at: driver.now, handed: card.handed.indexOf('more of city') }); } });
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 9000);
  assert.ok(card.drawn.has('city'));
  assert.ok(sent.length > 0);
  assert.equal(sent[0].handed, -1, 'they waited for the shaders');
  engine.dispose();
});

test('on an Apple card four are built at once, and the levels are there sooner', async () => {
  driver.sideBySide = true;
  const there: number[] = [];
  for (const most of [1, 4]) {
    const { canvas, renderer, frame } = most > 1 ? appleCard() : testPage();
    const card = slow(renderer);
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
    const begun = driver.now;
    while (!card.drawn.has('city') && driver.now < begun + 9000) await pass(frame, 20);
    assert.ok(card.drawn.has('city'), `with ${most} at once the level never came`);
    there.push(driver.now - begun);
    await pass(frame, 5000);
    assert.equal(Math.max(...card.together), most);
    assert.deepEqual(card.early, []);
    engine.dispose();
    await pass(frame, 1000);
  }
  assert.ok(there[1] < there[0] * 0.6, `the level was there after ${there.join(' and ')} milliseconds`);
});

test('a shader that is ready wakes the page, also when nothing on it moves', async () => {
  driver.takes = 2000;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', reducedMotion: true });
  const next = STOPS[2].id;
  for (let i = 0; i < 5000 && !card.firsts.some(({ name }) => name === `more of ${next}`); i += 1) await pass(frame, 20);
  const at = (name: string): number => card.firsts.find((first) => first.name === name)?.at ?? Number.NaN;
  assert.ok(at(`more of ${next}`) - at(next) > 1500, `one first drawn at ${at(next)}, the other at ${at(`more of ${next}`)}: it waited for both`);
  engine.dispose();
});

test('a part whose shaders the card knows already wakes the page as well, though nothing new was built', async () => {
  driver.takes = 5;
  const { renderer, frame } = testPage();
  const card = slow(renderer);
  const seen: boolean[] = [];
  const part = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  const can = new Ready(renderer, () => { seen.push(can.has(part, 0, () => undefined)); });
  assert.equal(can.has(part, 0, (stand) => stand.render(part, new Camera())), false);
  await pass(frame, 200);
  assert.equal(card.firsts.length, 0, 'it was new to the card, so this shows nothing');
  assert.deepEqual(seen, [true], 'a page at rest never gets to draw it');
  can.dispose();
});
