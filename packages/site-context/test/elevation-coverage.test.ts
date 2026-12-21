/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as context from '../src/index.js';
import type { ElevationWindowGrid } from '../src/providers/elevation-types.js';

const available = existsSync(new URL('../../tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url));
const bounds: [number, number, number, number] = [7.205, 46.785, 7.215, 46.795];
function grid(): ElevationWindowGrid {
  const frame = { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null,
    verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] as ['east', 'north', 'up'] };
  return { width: 3, height: 3, origin: [7.2, 46.8], spacing: [.01, -.01], elevations: new Float32Array(9).fill(800),
    nodata: new Uint8Array(9), frame, sampling: { imageIndex: 1, pixelInterpretation: 'point',
      resampling: 'none', overviewResampling: 'provider-average', haloClipped: false },
    source: { id: 'control-grid', url: 'https://example.org/control.tif', etag: '"control"', byteLength: 100,
      revision: 'control1', kind: 'DSM', bounds: [7, 46, 8, 47], frame,
      rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
      attribution: 'Control grid', modifiedAttribution: null, liabilityNotice: null, noticeClauses: [],
      termsUrl: 'https://example.org/terms', rightsConditions: [], accuracyMetres: null,
      uncertainty: ['Control samples only'], acquisition: null, overviewResampling: 'provider-average' } };
}

// #13091: actual Rust WASM partitioning consumes only decoded-sample evidence.
it.skipIf(!available)('certifies a fully decoded surface within pixel centres, not the catalog rectangle', async () => {
  const result = await context.planElevationWindowCoverage(bounds, grid(), 'frame3855/DSM');
  expect(result).toEqual({ complete: true, issues: [], patches: [{ bounds, sourceId: 'control-grid' }] });
});

it.skipIf(!available)('retains baseline for nodata, clipped halos and unreceived edge regions', async () => {
  for (const change of ['nodata', 'halo', 'extent', 'nonfinite']) {
    const value = grid();
    if (change === 'nodata') value.nodata[4] = 1;
    if (change === 'halo') value.sampling.haloClipped = true;
    if (change === 'extent') value.origin = [7.1, 46.7];
    if (change === 'nonfinite') value.elevations[4] = NaN;
    const result = await context.planElevationWindowCoverage(bounds, value, 'frame3855/DSM');
    expect(result.complete).toBe(false);
    expect(result.patches).toEqual([{ bounds, sourceId: null }]);
  }
});
