/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { createRemoteOverlayEntity } from './remote-entity-create.js';
import { entityForPath, registerEntityMaps } from './entity-paths.js';
import { deleteRemoteOverlayEntity } from './remote-entity-delete.js';
import { applyRemoteAttribute, isUnchangedRemoteAttribute } from './mutation-bridge.js';

/** Create and fill at once, as for a change that adds one entity. */
function create(...args: Parameters<typeof createRemoteOverlayEntity>): boolean {
  const write = createRemoteOverlayEntity(...args);
  write?.();
  return write !== null;
}

const MODEL = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCCARTESIANPOINT((1.,2.,3.));
#3=IFCWALL($,$,'Source wall',$,$,$,$,$,$);ENDSEC;END-ISO-10303-21;`;

test('remote entity creation preserves path identity and rejects invalid IFC classes (#5008)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);
  const view = new MutablePropertyView(store.properties, 'room');
  const path = '/m0/0000000000000000000002';

  assert.equal(create(store, view, path, 'DefinitelyNotIfc', {}), false);
  assert.equal(view.getNewEntities().length, 0);

  assert.equal(create(store, view, path, 'IfcWall', { Name: 'Remote wall' }), true);
  const created = view.getNewEntities()[0];
  assert.equal(created.attributes[0], '0000000000000000000002');
  assert.equal(entityForPath(store, path), created.expressId);

  assert.equal(deleteRemoteOverlayEntity(store, undefined, created.expressId), false);
  assert.equal(entityForPath(store, path), created.expressId, 'missing view must retain the resolvable path');
  assert.equal(deleteRemoteOverlayEntity(store, view, created.expressId), true);
  assert.equal(view.isDeleted(created.expressId), true);
  assert.equal(entityForPath(store, path), null);

  const newEntityCount = view.getNewEntities().length;
  const spoofedSourcePath = '/m0/ifc-lite-ref-3';
  assert.equal(create(store, view, spoofedSourcePath, 'IfcWall', {
    Name: 'Caller-owned wall',
  }), true);
  const spoofed = view.getNewEntities().at(-1);
  assert.ok(spoofed);
  assert.notEqual(spoofed.expressId, 3, 'a user-controlled IfcRoot GlobalId is not source identity');
  assert.equal(entityForPath(store, spoofedSourcePath), spoofed.expressId);

  const sourcePath = '/m0/ifc-lite-ref-2';
  assert.equal(create(store, view, sourcePath, 'IfcCartesianPoint', {
    'bsi::ifc::prop::Coordinates': [4, 5, 6],
  }, undefined, 2), true);
  assert.equal(entityForPath(store, sourcePath), 2);
  assert.equal(
    view.getNewEntities().length,
    newEntityCount + 1,
    'materialization binds the existing source instead of duplicating it',
  );
});

test('remote entity creation rebinds a path whose previous owner is tombstoned (#5008)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);
  const view = new MutablePropertyView(store.properties, 'room');
  const path = '/m0/0000000000000000000099';

  assert.equal(create(store, view, path, 'IfcWall', { Name: 'First wall' }), true);
  const first = view.getNewEntities()[0];
  view.deleteEntity(first.expressId);
  assert.equal(entityForPath(store, path), first.expressId, 'local deletion retains the outbound path mapping');

  assert.equal(create(store, view, path, 'IfcWall', { Name: 'Recreated wall' }), true);
  const recreated = view.getNewEntities().find((entity) => entity.expressId !== first.expressId);
  assert.ok(recreated);
  assert.equal(view.isDeleted(first.expressId), true);
  assert.equal(view.isDeleted(recreated.expressId), false);
  assert.equal(entityForPath(store, path), recreated.expressId, 'the live recreation owns the room path');
  assert.equal(
    [...(view.getPositionalMutationsForEntity(recreated.expressId)?.values() ?? [])].includes('Recreated wall'),
    true,
    'initial attributes apply to the recreated live entity',
  );
});

test('remote entity creation surfaces rejected initial references (#5008)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);
  const view = new MutablePropertyView(store.properties, 'room');
  const rejected: string[] = [];

  assert.equal(create(
    store,
    view,
    '/m0/0000000000000000000003',
    'IfcRelAggregates',
    { 'bsi::ifc::prop::RelatingObject': { 'ifc-lite::entityPath': '/m0/missing' } },
    (reason) => rejected.push(reason),
  ), true);
  assert.deepEqual(rejected, ['unresolved room reference: /m0/missing']);
});

test('remote entity creation allocates above a reconstructed store whose byId is empty (#5008)', async () => {
  const parsed = await new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer);
  // A recipient's reconstructed IFCX store carries its entities only in the
  // entity table (`buildIfcxDataStore`); the STEP byte index stays empty.
  const store = { ...parsed, entityIndex: { byId: new Map(), byType: new Map() } } as typeof parsed;
  const idToPath = new Map([[1, '/m0/0000000000000000000001'], [2, '/m0/ifc-lite-ref-2'], [3, '/m0/ifc-lite-ref-3']]);
  registerEntityMaps(store, idToPath, new Map([...idToPath].map(([id, path]) => [path, id])));
  const view = new MutablePropertyView(store.properties, 'room');
  const path = '/m0/0000000000000000000042';

  assert.equal(create(store, view, path, 'IfcWall', { Name: 'Peer wall' }), true);
  const created = view.getNewEntities()[0];
  assert.ok(created.expressId > 3, `overlay id ${created.expressId} must clear the reconstructed range`);
  assert.equal(entityForPath(store, path), created.expressId);
  assert.equal(entityForPath(store, '/m0/0000000000000000000001'), 1, 'base entity keeps its path');
});

