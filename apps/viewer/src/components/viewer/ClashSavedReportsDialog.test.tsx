/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opening a saved clash report from the library opens its dialog once. Closing
 * that dialog ends the request: the Clash panel, which unmounts when closed,
 * must not replay it the next time it opens.
 */

import '@/test/setup-dom.js';
import '@/test/content-fixture.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { useLibraryFocus } from '@/lib/libraries/library-focus';
import { nativeLibraryCatalogue } from '@/lib/libraries/native-catalogue';
import { openNativeLibraryArtifact } from '@/lib/libraries/open-native-artifact';
import { advance, cleanup, press, waitFor } from '@/test/render.js';
import { detectCoincidentWalls, mountClashPanel, openSavedReports, saveCurrentResultAs } from '@/test/clash-report-fixture';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  act(() => { useLibraryFocus.setState({ target: null }); useViewerStore.setState(initial, true); });
});

/** A boolean, so a failed assertion does not print the whole element. */
const dialogOpen = () => document.body.querySelector('[role="dialog"]') !== null;

async function openFromLibrary(id: string): Promise<void> {
  const row = nativeLibraryCatalogue(useViewerStore.getState(), { phase: 'ready', entries: [] })
    .flatMap((group) => group.rows).find((entry) => entry.kind === 'clash-report' && entry.id === id);
  assert.ok(row, 'the library lists the saved report');
  await act(async () => { assert.equal(await openNativeLibraryArtifact(row, null), 'opened'); });
}

async function closeDialog(): Promise<void> {
  press(document, 'Escape');
  await waitFor(() => !dialogOpen(), 'Escape closes the dialog');
}

it('a library request opens the saved reports once, not on every later visit to the panel', async () => {
  mountClashPanel();
  await detectCoincidentWalls(2);
  const report = await saveCurrentResultAs('Run A');
  cleanup();

  await openFromLibrary(report.id);
  mountClashPanel();
  await waitFor(() => dialogOpen(), 'the request opens the dialog');
  assert.equal(document.body.querySelector('[aria-current="true"]')?.getAttribute('data-clash-report'), report.id, 'the requested report is marked');
  await closeDialog();
  cleanup();

  mountClashPanel();
  await advance(50);
  assert.equal(dialogOpen(), false, 'the panel opens without the dialog');

  // By hand it still opens, and the same report can be requested again.
  await openSavedReports();
  await closeDialog();
  await openFromLibrary(report.id);
  await waitFor(() => dialogOpen(), 'a second request opens the dialog again');
});
