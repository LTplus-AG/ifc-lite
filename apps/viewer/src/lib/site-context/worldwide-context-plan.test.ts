/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { regionalContextRequest } from '@/hooks/ingest/regionalContextDescriptor';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import {
  boundsAroundWgs84,
  buildElevationRequestFile,
  buildFootprintRequestFile,
  clearWorldwideContextPlanCache,
} from './worldwide-context-plan';
import { canFreezeContextModel } from './site-context-freeze-export';

test('worldwide request builders produce canonical IfcLiteContextSource descriptors', async () => {
  const bounds = boundsAroundWgs84(139.767, 35.681, 500);
  assert.ok(bounds[0] < bounds[2]);
  assert.ok(bounds[1] < bounds[3]);

  const elevFile = buildElevationRequestFile(bounds);
  const elevReq = regionalContextRequest(JSON.parse(await elevFile.text()));
  assert.deepEqual(elevReq, { provider: 'copernicus-pilot', bounds });

  const fpFile = buildFootprintRequestFile(bounds, 'EPSG:32654');
  const fpReq = regionalContextRequest(JSON.parse(await fpFile.text()));
  assert.deepEqual(fpReq, { provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32654' });

  const fp3dFile = buildFootprintRequestFile(bounds, 'EPSG:32654', 'estimated');
  const fp3dReq = regionalContextRequest(JSON.parse(await fp3dFile.text()));
  assert.deepEqual(fp3dReq, { provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32654', massing: 'estimated' });

  const groundGrid = { minE: 458000, minN: 5438000, maxE: 459000, maxN: 5439000, cols: 2, rows: 2, heights: [110, 111, 112, 113], verticalCrs: 'EPSG:3855' };
  const fpSeatedFile = buildFootprintRequestFile(bounds, 'EPSG:32632', 'estimated', groundGrid);
  const fpSeatedReq = regionalContextRequest(JSON.parse(await fpSeatedFile.text()));
  assert.deepEqual(fpSeatedReq, { provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32632', massing: 'estimated', groundGrid });

  assert.throws(() => regionalContextRequest({
    type: 'IfcLiteContextSource', version: 1, provider: 'prepared-footprints', bounds, targetCrs: 'EPSG:32632',
    groundGrid: { ...groundGrid, heights: [110] },
  }), /ground grid/i);

  clearWorldwideContextPlanCache();
});

test('freeze guard permits offline packaging only when every source allows offline, export, and cache', () => {
  const makeInfo = (
    offline: 'allow' | 'unknown' | 'deny',
    exp: 'allow' | 'unknown' | 'deny',
    cache: 'allow' | 'unknown' | 'deny' = 'allow',
  ): SiteContextModelInfo => ({
    kind: 'terrain',
    complete: true,
    origin: [0, 0, 0],
    attribution: [],
    issues: [],
    heightAssumed: false,
    snapshot: {
      frame: { crs: 'EPSG:32654', verticalCrs: 'EPSG:3855', origin: [0, 0, 0], axes: 'east-north-up', unit: 'metre' },
      coverage: { status: 'complete', requestedExtent: null, receivedExtent: null, reasons: [] },
      sources: [{
        id: 'src',
        providerId: 'copernicus',
        datasetId: 'dsm',
        release: '2024',
        frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
        operation: { kind: 'converted', description: 'test', accuracyMetres: null },
        rights: { display: 'allow', analysis: 'allow', export: exp, offline, cache },
        provenance: {},
      }],
    },
  });
  assert.equal(canFreezeContextModel(makeInfo('allow', 'allow', 'allow')), true);
  assert.equal(canFreezeContextModel(makeInfo('unknown', 'allow', 'allow')), false);
  assert.equal(canFreezeContextModel(makeInfo('allow', 'deny', 'allow')), false);
  assert.equal(canFreezeContextModel(makeInfo('allow', 'allow', 'unknown')), false);
  assert.equal(canFreezeContextModel(makeInfo('allow', 'allow', 'deny')), false);
  assert.equal(canFreezeContextModel(undefined), false);
});
