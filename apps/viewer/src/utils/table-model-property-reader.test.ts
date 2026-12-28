/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { PropertyTableBuilder, PropertyValueType, QuantityTableBuilder, QuantityType } from '@ifc-lite/data';
import { buildTabularDataStore, IfcParser } from '@ifc-lite/parser';
import { tabularFixtureTables, WALL } from '../test/tabular-store-fixture.js';
import { snapshotPropertyOverlay } from '../lib/ids/property-overlay-snapshot.js';
import { createModelMutationView } from './model-mutation-view.js';

it('leaves nothing behind when a property or quantity is added and deleted in a table model without properties or quantities (#14977)', () => {
  const tables = tabularFixtureTables();
  const properties = new PropertyTableBuilder(tables.strings).build();
  const quantities = new QuantityTableBuilder(tables.strings).build();
  const store = buildTabularDataStore({ ...tables, properties, quantities }, {
    schemaVersion: 'IFC4', source: new ArrayBuffer(0), fileSize: 0, parseTime: 0,
    lengthUnitScale: 1, lengthUnitSource: 'declared',
  });
  const view = createModelMutationView(store, 'table-model');

  view.setProperty(WALL, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);
  assert.equal(snapshotPropertyOverlay(view).length, 1, 'IDS sees the added value');
  view.deleteProperty(WALL, 'Pset_WallCommon', 'FireRating');

  view.setQuantity(WALL, 'Qto_WallBaseQuantities', 'NetSideArea', 12.5, QuantityType.Area);
  assert.equal(view.hasChanges(), true, 'overlay sees the added quantity');
  view.deleteQuantity(WALL, 'Qto_WallBaseQuantities', 'NetSideArea');

  assert.deepEqual(snapshotPropertyOverlay(view), [], 'IDS judges the element as loaded');
  assert.deepEqual(view.getEffectiveChanges(), [], 'the edit list is empty');
  assert.equal(view.hasChanges(), false, 'there is nothing to export or publish');
});

it('connects the property reader from the start in the viewer setup so normal edits, detaches, and renames never trigger blind-edit refusal (#14977)', async () => {
  const gx = '1Ce0tO3vL7gR2pN6mS4aX1';
  const go = '1Ce0tO3vL7gR2pN6mS4aO1';
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','2026-12-26T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);
#10=IFCWALL('2Z2BGIG3j5fRzbeoRb82W1',$,'W1',$,$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('A',$,IFCIDENTIFIER('a'),$);
#21=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);
#22=IFCPROPERTYSET('${gx}',$,'X',$,(#20,#21));
#23=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bX1',$,$,$,(#10),#22);
#24=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('k'),$);
#25=IFCPROPERTYSET('${go}',$,'O',$,(#24));
#26=IFCRELDEFINESBYPROPERTIES('2Df1uP4wM8hS3qO7nT5bO1',$,$,$,(#10),#25);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer);

  const v1 = createModelMutationView(store, 'viewer-1');
  assert.equal(v1.hasPropertyBase(), true, 'viewer setup attaches the property reader immediately');
  v1.setProperty(10, 'X', 'A', 'n', PropertyValueType.Label);
  v1.deletePropertySet(10, 'X', { globalId: gx });
  v1.setProperty(10, 'X', 'A', 'n', PropertyValueType.Label);
  assert.doesNotThrow(() => v1.refuseBlindEdits(10));

  const v2 = createModelMutationView(store, 'viewer-2');
  v2.setProperty(10, 'X', 'A', 'n', PropertyValueType.Label);
  v2.createPropertySet(10, 'X', [{ name: 'C', value: 'c', type: PropertyValueType.Label }]);
  v2.renameProperty([10], { psetName: 'X' }, { psetName: 'Y' });
  assert.doesNotThrow(() => v2.refuseBlindEdits(10));

  const v3 = createModelMutationView(store, 'viewer-3');
  v3.renameProperty([10], { psetName: 'O', propName: 'K' }, { psetName: 'X', propName: 'K' });
  v3.renameProperty([10], { psetName: 'X' }, { psetName: 'O' });
  assert.doesNotThrow(() => v3.refuseBlindEdits(10));
});
