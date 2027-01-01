/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: the viewer reads the georeference of a later project with that project's length unit. Every project of
 * these files states the same map position in its own unit; only one of them is georeferenced.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import { extractGeoreferencingOnDemand, IfcParser, type IfcDataStore, type MapConversion } from '@ifc-lite/parser';
import { file, LATER, METRES, project } from '../../../../../packages/parser/test/support/georef-projects.js';
import { getEffectiveGeoreference } from './effective-georef';
import { georefCompletion } from './complete-position';
import { georefEditRefusal } from './georef-edit-refusal';
import { mergeEffectiveGeoref } from '@/components/viewer/properties/georef-authoring';
import { isReadOnlyCoordinateOperation } from '@/components/viewer/properties/georef-notices';
import { changesGeoreferencing } from './georef-changes';
import { kmzSuggestsAbsoluteAltitude, modelHasGeoreference } from './kmz-export';
import { matchMapAbsoluteGeometry } from './map-absolute';
import { detectDoubleGeoreference } from './double-georeference';
import { createRoomSpatialContext, decodeRoomSpatialContext } from '../collab/room-spatial-context';

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
const ORDERS = [['m', 'mm'], ['mm', 'm']] as const;

describe('the viewer reads a later project georeference in its unit (#14634)', () => {
  it('effective georeference: the same size and place as the project alone, in either order', async () => {
    for (const georef of ['conversion', 'epset'] as const) {
      for (const [first, later] of ORDERS) {
        const alone = getEffectiveGeoreference(await parse(file(project(0, later, georef))))!;
        const joined = getEffectiveGeoreference(await parse(file(project(0, first), project(1, later, georef))))!;
        assert.equal(joined.lengthUnitScale, METRES[later], `${georef}: ${first} then ${later}`);
        const size = (g: typeof joined) => ((g.mapConversion!.scale ?? 1) * (g.projectedCRS!.mapUnitScale ?? 1)) / g.lengthUnitScale;
        assert.ok(Math.abs(size(joined) - 1) < 1e-12 && Math.abs(size(alone) - 1) < 1e-12, `${size(joined)}, ${size(alone)}`);
        assert.equal(joined.mapConversion!.eastings * joined.projectedCRS!.mapUnitScale!, 2600000);
        assert.equal(joined.mapConversion!.eastings * joined.projectedCRS!.mapUnitScale!, alone.mapConversion!.eastings * alone.projectedCRS!.mapUnitScale!);
      }
    }
  });

  it('completing an edit states the map unit of the property sets of the project they belong to', async () => {
    const store = await parse(file(project(0, 'm'), project(1, 'mm', 'epset')));
    const mapUnit = georefCompletion(store, { projectedCRS: { name: 'EPSG:2056' } }).find((item) => item.field === 'mapUnit');
    assert.equal(mapUnit?.value, 'MILLIMETRE');
  });

  it('clearing a metre MapUnit of a later project in metres changes nothing in IFCX', async () => {
    const later = project(1, 'm', 'epset')
      .replace(`(#${LATER + 46}))`, `(#${LATER + 46},#${LATER + 49}))`)
      .concat(`\n#${LATER + 49}=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);`);
    const store = await parse(file(project(0, 'mm'), later));
    assert.equal(changesGeoreferencing(store, { projectedCRS: { mapUnit: '' } }, 'IFC5'), false);
  });

  it('KMZ reads the height of a later project in its unit', async () => {
    // 500 mm is no elevation: the geometry carries its height of 500 m.
    const later = project(1, 'mm', 'epset').replace('IFCLENGTHMEASURE(400000.)', 'IFCLENGTHMEASURE(500.)');
    const dataStore = await parse(file(project(0, 'm'), later));
    const bounds = { min: { x: 0, y: 500, z: 0 }, max: { x: 10, y: 510, z: 10 } };
    const coordinateInfo: CoordinateInfo = { originalBounds: bounds, shiftedBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
    const geometryResult: Pick<GeometryResult, 'coordinateInfo'> = { coordinateInfo };
    assert.equal(kmzSuggestsAbsoluteAltitude({ geometryResult: geometryResult as GeometryResult, dataStore, mutations: undefined }), true);
  });

  it('an edit does not put a model on the map whose project has an unreadable unit, and is refused', async () => {
    for (const georef of ['conversion', 'epset'] as const) {
      const store = await parse(file(project(0, 'm'), project(1, 'unreadable', georef)));
      const mutations = { mapConversion: { eastings: 2600010, northings: 1200020, orthogonalHeight: 430 } };
      const effective = getEffectiveGeoreference(store, undefined, mutations);
      assert.equal(effective?.projectedCRS?.name, 'EPSG:2056');
      assert.equal(effective?.mapConversion, undefined, georef);
      // KMZ merges the edit itself: it has no unit either.
      assert.equal(modelHasGeoreference(store, { ...mutations, projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' } }), false, georef);
      // Nor is it completed with a unit or a Scale that the file does not state.
      assert.deepEqual(georefCompletion(store, { ...mutations, projectedCRS: { name: 'EPSG:2056', mapUnit: 'MILLIMETRE' } }), [], georef);
      assert.deepEqual(georefCompletion(store, { projectedCRS: { name: 'EPSG:2056' } }), [], georef);
      const info = extractGeoreferencingOnDemand(store);
      assert.equal(mergeEffectiveGeoref(info, mutations, 1).mergedConversion, undefined);
      assert.equal(isReadOnlyCoordinateOperation(info), true);
      assert.equal(georefEditRefusal(store)?.message?.labelKey, 'properties.georef.check.notJudgedUnreadable');
    }
    // A readable unit, and a site whose latitude and longitude need none, stay editable.
    for (const store of [await parse(file(project(0, 'm'), project(1, 'mm', 'conversion'))), await parse(file(project(0, 'm'), project(1, 'unreadable', 'site')))]) {
      assert.equal(georefEditRefusal(store), null);
      assert.ok(getEffectiveGeoreference(store)?.mapConversion);
    }
  });

  it('a shared room carries the unit of the project the georeference belongs to', async () => {
    const store = await parse(file(project(0, 'm'), project(1, 'mm', 'conversion')));
    const context = decodeRoomSpatialContext(createRoomSpatialContext(store));
    assert.equal(context?.georeferencing?.projectLengthUnitScale, 0.001);
    assert.equal(context?.lengthUnitScale, 1);
  });
});

describe('#9480 reads the site anchor in the unit of the georeference (#14634)', () => {
  // The site of a later millimetre project repeats the anchor in metres; the geometry states the file's metres.
  const conversion: MapConversion = { id: 1, sourceCRS: 1, targetCRS: 2, eastings: 311988.181, northings: 5996148.565, orthogonalHeight: 0 };
  const [siteE, siteN] = [311988.18054 * 0.001, 5996148.56499 * 0.001];
  const bounds = { min: { x: siteE + 30, y: 0, z: -siteN }, max: { x: siteE + 30, y: 0, z: -siteN } };
  const inMetres: CoordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: true, lengthUnitScale: 1 };

  it('matches the mis-scaled anchor with the georeference unit', () => {
    assert.equal(matchMapAbsoluteGeometry(conversion, 1, inMetres), null);
    assert.deepEqual(matchMapAbsoluteGeometry(conversion, 1, inMetres, 0.001), { kind: 'unitMismatchedAnchor', anchorUnitRatio: 0.001 });
  });

  it('is what the double-georeference report reads', () => {
    assert.notEqual(detectDoubleGeoreference(conversion, { mapUnitScale: 1 }, inMetres, 0.001), null);
  });
});
