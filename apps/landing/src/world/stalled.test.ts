/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A shader that never gets ready is waited for once, however many things are drawn with it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, WebGLRenderTarget } from 'three';
import { build, isBuilding, isIdle, LONGEST, PATIENCE } from './building.js';
import { testPage } from './test-page.js';
import { driver, pass, slow } from './test/slow.js';

const stuck = (): MeshBasicMaterial => new MeshBasicMaterial({ name: 'stuck' });
const level = (...materials: MeshBasicMaterial[]): Scene => new Scene().add(...materials.map((material) => new Mesh(new BoxGeometry(), material)));

/** A line in which some shaders never get ready, and what became of all that was asked of it, and when. */
function line(never = (name: string, _: readonly string[]): boolean => name === 'stuck') {
  const { renderer, frame } = testPage();
  const card = slow(renderer, never);
  const begun = driver.now;
  const over: Record<string, { how: string; at: number }> = {};
  const ask = (name: string, scene: Scene, rank = 0): void => {
    build(renderer, scene, new PerspectiveCamera(), new WebGLRenderTarget(4, 4), { rank: () => rank })
      .then(() => 'done', (error: Error) => error.name)
      .then((how) => { over[name] = { how, at: driver.now - begun }; });
  };
  return { renderer, frame, card, ask, over };
}
const about = (at: number, wanted: number): void => assert.ok(at >= wanted - 100 && at < wanted + 1500, `after ${at} milliseconds, not ${wanted}`);

test('five things drawn with one shader that never gets ready hold the others up for ten seconds, not for fifty', async () => {
  const { renderer, frame, card, ask, over } = line();
  const material = stuck();
  const ground = level(material, material, material, material, material);
  ask('ground', ground);
  ask('next', level(new MeshBasicMaterial({ name: 'next' })), 1);
  await pass(frame, PATIENCE - 100);
  assert.deepEqual(card.handed, ['stuck']);
  await pass(frame, LONGEST);
  assert.deepEqual(Object.values(over).map(({ how }) => how), ['done', 'GivenUp']);
  about(over.next.at, PATIENCE);
  about(over.ground.at, LONGEST);
  assert.equal(isBuilding(renderer, ground), false);
  assert.equal(isIdle(renderer), true);
});

test('the time of a shader goes on for whoever needs it later, and is not begun again', async () => {
  const { frame, ask, over } = line();
  const material = stuck();
  ask('first', level(material));
  await pass(frame, 30_000);
  ask('second', level(material, new MeshBasicMaterial({ name: 'more of the second' })));
  ask('other', level(new MeshBasicMaterial({ name: 'other' })), 1);
  await pass(frame, 1000);
  about(over.other.at, 30_000);
  await pass(frame, 40_000);
  assert.deepEqual([over.first.how, over.second.how], ['GivenUp', 'GivenUp']);
  about(over.first.at, LONGEST);
  about(over.second.at, LONGEST);
  // It has had its time: whoever comes now hears so at once.
  ask('third', level(material));
  await pass(frame, 100);
  assert.equal(over.third.how, 'GivenUp');
});

test('two shaders of one material are two: one that hangs keeps nothing back that is drawn with the other', async () => {
  const { frame, ask, over } = line((_, attributes) => !attributes.includes('uv'));
  const material = new MeshBasicMaterial({ name: 'lines' });
  const [bare, whole] = [level(material), level(material)];
  for (const child of bare.children) if (child instanceof Mesh) child.geometry.deleteAttribute('uv');
  ask('bare', bare);
  await pass(frame, 20_000);
  ask('whole', whole);
  await pass(frame, 1000);
  assert.equal(over.whole?.how, 'done');
  await pass(frame, 45_000);
  assert.equal(over.bare.how, 'GivenUp');
});
