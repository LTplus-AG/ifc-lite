/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { after, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { __resetPhotorealStartForTests, notePhotorealPanelOpening, photorealRequested } from '@/lib/photoreal/photoreal-state';
import { useRenderAutoStart } from './useRenderAutoStart.js';

const originalState = useViewerStore.getState();
after(() => { useViewerStore.setState(originalState, true); });
afterEach(() => { cleanup(); __resetPhotorealStartForTests(); });

function Probe({ available }: { available: boolean }) {
  useRenderAutoStart(available);
  return null;
}

describe('Render panel automatic start (#12386)', () => {
  it('waits for a model and a Render host before starting', () => {
    useViewerStore.setState({ models: new Map() });
    render(<Probe available />);
    assert.equal(photorealRequested(), false, 'no model: nothing to start');
    cleanup();
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    render(<Probe available={false} />);
    assert.equal(photorealRequested(), false, 'no Render host: nothing to start');
  });

  it('starts when shown and stops when the panel goes away, however it closes', async () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    render(<Probe available />);
    assert.equal(photorealRequested(), true);
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(photorealRequested(), false);
  });

  it('starts itself when the ribbon opened it: the mount clears the opening mark first', () => {
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    notePhotorealPanelOpening();
    render(<Probe available />);
    // The hold cleared the mark, so this is the panel's own start request.
    assert.equal(photorealRequested(), true);
  });
});
