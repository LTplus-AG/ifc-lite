/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as streets from './streetscape-plan';

test('one control and drape source per kind in overlapping catalogue hints (#13883)', () => {
  const road: streets.StreetscapeLayer = {
    kind: 'road', features: [{ id: 'bgt', grade: 'at-grade', geometry: { type: 'LineString', coordinates: [[5.69, 50.85], [5.691, 50.85]] } }],
    status: 'received', reasons: [], attribution: [],
  };
  const empty = { ...road, features: [] };
  const gap = { ...empty, status: 'unknown' as const };
  const other = { ...road, features: [{ ...road.features[0], id: 'ign' }] };
  const water = { ...other, kind: 'water' as const };
  assert.deepEqual(streets.selectStreetLayers([road, other, water]), [road, water]);
  assert.deepEqual(streets.selectStreetLayers([gap, road, empty]), [road]);
  const outage = { ...gap, reasons: ['BGT timeout'] };
  const foreign = { ...empty, status: 'partial' as const, reasons: ['No IGN features'] };
  assert.deepEqual(streets.selectStreetLayers([outage, foreign]), [outage]);
  assert.deepEqual(streets.selectStreetLayers([outage, other]), [{ ...other, reasons: ['BGT timeout'] }]);
  const bounds: streets.StreetscapeBounds = [1, 2, 901, 902];
  const limited = streets.withQueryLimit(road, 'bgt', bounds, 450);
  assert.deepEqual(limited.limit, { provider: 'bgt', bounds, radius: 450 });
  assert.equal(limited.status, 'partial');
  assert.equal(streets.withQueryLimit(road, 'osm', bounds, 240).status, 'partial');
  assert.equal(streets.withQueryLimit(gap, 'osm', bounds, 240).status, 'unknown');
  assert.equal(streets.withQueryLimit(road, 'bgt', bounds).status, 'received');
});
