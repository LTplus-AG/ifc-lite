/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** From one way of drawing to another at a level that has no shaders for one of them, yet or ever: every picture shows it. */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { Mode } from './contract.js';
import type { Shot } from './shot.js';
import { testPage } from './test-page.js';
import { driver, Engine, pass, slow } from './test/slow.js';

const { Pipeline } = await import('./pipeline.js');
/** The second one's meshes need shaders of their own. */
const [FIRST, SECOND] = [1, 2];
const MODES: readonly Mode[] = ['render', 'drawing', 'mesh'];
const PAIRS = MODES.flatMap((from) => MODES.filter((to) => to !== from).map((to) => [from, to] as const));
const lines = (name: string, attributes: readonly string[]): boolean => name === 'MeshBasicMaterial' && !attributes.includes('uv');

interface Case {
  from: Mode;
  to: Mode;
  /** What never gets ready. */
  never: Parameters<typeof slow>[1];
  stills: boolean;
  /** How long the visitor is at the level before choosing. */
  after: number;
  /** Where the visitor chooses. One who does so at the first goes to the second in the middle of the change. */
  at: number;
}

/** Everything that was drawn from the choice on, and what was wrong with it. */
async function change({ from, to, never, stills, after, at }: Case) {
  const { canvas, renderer, frame } = testPage();
  if (!stills) globalThis.fetch = async () => new Response('', { status: 404 });
  const card = slow(renderer, never);
  let drawn = 0;
  let paper = false;
  const wrong = new Set<string>();
  const engine = new Engine(canvas, renderer, {
    start: FIRST, quality: 'high',
    onFrame: ({ ink }) => { if ((ink === 'dark') !== paper) wrong.add(`${ink} letters on ${paper ? 'paper' : 'a photograph'}`); },
  });
  const draw = Pipeline.prototype.render;
  const watched = mock.method(Pipeline.prototype, 'render', function render(this: InstanceType<typeof Pipeline>, shot: Shot, ...rest: [never]) {
    drawn += 1;
    const photograph = shot.plates.some(({ instead }) => instead === 1);
    const level = shot.parent.level.root.children.length > 0;
    if (!level && !photograph) wrong.add('nothing to see');
    paper = level && shot.modeTo === 'drawing';
    draw.call(this, shot, ...rest);
  });
  await pass(frame, 5000);
  engine.setMode(from);
  await pass(frame, 5000);
  if (at === SECOND) {
    engine.setPosition(SECOND);
    await pass(frame, after, undefined, 40);
  }
  drawn = 0;
  wrong.clear();
  engine.setMode(to);
  await pass(frame, 300);
  if (at === FIRST) engine.setPosition(SECOND);
  await pass(frame, 1700);
  const seen = { drawn, wrong: [...wrong], ways: [engine.state.mode, engine.state.shown] };
  assert.deepEqual(card.early, []);
  watched.mock.restore();
  engine.dispose();
  await pass(frame, 500);
  return seen;
}

test('all six changes show the level in every picture, with letters that can be read, whatever its lines are doing', async () => {
  for (const [from, to] of PAIRS) for (const stills of [true, false]) for (const at of [FIRST, SECOND]) for (const [lack, never, after] of [
    ['ready', () => false, 5000], ['pending', lines, 1000], ['failed', lines, 75_000],
  ] as const) {
    const { drawn, wrong, ways } = await change({ from, to, never, stills, after, at });
    const name = `${from} to ${to}, chosen at stop ${at}, lines ${lack}, ${stills ? 'with' : 'without'} stills`;
    assert.deepEqual(wrong, [], name);
    // Where the lines failed the photograph is back before anything is chosen, and the meshes do not come.
    const nothingNew = lack !== 'ready' && (to === 'mesh' || (lack === 'failed' && at === SECOND && to === 'render'));
    assert.ok(drawn > 0 || nothingNew, `${name}: no picture at all`);
    if (to !== 'mesh') assert.deepEqual(ways, [to, to], name);
  }
});

test('a drawing that is not ready, or never will be, leaves the photograph as it is', async () => {
  for (const from of ['render', 'mesh'] as const) for (const [never, takes] of [[() => false, 400], [(name: string) => name.includes('out vec4 surface;'), 100]] as const) {
    driver.takes = takes;
    const { wrong } = await change({ from, to: 'drawing', never, stills: true, after: 0, at: SECOND });
    assert.deepEqual(wrong, [], `${from}, a shader takes ${takes}`);
  }
});

test('a change begins with a wipe where the level can be drawn both ways, and is there at once where it cannot', async () => {
  for (const [never, wipes] of [[() => false, true], [lines, false]] as const) {
    const wiping = new Set<number>();
    const draw = Pipeline.prototype.render;
    const { canvas, renderer, frame } = testPage();
    slow(renderer, never);
    const engine = new Engine(canvas, renderer, { start: FIRST, quality: 'high' });
    await pass(frame, 5000);
    engine.setMode('mesh');
    await pass(frame, 3000);
    engine.setPosition(SECOND);
    await pass(frame, 9000);
    const watched = mock.method(Pipeline.prototype, 'render', function render(this: InstanceType<typeof Pipeline>, shot: Shot, ...rest: [never]) {
      if (shot.wipe < 1) wiping.add(shot.wipe);
      draw.call(this, shot, ...rest);
    });
    engine.setMode('drawing');
    await pass(frame, 2000);
    assert.equal(wiping.size > 20, wipes, `${wiping.size} pictures of a wipe`);
    watched.mock.restore();
    engine.dispose();
    await pass(frame, 500);
  }
});
