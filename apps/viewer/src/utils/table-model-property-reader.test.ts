/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { PropertyTableBuilder, PropertyValueType, QuantityTableBuilder, QuantityType, StringTable } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { snapshotPropertyOverlay } from '../lib/ids/property-overlay-snapshot.js';
import { createModelMutationView } from './model-mutation-view.js';

it('leaves nothing behind when a property or quantity is added and deleted in a table model without properties or quantities (#14977)', () => {
  const strings = new StringTable();
  const properties = new PropertyTableBuilder(strings).build();
  const quantities = new QuantityTableBuilder(strings).build();
  const store = { source: new Uint8Array(0), sourceKind: 'tabular', schemaVersion: 'IFC4', properties, quantities } as unknown as IfcDataStore;
  const view = createModelMutationView(store, 'table-model');

  view.setProperty(7, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);
  assert.equal(snapshotPropertyOverlay(view).length, 1, 'IDS sees the added value');
  view.deleteProperty(7, 'Pset_WallCommon', 'FireRating');

  view.setQuantity(7, 'Qto_WallBaseQuantities', 'NetSideArea', 12.5, QuantityType.Area);
  assert.equal(view.hasChanges(), true, 'overlay sees the added quantity');
  view.deleteQuantity(7, 'Qto_WallBaseQuantities', 'NetSideArea');

  assert.deepEqual(snapshotPropertyOverlay(view), [], 'IDS judges the element as loaded');
  assert.deepEqual(view.getEffectiveChanges(), [], 'the edit list is empty');
  assert.equal(view.hasChanges(), false, 'there is nothing to export or publish');
});
