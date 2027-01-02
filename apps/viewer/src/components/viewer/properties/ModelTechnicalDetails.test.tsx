/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, click, render } from '@/test/render.js';
import { ModelTechnicalDetails } from './ModelTechnicalDetails';

afterEach(() => { cleanup(); localStorage.clear(); });

const details = () => render(<ModelTechnicalDetails loadedAt={0} parseTime={12} maxExpressId="4,411" />);
const labels = (ui: HTMLElement) => [...ui.querySelectorAll('.inspector-kv')].map((row) => row.children[0]?.textContent);

it('keeps the technical facts of a model folded until asked for, then open', () => {
  const ui = details();
  assert.deepEqual(labels(ui), []);
  const trigger = ui.querySelector<HTMLButtonElement>('button');
  assert.equal(trigger?.getAttribute('aria-expanded'), 'false');
  click(trigger!);
  assert.deepEqual(labels(ui), ['Loaded At', 'Parse Time', 'Max Express ID']);
  cleanup();
  assert.deepEqual(labels(details()), ['Loaded At', 'Parse Time', 'Max Express ID'], 'the choice is kept');
});
