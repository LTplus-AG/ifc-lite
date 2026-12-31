/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { StaleMeasurementBadge } from './StaleMeasurementBadge.js';

afterEach(() => {
  cleanup();
  useViewerStore.setState({ placementStaleMeasurements: new Set() });
});

it('#13382 marks only the stale measurement, in the warning role that follows the theme', () => {
  useViewerStore.setState({ placementStaleMeasurements: new Set(['moved']) });
  const container = render(<><StaleMeasurementBadge id="moved" /><StaleMeasurementBadge id="current" /></>);
  const badges = [...container.querySelectorAll('span')];
  assert.equal(badges.length, 1);
  assert.equal(badges[0].className, 'text-warn');
});
