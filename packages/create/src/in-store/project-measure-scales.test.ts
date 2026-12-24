/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { declareProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import { projectMeasureScales } from './project-measure-scales.js';

it('takes a kind of unit a shared model does not know as SI, so elements can still be added to it (#14923)', () => {
  const store = { source: new Uint8Array(1), entityIndex: { byId: new Map(), byType: new Map() } } as unknown as IfcDataStore;
  declareProjectUnits(store.entityIndex, new Map([['AREAUNIT', { symbol: 'mm²', siScale: 1e-6 }]]));
  expect(projectMeasureScales(store)).toEqual({ areaUnitScale: 1e-6, volumeUnitScale: 1, planeAngleUnitScale: 1 });
});
