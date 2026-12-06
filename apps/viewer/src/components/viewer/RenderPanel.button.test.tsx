/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The real Render panel's header button (#12386): opening the panel starts
 * rendering, the button then reads Stop and stops it, and pressing it again
 * starts it. The automatic start's empty-scene sequence is covered in
 * useRenderAutoStart.test.tsx; this pins the button wiring it relies on.
 */

import '@/test/setup-dom.js';
import { after, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import {
  __resetPhotorealStartForTests, photorealRequested, publishPhotorealStatus,
} from '@/lib/photoreal/photoreal-state';
import { RenderPanel } from './RenderPanel.js';

const originalState = useViewerStore.getState();
after(() => { useViewerStore.setState(originalState, true); publishPhotorealStatus(false, false); });
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  __resetPhotorealStartForTests();
});

const headerButton = (root: HTMLElement) =>
  [...root.querySelectorAll('button')].find((b) => /^(Render|Stop)$/.test(b.textContent?.trim() ?? ''));

describe('Render panel header button (#12386)', () => {
  it('reads Stop while the opening start is on its way, stops it, and starts again', () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    publishPhotorealStatus(true, false);
    const root = render(<RenderPanel />);
    assert.equal(photorealRequested(), true, 'opening the panel starts rendering');
    assert.equal(headerButton(root)?.textContent?.trim(), 'Stop');

    click(headerButton(root)!);
    assert.equal(photorealRequested(), false, 'Stop cancels the start');
    assert.equal(headerButton(root)?.textContent?.trim(), 'Render');

    click(headerButton(root)!);
    assert.equal(photorealRequested(), true, 'Render starts it again');
    assert.equal(headerButton(root)?.textContent?.trim(), 'Stop');
  });
});
