/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral coverage for `ZonesPanel` and its extracted `ZoneRow`
 * box/prism editors (#13380).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setLocale } from '@/i18n';
import { useViewerStore } from '@/store';
import { blur, cleanup, click, render, type } from '@/test/render.js';
import { ZonesPanel } from './ZonesPanel.js';

const originalState = useViewerStore.getState();

function fieldInput(root: ParentNode, labelText: string): HTMLInputElement {
  const match = [...root.querySelectorAll('label')].find(
    (label) => label.querySelector('span')?.textContent?.trim() === labelText,
  );
  assert.ok(match, `expected field label "${labelText}"`);
  const input = match.querySelector<HTMLInputElement>('input');
  assert.ok(input, `expected input inside "${labelText}"`);
  return input;
}

beforeEach(() => {
  setLocale('en');
  localStorage.clear();
  useViewerStore.setState({ ...originalState, zoneSets: [], editingZone: null }, true);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  useViewerStore.setState(originalState, true);
});

describe('ZonesPanel and ZoneRow (#13380)', () => {
  it('toggles 3D editing, clamps minimum box size, and converts rotation degrees to radians', () => {
    const store = useViewerStore.getState();
    const setId = store.createZoneSet('Sections');
    const zoneId = store.addZone(setId, {
      name: 'Zone A',
      center: [0, 1.5, 0],
      size: [4, 3, 5],
      rotationY: 0,
    });
    assert.ok(zoneId, 'box zone created');

    const root = render(<ZonesPanel />);

    const editButton = root.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit in 3D (move / resize / rotate handles)"]',
    );
    assert.ok(editButton, '3D edit toggle renders for box zone');
    assert.equal(editButton.getAttribute('aria-pressed'), 'false');

    click(editButton);
    assert.deepEqual(useViewerStore.getState().editingZone, { setId, zoneId });
    const stopButton = root.querySelector<HTMLButtonElement>('button[aria-label="Stop editing in 3D"]');
    assert.ok(stopButton, 'active toggle switches to stop-editing label');
    assert.equal(stopButton.getAttribute('aria-pressed'), 'true');

    click(stopButton);
    assert.equal(useViewerStore.getState().editingZone, null);

    // Negative width clamps to the 0.05m minimum extent on blur.
    const widthInput = fieldInput(root, 'Width (X)');
    type(widthInput, '-2');
    blur(widthInput);
    const afterClamp = useViewerStore.getState().zoneSets[0].zones[0];
    assert.equal(afterClamp.size[0], 0.05);

    // Valid width updates cleanly.
    type(widthInput, '12.5');
    blur(widthInput);
    assert.equal(useViewerStore.getState().zoneSets[0].zones[0].size[0], 12.5);

    // Rotation in degrees converts to radians.
    const rotInput = fieldInput(root, 'Rotation (°)');
    type(rotInput, '90');
    blur(rotInput);
    assert.ok(Math.abs(useViewerStore.getState().zoneSets[0].zones[0].rotationY - Math.PI / 2) < 1e-6);
  });

  it('hides the 3D box-handle toggle for prism zones and preserves base elevation when resizing height', () => {
    const store = useViewerStore.getState();
    const setId = store.createZoneSet('Footprints');
    const zoneId = store.addZone(setId, {
      name: 'Prism 1',
      center: [2, 5, 2],
      size: [4, 4, 4],
      rotationY: 0,
      footprint: [[0, 0], [4, 0], [4, 4], [0, 4]],
    });
    assert.ok(zoneId, 'prism zone created');

    const root = render(<ZonesPanel />);

    assert.equal(
      root.querySelector('button[aria-label="Edit in 3D (move / resize / rotate handles)"]'),
      null,
      'prism zone hides box-only 3D edit toggle',
    );
    assert.ok(root.textContent?.includes('prism, 4 pts'), 'prism footprint point count renders');

    const heightInput = fieldInput(root, 'Height (Y)');
    type(heightInput, '6');
    blur(heightInput);

    const updated = useViewerStore.getState().zoneSets[0].zones[0];
    assert.equal(updated.size[1], 6);
    // Base Y was 5 - 4/2 = 3 (nonzero, distinguishing base + height/2 from height/2 = 3).
    assert.equal(updated.center[1], 6);
  });
});
