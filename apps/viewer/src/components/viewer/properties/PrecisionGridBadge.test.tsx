/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { configureCrsLoaders } from '@ifc-lite/geo';
import { hasFailedPrecisionGrid, resolveProjection } from '@ifc-lite/geo/proj4';
import { resolve } from '@/i18n/registry';
import { cleanup, renderCommits } from '@/test/render.js';
import { PrecisionGridBadge } from './PrecisionGridBadge.js';

afterEach(() => {
  cleanup();
  mock.timers.reset();
});

it('checks the grid of a newly picked CRS instead of keeping the previous result', async () => {
  const previous = configureCrsLoaders({ gridFile: async () => null });
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    await resolveProjection({ name: 'EPSG:28992' });
    assert.equal(hasFailedPrecisionGrid('28992'), true);
    const failed = resolve('properties.precisionGrid.failedBadge');
    const loading = resolve('properties.precisionGrid.loadingBadge');
    const view = renderCommits(<PrecisionGridBadge crsName="EPSG:28992" />, (ui) => ui.textContent?.trim());
    assert.equal(view.container.textContent?.trim(), failed);

    const shown = view.rerender(<PrecisionGridBadge crsName="EPSG:27700" />);
    assert.deepEqual([...new Set(shown)], [loading], 'the new CRS starts on its own state');

    await resolveProjection({ name: 'EPSG:27700' });
    act(() => mock.timers.tick(250));
    assert.equal(view.container.textContent?.trim(), failed, 'and is polled until its own grid settles');
  } finally {
    configureCrsLoaders(previous);
  }
});
