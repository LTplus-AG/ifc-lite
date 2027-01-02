/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import type { BCFViewpoint } from '@ifc-lite/bcf';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { useBcfTopicLifecycle } from './useBcfTopicLifecycle.js';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); act(() => useViewerStore.setState(initial, true)); });

it('captures the element asked for last, also while an earlier capture is running', async () => {
  const captures: ((viewpoint: BCFViewpoint) => void)[] = [];
  const createViewpointFromState = () => new Promise<BCFViewpoint>((resolve) => captures.push(resolve));
  let shown: BCFViewpoint | null = null;
  function Probe() {
    shown = useBcfTopicLifecycle({
      createViewpointFromState, headerFilesForViewpoints: () => [], applyViewpoint: () => {}, zoomToTopic: () => {},
    } as unknown as Parameters<typeof useBcfTopicLifecycle>[0]).createViewpoint;
    return null;
  }
  const ask = async () => { act(() => useViewerStore.setState({ bcfTopicFormRequested: true })); await settle(); };

  await ask();
  render(<Probe />);
  await settle();
  assert.equal(captures.length, 1);
  await ask();
  assert.equal(captures.length, 2, 'the second element gets its own capture');
  captures[1]({ guid: 'second' } as BCFViewpoint);
  captures[0]({ guid: 'first' } as BCFViewpoint);
  await settle();
  assert.equal((shown as BCFViewpoint | null)?.guid, 'second');
});
