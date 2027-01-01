/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { ReviewPanel } from './ReviewPanel.js';

const button = (ui: HTMLElement, name: string) => [...ui.querySelectorAll('button')].find((el) => el.textContent?.trim() === name);

afterEach(() => {
  cleanup();
  useViewerStore.setState({ models: new Map(), sidebarActivePanel: 'properties', idsPanelVisible: false, clashPanelVisible: false, comparePanelVisible: false });
});

describe('an empty Review panel', () => {
  for (const [name, panel] of [['Check requirements', 'validation'], ['Find clashes', 'clash'], ['Compare two models', 'compare']] as const) {
    it(`"${name}" opens the ${panel} panel`, () => {
      useViewerStore.setState({ ...fixtureModels(fixtureModel('m')), sidebarActivePanel: 'review', sidebarMode: 'expanded' });
      const ui = render(<ReviewPanel />);
      const start = button(ui, name);
      assert.ok(start, `the empty panel offers "${name}"`);
      click(start);
      assert.equal(useViewerStore.getState().sidebarActivePanel, panel);
    });
  }

  it('offers no check before a model is open', () => {
    useViewerStore.setState({ models: new Map(), sidebarActivePanel: 'review', sidebarMode: 'expanded' });
    const ui = render(<ReviewPanel />);
    assert.ok(ui.querySelector('[data-result-state="no-population"]'), 'the empty state is on screen');
    assert.equal(button(ui, 'Check requirements'), undefined);
  });
});
