/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { useExportCommands } from '@/components/viewer/toolbar/useExportCommands';
import { resolve } from '@/i18n/registry';
import { captureNativeViewport } from '@/lib/agent-tools/operations/native-viewport-frame';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render';
import { NO_IMAGES_WITH_GOOGLE } from './google-image-export';

const env = (globalThis as typeof globalThis & { __VITE_ENV__?: Record<string, string | undefined> }).__VITE_ENV__ ??= {};
const { cesiumDataSource, cesiumEnabled, cesiumIonToken } = useViewerStore.getState();

beforeEach(() => {
  env.VITE_GOOGLE_MAPS_KEY = 'a-key';
  useViewerStore.setState({ cesiumEnabled: true, cesiumIonToken: '', cesiumDataSource: 'google-photorealistic' });
});
afterEach(() => {
  cleanup();
  delete env.VITE_GOOGLE_MAPS_KEY;
  useViewerStore.setState({ cesiumDataSource, cesiumEnabled, cesiumIonToken });
  for (const { id } of getToasts()) dismiss(id);
});

test('while Google Maps is shown no image is exported, and the command says why', async () => {
  let current!: ReturnType<typeof useExportCommands>;
  function Harness() { current = useExportCommands('ribbon'); return null; }
  render(<Harness />);
  const row = () => current.commands.find(({ command }) => command.id === 'screenshot')!;
  assert.deepEqual([row().disabled, row().disabledReasonKey], [true, NO_IMAGES_WITH_GOOGLE]);
  // The command palette runs it without the row.
  await act(() => current.handleScreenshot());
  assert.deepEqual(getToasts().map(({ message }) => message), [resolve(NO_IMAGES_WITH_GOOGLE)]);
  await assert.rejects(captureNativeViewport(() => ''), /while Google Maps is shown/);

  act(() => useViewerStore.setState({ cesiumDataSource: 'osm-buildings' }));
  assert.notEqual(row().disabledReasonKey, NO_IMAGES_WITH_GOOGLE);
  await assert.rejects(captureNativeViewport(() => ''), /renderer is not ready/);
});
