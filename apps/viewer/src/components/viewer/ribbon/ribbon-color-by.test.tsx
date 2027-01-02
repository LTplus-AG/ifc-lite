/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { AnalyzeTab } from './tabs/AnalyzeTab';
import { HomeTab } from './tabs/HomeTab';

const COLOR_BY = 'button[data-command-id="panel:lens"]';

afterEach(() => {
  cleanup();
  setLocale('en');
  useViewerStore.getState().setLensPanelVisible(false);
});

describe('Color by on the Home tab', () => {
  it('opens and closes the panel, and shows that it is open', () => {
    const button = () => home.querySelector<HTMLButtonElement>(COLOR_BY);
    const home = render(<HomeTab />);
    assert.ok(button(), 'the Home tab offers Color by');
    assert.equal(button()?.getAttribute('aria-label'), 'Color by');

    click(button()!);
    assert.equal(useViewerStore.getState().lensPanelVisible, true);
    assert.equal(button()?.getAttribute('aria-pressed'), 'true');

    click(button()!);
    assert.equal(useViewerStore.getState().lensPanelVisible, false);
  });

  it('has one place in the ribbon', () => {
    const analyze = render(<AnalyzeTab />);
    assert.ok(analyze.querySelector('button[data-command-id="panel:clash"]'), 'the Analyze tab is rendered');
    assert.equal(analyze.querySelector(COLOR_BY), null);
  });
});
