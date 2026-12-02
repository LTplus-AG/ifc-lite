/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, renderCommits } from '@/test/render.js';
import { emptyPlacementState, type PlacementPreview } from '@/lib/model-placement/state';
import { useRepositionRuntime } from '@/lib/model-placement/reposition-runtime';
import type { Translation } from '@/lib/model-placement/translation';
import { useViewerStore } from '@/store';
import { RepositionRuntimeHost } from './RepositionRuntimeHost.js';

let initialState: ReturnType<typeof useViewerStore.getState>;
before(() => { initialState = useViewerStore.getState(); });
afterEach(() => {
  cleanup();
  useViewerStore.setState(initialState, true);
});

const previewAt = (delta: Translation): PlacementPreview =>
  ({ modelIds: [], before: new Map(), delta, constraint: 'free', source: null, target: null });

/** What the Local tab's X/Y/Z fields read. */
function Fields() {
  return <output>{useRepositionRuntime()?.fields.join(' ')}</output>;
}

// #12305: the typed fields follow the preview's delta. Copied in an effect,
// the host rendered and committed once with the old delta's fields first.
it('#12305 a moved preview updates the typed fields without a stale commit', () => {
  useViewerStore.setState({ repositionOpen: true, modelPlacement: { ...emptyPlacementState(), preview: previewAt([1, 2, 3]) } });
  const ui = renderCommits(<><RepositionRuntimeHost /><Fields /></>, (container) => container.querySelector('output')?.textContent);
  assert.equal(ui.container.querySelector('output')?.textContent, '1 2 3', 'mount seeds the fields from the preview');

  const commits = ui.during(() => useViewerStore.setState({
    modelPlacement: { ...useViewerStore.getState().modelPlacement, preview: previewAt([4, 5, 6]) },
  }));
  assert.equal(ui.container.querySelector('output')?.textContent, '4 5 6');
  // The Local tab reads the publication from the host's first commit on; from
  // then on it must never be handed the old delta's fields.
  assert.equal(commits[0], '1 2 3');
  assert.deepEqual(commits.slice(1).filter((shown) => shown !== '4 5 6'), []);
});
