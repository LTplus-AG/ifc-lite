/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderCommits, cleanup } from '@/test/render.js';
import { openMeasurementDestination, useMeasurementDestination } from '@/lib/panels/measurement-destination.js';
import { useViewerStore } from '@/store/index.js';
import type { MeasurePoint } from '@/store/types.js';
import { MeasurementsPanel } from './MeasurementsPanel.js';

function mp(x: number, y: number, z: number): MeasurePoint {
  return { x, y, z, screenX: x, screenY: y };
}

const START = mp(0, 0, 0);
const END = mp(3, 3, -4);
const originalState = useViewerStore.getState();

beforeEach(() => {
  useMeasurementDestination.setState({ tab: null, revision: 0 });
  useViewerStore.setState({
    activeTool: 'measure',
    measureMode: 'point',
    pointerInput: 'touch',
    measurements: [],
    activeMeasurement: null,
    angleMeasurements: [],
    activeAngle: null,
    activePolyline: null,
    polylineMeasurements: [],
    radiusMeasurements: [],
    activeRadius: null,
    measureReferencePoint: null,
    selectedEntity: null,
    selectedEntitiesSet: new Set<string>(),
    unitDisplayOverrides: {},
    placementStaleMeasurements: new Set<string>(),
  });
});

afterEach(() => {
  cleanup();
  useMeasurementDestination.setState({ tab: null, revision: 0 });
  useViewerStore.setState(originalState, true);
});

it('#12305 switches to List on the first commit when a touch polyline opens and consumes explicit destinations', () => {
  const activeTabLabel = (el: HTMLElement) =>
    el.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim() ?? null;
  const ui = renderCommits(<MeasurementsPanel />, activeTabLabel);
  assert.equal(activeTabLabel(ui.container), 'Point');

  const touchCommits = ui.during(() => {
    useViewerStore.setState({ measureMode: 'polyline', activePolyline: { points: [START, END] } });
  });
  assert.ok(touchCommits.length > 0, 'expected a commit when touch polyline opens');
  assert.equal(touchCommits[0], 'List', 'first commit must already show List instead of flashing Point');

  const destCommits = ui.during(() => {
    openMeasurementDestination('quantities');
  });
  assert.ok(destCommits.length > 0, 'expected a commit for an explicit destination');
  assert.equal(destCommits[0], 'Qty', 'first commit must already show Qty for the explicit destination');
  assert.equal(useMeasurementDestination.getState().tab, null, 'consumed destination must be cleared from the store');
});
