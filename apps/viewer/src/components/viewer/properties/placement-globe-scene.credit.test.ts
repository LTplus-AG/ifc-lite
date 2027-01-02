/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Cesium from 'cesium';
import type { Credit } from 'cesium';
import { useViewerStore } from '@/store';
import { StubViewer, stubViewers } from '@/test/cesium-stub';
import { openPlacementGlobe } from './placement-globe-scene';

test('the placement globe shows its OpenStreetMap credit without a click, on open terrain with ground-clamped pins', async () => {
  useViewerStore.setState({ cesiumDataSource: 'osm-map', cesiumIonToken: '' });
  const added: Array<{ label?: { heightReference?: unknown }; point?: { heightReference?: unknown } }> = [];
  // The shared stand-in has no camera, pins or clicks; the globe only needs them to exist here.
  Object.assign(StubViewer.prototype, {
    camera: { setView() {} },
    entities: { add: (entity: { label?: { heightReference?: unknown }; point?: { heightReference?: unknown } }) => { added.push(entity); return { id: `pin-${added.length}` }; } },
    screenSpaceEventHandler: { removeInputAction() {}, setInputAction() {} },
  });
  const globe = await openPlacementGlobe(
    document.createElement('div'),
    { modelId: 'm', crs: { id: 2, name: 'EPSG:2154', mapUnitScale: 1 }, lengthUnitScale: 1,
      conversion: { id: 3, sourceCRS: 1, targetCRS: 2, eastings: 0, northings: 0, orthogonalHeight: 0 } },
    () => {}, () => false, () => {},
  );
  assert.ok(globe);
  const [baseMap] = stubViewers[0].imageryProviders as Array<{ credit: Credit }>;
  assert.match(baseMap.credit.html, /openstreetmap\.org\/copyright.*OpenStreetMap<\/a> contributors/);
  assert.equal(baseMap.credit.showOnScreen, true);
  const terrain = stubViewers[0].terrainProvider as { credit?: Credit } | null;
  assert.match(terrain?.credit?.html ?? '', /Mapterhorn/, 'terrain needs no Cesium ion token');
  const cityPins = added.filter((entity) => entity.label);
  assert.ok(cityPins.length > 0, 'city pins were added');
  for (const pin of cityPins) {
    assert.equal(pin.label?.heightReference, Cesium.HeightReference.CLAMP_TO_GROUND);
    assert.equal(pin.point?.heightReference, Cesium.HeightReference.CLAMP_TO_GROUND);
  }
  globe.dispose();
});
