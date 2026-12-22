/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The solar controls' checkboxes are the `Checkbox` primitive (#13381), whose
 * contract is one deterministic toggle per Space press: the keydown is
 * cancelled and the change is reported through `onCheckedChange`. A bare
 * `<input type="checkbox">` has no keydown handling, so a DOM that does not
 * synthesise the browser's default action (this one) never toggles it. These
 * tests drive the real panels through their entry points with the key.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { resetFeaturesForTest } from '@/lib/features';
import { useAnalysisHost, type ResolvedSite } from '@/lib/solar-analysis/host';
import { useAnalysis } from '@/lib/solar-analysis/session';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { EnvironmentPanel } from '../EnvironmentPanel';
import { Setup } from '../solar-analysis/Setup';

afterEach(() => {
  cleanup();
  resetFeaturesForTest();
  useViewerStore.setState(useViewerStore.getInitialState(), true);
  useAnalysis.setState(useAnalysis.getInitialState(), true);
  useAnalysisHost.setState(useAnalysisHost.getInitialState(), true);
});

/** Press Space on the control and report whether the keydown was cancelled. */
function space(target: HTMLElement): boolean {
  let cancelled = false;
  act(() => {
    cancelled = !target.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  });
  return cancelled;
}

test('#13381 Space toggles the daylight-only filter once', () => {
  useViewerStore.setState({ solarEnabled: true, solarSunInfo: null, solarDaylightOnly: true });
  const root = render(<EnvironmentPanel />);
  const label = [...root.querySelectorAll('label')].find(el => el.textContent?.includes('Daylight only'));
  const checkbox = label?.querySelector('input');
  assert.ok(checkbox && checkbox.checked);

  assert.equal(space(checkbox), true, 'the keydown is cancelled, so the browser does not toggle a second time');
  assert.equal(useViewerStore.getState().solarDaylightOnly, false);
  assert.equal(checkbox.checked, false);
});

test('#13381 Space excludes a model from the analysis setup and a second press restores it', () => {
  const site: ResolvedSite = {
    latitude: 47, longitude: 8, zone: 'Europe/Zurich', north: [0, 0, -1], east: [1, 0, 0],
    assumed: false, projected: false,
  };
  useViewerStore.setState(fixtureModels(fixtureModel('roof')));
  useAnalysisHost.setState({ site });
  const root = render(<Setup />);
  const fieldset = [...root.querySelectorAll('fieldset')].find(el => el.querySelector('legend'));
  const checkbox = fieldset?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(checkbox && checkbox.checked);

  space(checkbox);
  assert.equal(checkbox.checked, false);
  space(checkbox);
  assert.equal(checkbox.checked, true);
});
