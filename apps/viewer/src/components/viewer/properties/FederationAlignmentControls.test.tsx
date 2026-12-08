/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12212: `FederationAlignmentControls` called three `useCallback`s after its
 * "fewer than two models" early return, so one mounted instance going from one
 * model to two rendered more hooks than the render before and React threw.
 * GeoreferencingPanel only mounts it with two or more models, which hid the
 * bug; this mounts it directly and walks the federation 1 -> 2 -> 1.
 */
import '@/test/setup-dom.js';
import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render, click } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { FederationAlignmentControls } from './FederationAlignmentControls.js';

let initialState: ReturnType<typeof useViewerStore.getState>;

before(() => {
  initialState = useViewerStore.getState();
});

afterEach(() => {
  cleanup();
  useViewerStore.setState(initialState, true);
});

const first = fixtureModel('first');
const second = fixtureModel('second', { idOffset: 1_000_000 });

function setModels(...models: ReturnType<typeof fixtureModel>[]): void {
  act(() => {
    useViewerStore.setState(fixtureModels(...models));
  });
}

describe('FederationAlignmentControls (#12212)', () => {
  it('survives the federation going 1 -> 2 -> 1 models while mounted', () => {
    setModels(first);
    const container = render(<FederationAlignmentControls modelId="first" />);
    assert.equal(container.textContent, '', 'hidden with one model: alignment is a federation concept');

    setModels(first, second);
    const makeAnchor = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Make anchor');
    assert.ok(makeAnchor, 'with two models the controls render, including the make-anchor button');

    // The handlers created above the early return still reach the store.
    click(makeAnchor);
    assert.equal(useViewerStore.getState().anchorModelIdOverride, 'first');

    setModels(first);
    assert.equal(container.textContent, '', 'hidden again once the second model is gone');
  });
});
