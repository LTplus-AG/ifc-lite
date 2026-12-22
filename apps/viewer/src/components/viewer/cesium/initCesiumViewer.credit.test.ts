/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Cesium from 'cesium';
import { setupCesiumDataSource, type SetupCesiumDataSourceParams } from './initCesiumViewer';

/**
 * Run the real data-source setup and return the credit the base map was given.
 * The test hooks replace `UrlTemplateImageryProvider` with a stand-in that only
 * records its options, so a custom base map's credit is read from there.
 */
async function baseMapCredit(
  source: Pick<SetupCesiumDataSourceParams, 'dataSource' | 'customBasemap'>,
): Promise<Cesium.Credit> {
  type BaseMap = { credit?: Cesium.Credit; options?: { credit: Cesium.Credit } };
  const added: BaseMap[] = [];
  const viewer = {
    scene: { globe: {} },
    imageryLayers: { addImageryProvider: (provider: BaseMap) => { added.push(provider); } },
  };
  await setupCesiumDataSource({
    ...source,
    Cesium,
    viewer: viewer as unknown as SetupCesiumDataSourceParams['viewer'],
    lifetime: {} as SetupCesiumDataSourceParams['lifetime'],
    customTilesetUrl: null,
    isCancelled: () => false,
    t: ((key: string) => key) as SetupCesiumDataSourceParams['t'],
    onBasemapWarning: () => {},
    onTileset: () => {},
    onBasemapErrorListener: () => {},
  });
  assert.equal(added.length, 1);
  const credit = added[0].credit ?? added[0].options?.credit;
  assert.ok(credit, 'the base map has no credit');
  return credit;
}

test('OSM Map shows its OpenStreetMap credit without a click', async () => {
  const credit = await baseMapCredit({ dataSource: 'osm-map', customBasemap: null });
  assert.match(credit.html, /openstreetmap\.org\/copyright.*OpenStreetMap<\/a> contributors/);
  assert.equal(credit.showOnScreen, true);
});

test('a custom base map shows its provider credit without a click', async () => {
  const credit = await baseMapCredit({
    dataSource: 'custom',
    customBasemap: {
      protocol: 'xyz',
      url: 'https://tiles.example.org/{z}/{x}/{y}.png',
      credit: 'Example Mapping Agency',
      creditUrl: 'https://example.org/licence',
    },
  });
  assert.match(credit.html, /example\.org\/licence.*Example Mapping Agency/);
  assert.equal(credit.showOnScreen, true);
});
