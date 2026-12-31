/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { regionalContextRequest } from './regionalContextDescriptor.js';

// #13091: user descriptors select fixed adapters, never arbitrary remote URLs.
test('regional descriptor admits only fixed provider requests',()=>{
  const source={type:'IfcLiteContextSource',version:1,provider:'3dbag',bagId:'NL.IMBAG.Pand.1655100000500568'};
  assert.deepEqual(regionalContextRequest(source),{provider:'3dbag',bagId:source.bagId});
  for(const extra of [{url:'https://example.org/private'},{headers:{Authorization:'secret'}},{version:2},{bagId:'../other'}]) {
    assert.throws(()=>regionalContextRequest({...source,...extra}));
  }
  assert.deepEqual(regionalContextRequest({type:'IfcLiteContextSource',version:1,provider:'copernicus-pilot',bounds:[7,46,7.1,46.1]}),{provider:'copernicus-pilot',bounds:[7,46,7.1,46.1]});
  assert.throws(()=>regionalContextRequest({type:'IfcLiteContextSource',version:1,provider:'copernicus-pilot',bounds:[7,NaN,8,47]}));
});

for (const [land, provider, bounds] of [['Dutch', 'pdok-ahn', [84560, 447560, 84590, 447590]], ['Austrian', 'bev-als', [4794126, 2808668, 4794326, 2808868]],
  ['NYC', 'nyc-3dep', [585502, 4511177, 585805, 4511490]],
  ['Austrian (Trieste heights)', 'bev-als-trieste', [4794126, 2808668, 4794326, 2808868]], ['Austrian (Wiener Null)', 'bev-als-vienna', [4794126, 2808668, 4794326, 2808868]]] as const) test(`the ${land} terrain is admitted as terrain only`, () => {
  const source = { type: 'IfcLiteContextSource', version: 1, provider, layer: 'terrain', bounds: [...bounds] };
  assert.doesNotThrow(() => regionalContextRequest(source), 'the provider is known');
  assert.deepEqual(regionalContextRequest(source), { provider, layer: 'terrain', bounds: source.bounds });
  assert.throws(() => regionalContextRequest({ ...source, layer: 'buildings' }), /does not supply this layer/);
  assert.throws(() => regionalContextRequest({ ...source, url: 'https://example.org' }), /Invalid regional area descriptor/);
});

for (const [label, provider] of [['Wiener Null', 'vienna-blocks'], ['Trieste heights', 'vienna-blocks-trieste']] as const) test(`Vienna blocks (${label}) are admitted as buildings only`, () => {
  const source = { type: 'IfcLiteContextSource', version: 1, provider, layer: 'buildings', bounds: [1700, 340_700, 1800, 340_800] };
  assert.deepEqual(regionalContextRequest(source), { provider, layer: 'buildings', bounds: source.bounds });
  assert.throws(() => regionalContextRequest({ ...source, layer: 'terrain' }), /does not supply this layer/);
  assert.throws(() => regionalContextRequest({ ...source, url: 'https://example.org' }), /Invalid regional area descriptor/);
});

test('prepared footprint descriptor bounds the site and never admits a URL or path #13091', () => {
  const source = { type: 'IfcLiteContextSource', version: 1, provider: 'prepared-footprints', bounds: [8, 47, 8.01, 47.01], targetCrs: 'EPSG:32632' };
  assert.deepEqual(regionalContextRequest(source), { provider: 'prepared-footprints', bounds: source.bounds, targetCrs: source.targetCrs });
  for (const extra of [{ url: 'file:///secret' }, { manifest: '/operator/private' }, { bounds: [-180, -90, 180, 90] },
    { bounds: [8, 47, 9, 48] }, { bounds: [NaN, 47, 8.01, 47.01] }, { targetCrs: 'local' }]) {
    assert.throws(() => regionalContextRequest({ ...source, ...extra }));
  }

  const sparseGrid = { minE: 0, minN: 0, maxE: 100, maxN: 100, cols: 2, rows: 2, heights: [410, null, 410, null] };
  const parsedGridReq = regionalContextRequest({ ...source, groundGrid: sparseGrid });
  assert.equal(parsedGridReq.provider, 'prepared-footprints');
  if (parsedGridReq.provider === 'prepared-footprints') {
    assert.deepEqual(parsedGridReq.groundGrid, sparseGrid);
  }
  assert.throws(() => regionalContextRequest({ ...source, groundGrid: { ...sparseGrid, heights: [null, null, null, null] } }));
  const maskedGrid = { minE: 0, minN: 0, maxE: 100, maxN: 100, cols: 3, rows: 2, heights: [410, 410, 410, 410, 410, 410], cellCovered: [true, false] };
  const parsedMasked = regionalContextRequest({ ...source, groundGrid: maskedGrid });
  assert.equal(parsedMasked.provider, 'prepared-footprints');
  if (parsedMasked.provider === 'prepared-footprints') {
    assert.deepEqual(parsedMasked.groundGrid, maskedGrid);
  }
  const namedGrid = { ...sparseGrid, verticalCrs: 'EPSG:5701', sourceDatasetId: 'ea-lidar-composite-dtm-1m-cog' };
  const parsedNamed = regionalContextRequest({ ...source, groundGrid: namedGrid });
  assert.ok(parsedNamed.provider === 'prepared-footprints');
  assert.deepEqual(parsedNamed.groundGrid, namedGrid);
  for (const sourceDatasetId of [7, '', 'https://example.com/terrain']) {
    assert.throws(() => regionalContextRequest({ ...source, groundGrid: { ...namedGrid, sourceDatasetId } }));
  }
  assert.throws(() => regionalContextRequest({ ...source, groundGrid: { ...maskedGrid, cellCovered: [true] } }));
  assert.throws(() => regionalContextRequest({ ...source, groundGrid: { ...maskedGrid, cellCovered: [false, false] } }));
});
