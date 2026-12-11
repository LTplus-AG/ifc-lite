/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';
import { resetFeaturesForTest } from '@/lib/features';
import { RenderPanel } from './RenderPanel.js';

afterEach(() => { cleanup(); resetFeaturesForTest(); });

const stillButtons = (container: HTMLElement) => [...container.querySelectorAll('button')].filter((button) => button.textContent === 'Export rendered image (PNG)');

const saveButtons = (container: HTMLElement) => container.querySelectorAll('button[aria-label="Save viewport as PNG"]');

it('gates Save PNG with the Render export features (#12386)', () => {
  assert.equal(saveButtons(render(<RenderPanel />)).length, 1);
  for (const feature of ['export.files', 'view.render'] as const) {
    cleanup();
    resetFeaturesForTest({ default: 'all', disable: [feature] });
    assert.equal(saveButtons(render(<RenderPanel />)).length, 0);
  }
});

it('offers the Render panel\'s PNG export only where the export menu would (#12437)', () => {
  assert.equal(stillButtons(render(<RenderPanel />)).length, 1, 'export and Render on: offered');
  cleanup();
  resetFeaturesForTest({ default: 'all', disable: ['view.render'] });
  assert.equal(stillButtons(render(<RenderPanel />)).length, 0, 'Render off: not offered');
  cleanup();
  resetFeaturesForTest({ default: 'all', disable: ['export.files'] });
  assert.equal(stillButtons(render(<RenderPanel />)).length, 0, 'export off: not offered');
});
