/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, render } from '@/test/render.js';
import { resetFeaturesForTest } from '@/lib/features';
import { presentationStepMs } from '@/lib/presentation/playback';
import { useViewerStore } from '@/store';
import type { BasketView } from '@/store/slices/pinboardSlice';
import type { CameraViewpoint } from '@/store/types';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { PresentationPanel } from './PresentationPanel.js';
import { RenderPanel } from '../RenderPanel.js';

const VIDEO_LABEL = 'Export rendered video (MP4)';
const camera: CameraViewpoint = { position: { x: 10, y: 10, z: 10 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, fov: Math.PI / 4, projectionMode: 'perspective' };
const view = (id: string, viewpoint: CameraViewpoint | null): BasketView => ({
  id, name: id, entityRefs: [], thumbnailDataUrl: null, transitionMs: 700, viewpoint, section: null, source: 'manual', createdAt: 0, updatedAt: 0,
});
const RESET = { ...fixtureModels(), basketViews: [] as BasketView[], activeBasketViewId: null };

beforeEach(() => useViewerStore.setState(RESET));
afterEach(() => { cleanup(); resetFeaturesForTest(); useViewerStore.setState(RESET); });

const videoButtons = (container: HTMLElement) => [...container.querySelectorAll('button')].filter((button) => button.getAttribute('aria-label') === VIDEO_LABEL);

it('offers the MP4 export in the Presentation panel only where the export menu would (#12438)', () => {
  useViewerStore.setState({ basketViews: [view('a', camera)] });
  assert.equal(videoButtons(render(<PresentationPanel />)).length, 1, 'export and Render on: offered');
  cleanup();
  resetFeaturesForTest({ default: 'all', disable: ['export.files'] });
  assert.equal(videoButtons(render(<PresentationPanel />)).length, 0, 'export off: not offered');
  cleanup();
  resetFeaturesForTest({ default: 'all', disable: ['view.render'] });
  assert.equal(videoButtons(render(<PresentationPanel />)).length, 0, 'Render off: not offered');
});

it('offers the Render panel\'s PNG export only with export on (#12437)', () => {
  const stillButtons = (container: HTMLElement) => [...container.querySelectorAll('button')].filter((button) => button.textContent === 'Export rendered image (PNG)');
  assert.equal(stillButtons(render(<RenderPanel />)).length, 1);
  cleanup();
  resetFeaturesForTest({ default: 'all', disable: ['export.files'] });
  assert.equal(stillButtons(render(<RenderPanel />)).length, 0);
});

it('counts every view the video plays, with the length it plays them for (#12438)', () => {
  // Every view plays its step: one before the first camera holds the opening camera, one after keeps the last.
  const views = [view('lead', null), view('a', camera), view('b', null)];
  useViewerStore.setState({ ...fixtureModels(fixtureModel('model')), basketViews: views });
  const container = render(<PresentationPanel />);
  const [button] = videoButtons(container);
  assert.ok(button && !button.disabled, 'a model and a saved camera: the export can start');
  click(button);
  const seconds = views.reduce((ms, v) => ms + presentationStepMs(v), 0) / 1000;
  const shown = /Saved views: (\d+)\. Frames: (\d+), ([\d.]+) s\./.exec(document.body.textContent ?? '');
  assert.ok(shown, 'the dialog describes the sequence');
  assert.equal(shown[1], '3', 'all three views are in the file');
  const frames = Math.ceil(seconds * 30); // the default 30 fps
  assert.equal(shown[2], String(frames), 'one frame per 1/30 s of the three steps');
  assert.equal(shown[3], (frames / 30).toFixed(1), 'the length is all three steps');
});
