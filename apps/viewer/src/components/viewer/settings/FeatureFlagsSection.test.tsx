/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { SourcesPanel } from '@/components/sources/SourcesPanel';
import { resetFeaturesForTest } from '@/lib/features';
import { openSettings } from '@/lib/settings/open-settings';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { cleanup, click, mouseDown, render, waitFor } from '@/test/render';
import { SettingsDialogHost } from './SettingsDialog';

const { __VITE_ENV__: environment } = globalThis as typeof globalThis & { __VITE_ENV__: Record<string, unknown> };

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete environment.VITE_REGISTRY_ADDRESS;
  resetFeaturesForTest();
});

function mount() {
  const sources = render(<SourceHostProvider><SourcesPanel onClose={() => {}} /></SourceHostProvider>);
  render(<SettingsDialogHost />);
  act(() => openSettings());
  return sources;
}

function featureFlagsTab() {
  return [...document.querySelectorAll('[role="tab"]')].find(tab => tab.textContent === 'Feature Flags');
}

async function openFlag() {
  const tab = featureFlagsTab();
  assert.ok(tab, 'Settings offers a Feature Flags tab');
  mouseDown(tab, { button: 0 });
  const findFlag = () => [...document.querySelectorAll('label')].find(label => label.textContent === 'OCI Registry')?.control;
  await waitFor(() => !!findFlag(), 'the OCI Registry setting is ready');
  const flag = findFlag();
  assert.equal(flag?.getAttribute('role'), 'switch');
  assert.ok(flag);
  return flag;
}

test('OCI Registry is off by default and changing it updates Cloud storage and survives a remount (#11948)', async () => {
  const sources = mount();
  const flag = await openFlag();
  assert.equal(flag.getAttribute('aria-checked'), 'false');
  assert.doesNotMatch(sources.textContent ?? '', /Add file store/);
  click(flag);
  assert.equal(flag.getAttribute('aria-checked'), 'true');
  await waitFor(() => sources.textContent?.includes('Add file store') === true, 'Cloud storage shows the file-store controls');
  assert.doesNotMatch(sources.textContent ?? '', /Model registry \(experimental\)/, 'the stock build has no local demo proxy');

  cleanup();
  const reopenedSources = mount();
  const reopenedFlag = await openFlag();
  assert.equal(reopenedFlag.getAttribute('aria-checked'), 'true');
  await waitFor(() => reopenedSources.textContent?.includes('Add file store') === true, 'Cloud storage restores the file-store controls');
  click(reopenedFlag);
  assert.equal(reopenedFlag.getAttribute('aria-checked'), 'false');
  assert.doesNotMatch(reopenedSources.textContent ?? '', /Add file store/);
});

test('the flag also hides the local registry when a demo proxy is configured (#11948)', async () => {
  environment.VITE_REGISTRY_ADDRESS = 'http://127.0.0.1:5000';
  const sources = mount();
  const flag = await openFlag();
  assert.equal(flag.getAttribute('aria-checked'), 'false');
  assert.doesNotMatch(sources.textContent ?? '', /Add file store|Model registry/);
  click(flag);
  await waitFor(() => sources.textContent?.includes('Model registry (experimental)') === true, 'Cloud storage shows the configured local registry');
  click(flag);

  assert.doesNotMatch(sources.textContent ?? '', /Add file store|Model registry/);
});

test('blocked storage leaves the OCI Registry switch and Cloud storage off (#11948)', async t => {
  const key = 'ifc-lite:feature:oci-registry';
  const getItem = localStorage.getItem.bind(localStorage);
  const setItem = localStorage.setItem.bind(localStorage);
  const blocked = () => { throw new DOMException('Storage denied', 'SecurityError'); };
  t.mock.method(localStorage, 'getItem', (name: string) => name === key ? blocked() : getItem(name));
  t.mock.method(localStorage, 'setItem', (name: string, value: string) => name === key ? blocked() : setItem(name, value));

  const sources = mount();
  const flag = await openFlag();
  assert.equal(flag.getAttribute('aria-checked'), 'false');
  click(flag);
  assert.equal(flag.getAttribute('aria-checked'), 'false');
  assert.doesNotMatch(sources.textContent ?? '', /Add file store|Model registry/);
});

test('the deployment can turn off OCI Registry even after a browser opts in (#11948)', async () => {
  mount();
  click(await openFlag());
  cleanup();

  for (const id of ['files.oci-registry', 'files.sources']) {
    resetFeaturesForTest({ default: 'all', disable: [id] });
    const sources = mount();
    assert.equal(featureFlagsTab(), undefined);
    assert.doesNotMatch(sources.textContent ?? '', /Add file store|Model registry/);
    cleanup();
  }
});
