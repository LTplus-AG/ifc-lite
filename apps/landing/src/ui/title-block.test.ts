/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

const elements = new Map<string, { textContent: string }>();
const element = (selector: string): { textContent: string } => {
  if (!elements.has(selector)) elements.set(selector, Object.assign(new EventTarget(), { textContent: '' }));
  return elements.get(selector) as { textContent: string };
};
Object.assign(globalThis, { document: { documentElement: { toggleAttribute: () => true }, querySelector: element, querySelectorAll: () => [] } });
const { TitleBlock } = await import('./title-block.js');

test('what was read out goes with the wait, but not what has taken its place', () => {
  const block = new TitleBlock(() => undefined);
  const where = element('#where');
  block.waitsFor('mesh');
  block.say('mesh');
  assert.deepEqual([element('#wait').textContent, where.textContent], ['Mesh loading', 'Mesh loading']);
  block.waitsFor(null);
  assert.deepEqual([element('#wait').textContent, where.textContent], ['', '']);
  block.waitsFor('render');
  block.say('render');
  where.textContent = 'Sheet 3 of 10';
  block.waitsFor(null);
  assert.equal(where.textContent, 'Sheet 3 of 10');
});

test('who listens and who looks are never told two different things', () => {
  const block = new TitleBlock(() => undefined);
  const where = element('#where');
  block.waitsFor('mesh');
  block.say('mesh');
  block.waitsFor('render');
  assert.deepEqual([element('#wait').textContent, where.textContent], ['Model loading', 'Model loading']);
  where.textContent = 'Sheet 3 of 10';
  block.waitsFor('drawing');
  assert.equal(where.textContent, 'Sheet 3 of 10');
});
