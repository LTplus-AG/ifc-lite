/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { clearSavedSiteContextDrapes, applySiteContextVisualStyle } from '@/lib/site-context/apply-lookdev-style';
import type { TerrainImageryDrape } from '@/lib/terrain-imagery/drape-state';
import { useViewerStore } from '@/store';
import { resolve } from '@/i18n/registry';
import { act } from 'react';
import { cleanup, render } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { SiteContextCard } from './SiteContextCard';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); clearSavedSiteContextDrapes(); useViewerStore.setState(initial, true); });

function Card() {
  const model = useViewerStore((s) => s.models.get('terrain'));
  return model ? <SiteContextCard model={model} /> : null;
}

test('the card lists the terrain\'s own image only while a style shows it', () => {
  const bounds = { min: { x: 0, y: 0, z: -50 }, max: { x: 80, y: 10, z: 0 } };
  const mesh: MeshData = {
    expressId: 1, color: [1, 1, 1, 1], positions: new Float32Array([0, 0, -10, 40, 0, -25, 80, 0, -40]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), uvs: new Float32Array(6),
    textureRef: { textureId: -3, url: 'ortho.tif', repeatS: false, repeatT: false },
  };
  const drape: TerrainImageryDrape = {
    sourceName: 'ortho.tif', source: 'file', placement: 'GeoTIFF', imageCrs: 'EPSG:2056', imageCrsSource: 'GeoTIFF', reprojected: false,
    projection: { crs: 'EPSG:2056', origin: [0, 0], axisU: [1, 0], axisV: [0, 1], extent: [80, 50], imageSize: [80, 50], deviationPx: 0 },
    totalVertices: 3, coveredVertices: 3, textureId: -3, flatColour: [0.5, 0.5, 0.5], displayedGsd: 1,
  };
  const model = {
    ...fixtureModel('terrain'), visible: true, terrainImagery: drape,
    geometryResult: {
      meshes: [mesh], totalVertices: 3, totalTriangles: 1,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    },
  };
  useViewerStore.setState({ models: new Map([[model.id, model]]), siteContextVisualStyle: 'satellite-natural' });
  useViewerStore.getState().registerSiteContextModel(model.id, { kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0] });
  const card = render(<Card />);
  const listed = () => card.textContent?.includes('ortho.tif') ?? false;
  assert.ok(listed(), 'the image is listed while it shows');
  act(() => applySiteContextVisualStyle('architectural-clay'));
  assert.ok(!listed(), 'the image is not listed under a style that takes it off');
  act(() => applySiteContextVisualStyle('satellite-natural'));
  assert.ok(listed(), 'the image is listed again once Natural brings it back');
});

test('the card offers the image again when ground has lost it, without a change of style (#14906)', () => {
  const piece = (expressId: number, draped: boolean): MeshData => ({
    expressId, color: [1, 1, 1, 1], positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
    uvs: new Float32Array(6), ...(draped ? { textureRef: { textureId: -3, url: 'a', repeatS: false, repeatT: false } } : {}),
  });
  const skirt = ({ uvs: _uvs, ...rest }: MeshData): MeshData => rest;
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const show = (meshes: MeshData[]) => act(() => useViewerStore.setState({ models: new Map([['terrain', {
    ...fixtureModel('terrain'), geometryResult: { meshes, totalVertices: 3, totalTriangles: 1,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false } },
  }]]) }));
  show([piece(1, true)]);
  const attribution = { datasetId: 'a', text: 'swisstopo', licence: 'x', termsUrl: 'https://example.org', restrictions: [], termsVerifiedOn: '2026-01-01' };
  useViewerStore.getState().registerSiteContextModel('terrain', {
    kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0], planBox: [0, 0, 1, 1],
    imagery: { attribution, groundSampleDistance: 0.25 },
  });
  const card = render(<Card />);
  const offered = () => [...card.querySelectorAll('button')].some((button) => button.textContent === resolve('siteContext.card.drape'));
  assert.ok(!offered(), 'all of the ground has its image');
  show([piece(1, true), skirt(piece(2, false))]);
  assert.ok(!offered(), 'a skirt never has one');
  show([piece(1, true), piece(2, false)]);
  assert.ok(offered(), 'one piece has lost it');
  show([piece(1, false)]);
  assert.ok(offered(), 'all of the ground has lost it');
  show([]);
  assert.ok(!offered(), 'there is no ground to put it on');
  act(() => useViewerStore.getState().updateSiteContextModel('terrain', { imagery: undefined }));
  assert.ok(!offered(), 'nor is there when the image was switched off');
  show([skirt(piece(2, false))]);
  assert.ok(!offered(), 'a skirt alone is no ground');
  show([piece(1, false)]);
  assert.ok(offered(), 'ground without an image can get one');
});
