/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const wasm = new URL('../pkg/ifc-lite_bg.wasm', import.meta.url);

// The options are read before the IFC bytes, so no model is needed.
test('exportLandXmlTerrain names the surfaceNames entry a bad option came from (#14048)', {
  skip: !existsSync(wasm) ? 'run pnpm build:wasm' : false,
}, async () => {
  const { IfcAPI, initSync } = await import('../pkg/ifc-lite.js');
  initSync({ module: readFileSync(wasm) });
  const api = new IfcAPI();
  try {
    const refused = (surfaceNames) => () => api.exportLandXmlTerrain(new Uint8Array(), [1], {
      date: '2026-12-19', time: '12:00:00', surfaceNames,
    });
    assert.throws(refused([{ productId: 1, name: 'ok' }, { productId: 2, name: 7 }]),
      { message: 'exportLandXmlTerrain options.surfaceNames[1].name must be a string' });
    assert.throws(refused([{ productId: 1.5, name: 'x' }]),
      { message: 'exportLandXmlTerrain options.surfaceNames[0].productId must be an express id' });
    assert.throws(refused([{ productId: 1 }]),
      { message: 'exportLandXmlTerrain options.surfaceNames[0].name is required' });
    assert.throws(refused([42]),
      { message: 'exportLandXmlTerrain options.surfaceNames[0].productId cannot be read' });
    // A top-level option keeps its own path.
    assert.throws(() => api.exportLandXmlTerrain(new Uint8Array(), [1], { date: '2026-12-19', time: 7 }),
      { message: 'exportLandXmlTerrain options.time must be a string' });
  } finally {
    api.free();
  }
});
