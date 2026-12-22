/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A single model without a federated entry is exported under a translated name.
 * That name is built inside a memo and `t` is the same function in every
 * locale: keyed on `t`, the open dialog kept announcing, and then downloaded,
 * the file name of the previous language (#13381).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { registerLocale, setLocale } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { advance, cleanup, click, render } from '@/test/render';
import { GLBExportDialog } from './GLBExportDialog';

const zero = { x: 0, y: 0, z: 0 };
const geometryResult: GeometryResult = {
  meshes: [{
    expressId: 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
  }],
  totalTriangles: 1,
  totalVertices: 3,
  coordinateInfo: {
    originalBounds: { min: zero, max: zero },
    shiftedBounds: { min: zero, max: zero },
    originShift: zero,
    hasLargeCoordinates: false,
  },
};

beforeEach(() => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.setState({ models: new Map(), geometryResult });
});
afterEach(() => {
  cleanup();
  act(() => setLocale('en'));
  useViewerStore.setState({ geometryResult: null });
});

it('#13381 the file name of an unnamed model follows a language switch', async () => {
  registerLocale('qa', { 'geometryExport.shared.currentModelFallbackName': 'Umgebungsmodell' });
  const trigger = render(<GLBExportDialog surface="ribbon" />).querySelector('button');
  assert.ok(trigger, 'the dialog has a trigger');
  click(trigger);
  await advance(1);
  const filename = () => document.querySelector('[data-export-dialog-shell] p .font-mono')?.textContent ?? '';
  assert.match(filename(), /\.glb$/, 'the dialog previews the file name');
  assert.doesNotMatch(filename(), /Umgebungsmodell/);

  act(() => setLocale('qa'));
  assert.equal(filename(), 'Umgebungsmodell.glb');
});
