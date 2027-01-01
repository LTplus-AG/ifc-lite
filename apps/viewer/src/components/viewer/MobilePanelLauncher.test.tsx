/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { MobilePanelLauncher } from './MobilePanelLauncher.js';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); act(() => useViewerStore.setState(initial, true)); });

it('offers Properties beside Panels once a part is selected, and opens them', () => {
  act(() => useViewerStore.setState({ rightPanelCollapsed: true }));
  const ui = render(<MobilePanelLauncher />);
  const button = () => ui.querySelector('[data-mobile-selection-properties]');
  assert.equal(button(), null, 'nothing is selected, so there is nothing to show');
  act(() => useViewerStore.setState({ selectedEntityId: 7 }));
  assert.equal(button()?.textContent, 'Properties');
  click(button()!);
  assert.equal(useViewerStore.getState().rightPanelCollapsed, false);
});
