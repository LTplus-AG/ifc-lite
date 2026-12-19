/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it } from 'node:test';
import * as geo from './index.js';
import CONTROLS from './__fixtures__/backend-controls.json' with { type: 'json' };

// #13091 W03 Stage B: independent native PROJ samples exercise the existing engine.
// No vertical operation is requested: preserve a separately declared source height.
for (const control of CONTROLS.controls) {
  it(`${control.region}: native PROJ sample (#13091)`, async (t) => {
    let bytes: Uint8Array | undefined;
    if (control.requiresGrid) {
      const directory = process.env.IFC_LITE_PROJ_DATA;
      if (!directory) {
        t.skip('Pinned PROJ-data grid absent: set IFC_LITE_PROJ_DATA to a local PROJ-data directory; this test never downloads grids');
        return;
      }
      try {
        bytes = await readFile(join(directory, control.requiresGrid));
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          t.skip(`Pinned grid absent in ${directory}; provision ${control.requiresGrid} from PROJ-data`);
          return;
        }
        throw error;
      }
      assert.equal(createHash('sha256').update(bytes).digest('hex'), CONTROLS.grid.sha256, 'control requires the audited grid bytes');
    }
    const engine = geo.createCrsEngine({ loaders: {
      gridFile: async (filename) => {
        assert.equal(filename, control.requiresGrid);
        return bytes ? Uint8Array.from(bytes).buffer : null;
      },
    } });
    const resolved = await geo.resolveTransformOperation({
      source: { crs: { epsg: control.source }, vertical: { datum: 'source-height', unitToMetres: 1 } },
      target: { crs: { epsg: control.targetEpsg }, vertical: { datum: 'source-height', unitToMetres: 1 } },
      requestedToleranceMetres: control.sampleToleranceMetres,
      accuracyPolicy: 'allow-unestablished',
    }, engine);
    assert.equal(resolved.kind, 'supported');
    if (resolved.kind !== 'supported') return;
    const [x, y, z] = control.coordinate;
    const position = resolved.transform([x, y, z]);
    assert.ok(position);
    // Local ellipsoidal metric, well defined near the polar sample as well.
    const residual = Math.hypot((position[0] - control.expected[0]) * 111320 * Math.cos(control.expected[1] * Math.PI / 180),
      (position[1] - control.expected[1]) * 111320);
    t.diagnostic(`native PROJ sample residual: ${residual.toFixed(9)} metres`);
    assert.ok(residual < control.sampleToleranceMetres, `${residual} m`);
    assert.equal(position[2], control.expected[2], 'Z is retained, never claimed converted');
    assert.equal(resolved.operation.accuracy.conversionMetres, null);
    assert.equal(resolved.operation.trustedForAnalysis, false);
    if (control.requiresGrid) {
      assert.ok(resolved.operation.provenance.grids.includes(control.requiresGrid));
      assert.deepEqual(resolved.operation.provenance.datumShifts, ['as-defined', 'as-defined']);
    }
  });
}

it('grid-dependent operation refuses unavailable bytes even when unknown accuracy is allowed (#13091)', async () => {
  const result = await geo.resolveTransformOperation({
    source: { crs: { epsg: 28992 }, vertical: { datum: 'source-height', unitToMetres: 1 } },
    target: { crs: { epsg: 4258 }, vertical: { datum: 'source-height', unitToMetres: 1 } },
    requestedToleranceMetres: 0.001, accuracyPolicy: 'allow-unestablished',
  }, geo.createCrsEngine());
  assert.deepEqual(result, { kind: 'refused', reason: 'required-grid-unavailable' });
});

it('dateline transforms preserve each side and refuse a point outside its source zone (#13091)', async () => {
  const operation = await geo.resolveTransformOperation({
    source: { crs: { epsg: 32660 }, vertical: { datum: 'source-height', unitToMetres: 1 } },
    target: { crs: { epsg: 4326 }, vertical: { datum: 'source-height', unitToMetres: 1 } },
    requestedToleranceMetres: 0.001, accuracyPolicy: 'allow-unestablished',
  });
  assert.equal(operation.kind, 'supported');
  if (operation.kind !== 'supported') return;
  assert.equal(operation.transform([845121.9459099497, 0, 12]), null, '180.1 longitude lies outside zone60 area after wrapping');
});
