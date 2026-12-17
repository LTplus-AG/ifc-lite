/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { cleanup, click, render, type, waitFor } from '@/test/render';
import { CustomBasemapEditor } from './CustomBasemapEditor';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(initial, true);
});

test('custom basemap links each rejected field to its alert before saving and probing (#13381)', async (t) => {
  const fetchTile = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));
  useViewerStore.setState({ cesiumCustomBasemap: null, cesiumDataSource: 'custom' });
  const ui = render(<CustomBasemapEditor />);
  const save = ui.querySelector('button')!;
  const url = 'https://example.org/{z}/{x}/{y}.png';
  const fields = [
    ['Tile URL template', url],
    ['Attribution', 'Survey'],
    ['Attribution link', 'https://example.org/'],
    ['Maximum zoom', '17'],
  ];
  const input = (name: string) => ui.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
  type(input('Attribution link'), 'invalid');
  type(input('Maximum zoom'), '0');
  for (const [name, value] of fields) {
    click(save);
    const alert = ui.querySelector('[role="alert"]');
    assert.ok(alert?.textContent);
    assert.ok(alert.id);
    assert.equal(ui.querySelectorAll('[aria-invalid="true"]').length, 1);
    assert.equal(input(name).getAttribute('aria-describedby'), alert.id);
    assert.equal(input(name).getAttribute('aria-invalid'), 'true');
    assert.equal(fetchTile.mock.callCount(), 0);
    assert.equal(useViewerStore.getState().cesiumCustomBasemap, null);
    type(input(name), value);
    assert.ok(!ui.querySelector('[aria-invalid], [role="alert"]'));
  }
  click(save);
  await waitFor(() => !!ui.querySelector('output'), 'successful tile check');
  assert.equal(fetchTile.mock.callCount(), 1);
  assert.equal(ui.querySelectorAll('[aria-invalid], [aria-describedby], [role="alert"]').length, 0);
  assert.equal(useViewerStore.getState().cesiumCustomBasemap?.maximumLevel, 17);
  const remove = [...ui.querySelectorAll('button')].find(button => button.textContent === 'Remove');
  assert.ok(remove);
  click(remove);
  assert.equal(useViewerStore.getState().cesiumCustomBasemap, null);
  assert.notEqual(useViewerStore.getState().cesiumDataSource, 'custom');
});