test('source materialization accepts unchanged structured STEP values while still rejecting edits and overrides (#14891)', async () => {
  const step = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('Room A'),$);
#11=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#12=IFCPROPERTYLISTVALUE('Tags',$,(IFCLABEL('A'),IFCLABEL('B')),$);
#13=IFCPROPERTYSINGLEVALUE('$',$,IFCLABEL('x'),$);ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer);
  const view = new MutablePropertyView(store.properties, 'room');
  const rejected: string[] = [];
  const onRejected = (reason: string) => rejected.push(reason);

  assert.equal(create(store, view, '/m0/ifc-lite-ref-10', 'IfcPropertySingleValue', {
    'bsi::ifc::class': { code: 'IfcPropertySingleValue' },
    'bsi::ifc::prop::Name': 'Reference',
    'bsi::ifc::prop::Description': null,
    'bsi::ifc::prop::NominalValue': ['IFCLABEL', 'Room A'],
    'bsi::ifc::prop::Unit': null,
  }, onRejected, 10), true);
  assert.equal(create(store, view, '/m0/ifc-lite-ref-11', 'IfcPropertySingleValue', {
    'bsi::ifc::class': { code: 'IfcPropertySingleValue' },
    'bsi::ifc::prop::Name': 'IsExternal',
    'bsi::ifc::prop::Description': null,
    'bsi::ifc::prop::NominalValue': ['IFCBOOLEAN', '.F.'],
    'bsi::ifc::prop::Unit': null,
  }, onRejected, 11), true);
  assert.equal(create(store, view, '/m0/ifc-lite-ref-12', 'IfcPropertyListValue', {
    'bsi::ifc::class': { code: 'IfcPropertyListValue' },
    'bsi::ifc::prop::Name': 'Tags',
    'bsi::ifc::prop::Description': null,
    'bsi::ifc::prop::ListValues': [['IFCLABEL', 'A'], ['IFCLABEL', 'B']],
    'bsi::ifc::prop::Unit': null,
  }, onRejected, 12), true);
  assert.equal(create(store, view, '/m0/ifc-lite-ref-13', 'IfcPropertySingleValue', {
    'bsi::ifc::class': { code: 'IfcPropertySingleValue' },
    'bsi::ifc::prop::Name': { literal: '$' },
    'bsi::ifc::prop::Description': null,
    'bsi::ifc::prop::NominalValue': ['IFCLABEL', 'x'],
    'bsi::ifc::prop::Unit': null,
  }, onRejected, 13), true);

  assert.deepEqual(rejected, []);
  assert.equal(view.getNewEntities().length, 0);
  assert.equal(entityForPath(store, '/m0/ifc-lite-ref-10'), 10);
  assert.equal(entityForPath(store, '/m0/ifc-lite-ref-11'), 11);
  assert.equal(entityForPath(store, '/m0/ifc-lite-ref-12'), 12);
  assert.equal(entityForPath(store, '/m0/ifc-lite-ref-13'), 13);
  assert.equal(view.getAttributeMutationsForEntity(10).some(({ name }) => name === 'NominalValue'), false);
  assert.equal(view.getAttributeMutationsForEntity(12).some(({ name }) => name === 'ListValues'), false);
  assert.equal(view.getAttributeMutationsForEntity(13).length, 0);
  assert.equal(isUnchangedRemoteAttribute(view, store, 10, 'bsi::ifc::prop::NominalValue', ['IFCLABEL', 'Room A']), true);
  assert.equal(isUnchangedRemoteAttribute(view, store, 13, 'bsi::ifc::prop::Name', { literal: '$' }), true);

  // Modified values, unprefixed keys, non-IFC adds, update mismatches, and local overrides must still reject.
  assert.equal(
    applyRemoteAttribute(view, store, 10, 'bsi::ifc::prop::NominalValue', ['IFCLABEL', 'Changed']),
    'no IFC slot for structured attribute NominalValue',
  );
  assert.equal(
    applyRemoteAttribute(view, store, 10, 'NominalValue', ['IFCLABEL', 'Room A']),
    'no IFC slot for structured attribute NominalValue',
  );
  assert.equal(
    applyRemoteAttribute(view, store, 10, 'custom::meta', { k: 1 }),
    'no IFC slot for structured attribute custom::meta',
  );
  assert.equal(
    applyRemoteAttribute(view, store, 10, 'bsi::ifc::prop::NominalValue', ['IFCLABEL', 'Room A'], {
      value: ['IFCLABEL', 'Other'],
    }),
    'no IFC slot for structured attribute NominalValue',
  );
  assert.equal(
    applyRemoteAttribute(view, store, 13, 'bsi::ifc::prop::Name', { literal: 'other' }),
    'no IFC slot for structured attribute Name',
  );
  view.setAttribute(10, 'NominalValue', 'local');
  assert.equal(isUnchangedRemoteAttribute(view, store, 10, 'bsi::ifc::prop::NominalValue', ['IFCLABEL', 'Room A']), false);
  assert.equal(
    applyRemoteAttribute(view, store, 10, 'bsi::ifc::prop::NominalValue', ['IFCLABEL', 'Room A']),
    'no IFC slot for structured attribute NominalValue',
  );
});
