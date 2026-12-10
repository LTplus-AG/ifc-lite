/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, renderCommits } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { RotationControls } from './RotationControls.js';

const MODEL = 'rotation-model';

afterEach(() => {
  cleanup();
  if (useViewerStore.getState().models.has(MODEL)) useViewerStore.getState().resetModelTranslations([MODEL]);
  useViewerStore.setState({ models: new Map(), activeModelId: null });
});

it('#12305 a committed heading shows in the angle field on its first commit', () => {
  useViewerStore.setState({
    models: new Map([[MODEL, fixtureModel(MODEL)]]),
    activeModelId: MODEL,
  });
  const angle = (container: HTMLElement) => container.querySelector('input')?.value ?? '';
  const ui = renderCommits(<RotationControls selected={[MODEL]} onError={() => {}} />, angle);
  assert.equal(angle(ui.container), '0');
  const shown = ui.during(() => useViewerStore.getState().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [0, 0, 0] }));
  assert.equal(shown[0], '90', 'the first commit already shows the new heading');
});
