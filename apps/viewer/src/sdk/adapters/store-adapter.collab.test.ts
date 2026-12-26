/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { before, describe, it } from 'node:test';
import { createStore } from 'zustand/vanilla';
import { recordMutationBatch } from '@/store/slices/mutation-history-replay.js';
import assert from 'node:assert/strict';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import {
  EntityTableBuilder,
  PropertyTableBuilder,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  StringTable,
} from '@ifc-lite/data';
import type { ViewerState } from '@/store';
import { buildIfcxDataStore } from '@/hooks/ingest/viewerModelIngest.js';
import {
  pathForGuid,
  registerEntityMaps,
  registerEntityPath,
  registerStoreSlot,
  unregisterEntityPath,
  pathForEntity,
} from '@/lib/collab/entity-paths.js';
import { deleteRemoteOverlayEntity } from '@/lib/collab/remote-entity-delete.js';
import { createStoreAdapter } from './store-adapter.js';
import { mirrorStoreOverlayDelta, snapshotOverlay } from './store-adapter-cost.js';

const MODEL = 'model';
let dataStore: IfcDataStore;
let ifc2x3Store: IfcDataStore;
let ifc5Store: IfcDataStore;
let actualIfcxStore: IfcDataStore;

before(async () => {
  const step = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('store.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;', 'DATA;',
    "#1=IFCPROJECT('0project000000000000000',$,'Project',$,$,$,$,$,$);",
    "#2=IFCWALL('0wall000000000000000000',$,'Existing',$,$,$,$,$,.NOTDEFINED.);",
    '#3=IFCCARTESIANPOINT((1.,2.,3.));',
    'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const bytes = new TextEncoder().encode(step);
  dataStore = await new IfcParser().parseColumnar(bytes.slice().buffer);
  const strings = new StringTable();
  const entityBuilder = new EntityTableBuilder(1, strings);
  entityBuilder.add(1, 'IfcWall', '0room000000000000000000', 'Room wall', '', '');
  actualIfcxStore = buildIfcxDataStore({
    fileSize: 0,
    parseTime: 0,
    strings,
    entities: entityBuilder.build(),
    properties: new PropertyTableBuilder(strings).build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships: new RelationshipGraphBuilder().build(),
  }, new ArrayBuffer(0));
  registerStoreSlot(actualIfcxStore, { slotId: 'm0', pathPrefix: '/m0' });
  registerEntityMaps(
    actualIfcxStore,
    new Map([[1, '/m0/0room000000000000000000']]),
    new Map([['/m0/0room000000000000000000', 1]]),
  );
  const ifc2x3 = step.replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC2X3'));");
  const ifc2x3Bytes = new TextEncoder().encode(ifc2x3);
  ifc2x3Store = await new IfcParser().parseColumnar(ifc2x3Bytes.slice().buffer);
  ifc5Store = Object.create(dataStore) as IfcDataStore;
  Object.defineProperty(ifc5Store, 'schemaVersion', { value: 'IFC5' });
});

const STOREY_MODEL = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('storey.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj000000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#9=IFCUNITASSIGNMENT((#91));',
  '#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey0000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');
/** Fresh per test: the store's entity↔path map cache would otherwise leak one test's registrations into the next. */
async function parseStoreyStore(): Promise<IfcDataStore> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STOREY_MODEL).slice().buffer);
  registerStoreSlot(store, { slotId: 'm0', pathPrefix: '/m0' });
  return store;
}

type MirrorCall = { kind: 'create' | 'remove' | 'attribute'; args: unknown[] };

function roomAttribute(call: MirrorCall | undefined, name: string): unknown {
  assert.ok(call, 'the adapter must publish the room record');
  const attributes = call.args[5];
  assert.ok(attributes !== null && typeof attributes === 'object', 'the room record must carry attributes');
  return Reflect.get(attributes, name);
}

function fixture(
  canEdit = true,
  modelStore = dataStore,
  canMirrorCreate?: () => boolean,
  scope: 'shared' | 'single' | 'private' = 'shared',
) {
  const view = new MutablePropertyView(modelStore.properties, MODEL);
  const calls: MirrorCall[] = [];
  const state = {
    models: new Map([[MODEL, { id: MODEL, ifcDataStore: modelStore }]]),
    activeModelId: MODEL,
    ifcDataStore: modelStore,
    collabRoomId: scope === 'single' ? null : 'room',
    collabRoomModels: scope === 'shared'
      ? new Map([[MODEL, { slotId: 'm0', pathPrefix: '/m0' }]])
      : new Map(),
    mutationViews: new Map([[MODEL, view]]),
    getMutationView: (modelId: string) => modelId === MODEL ? view : null,
    canCollabEdit: () => canEdit,
    editEnabled: true,
    mirrorEntityCreate: (...args: unknown[]) => {
      calls.push({ kind: 'create', args });
      if (canMirrorCreate?.() ?? true) {
        registerEntityPath(modelStore, args[1] as number, pathForGuid(modelStore, args[3] as string));
      }
    },
    mirrorEntityRemove: (...args: unknown[]) => {
      calls.push({ kind: 'remove', args });
      unregisterEntityPath(modelStore, args[1] as number);
    },
    mirrorAttributeEdit: (...args: unknown[]) => calls.push({ kind: 'attribute', args }),
  } as unknown as ViewerState;
  // #6232 / #6760: builders publish through real writable mutation history.
  const store = createStore<ViewerState>((set) => ({
    ...state,
    undoStacks: new Map(), redoStacks: new Map(), dirtyModels: new Set(),
    mutationBatchTags: new Map(), mutationVersion: 0,
    changeSets: new Map(), activeChangeSetId: null,
    recordMutationBatch: (modelId, mutations, batchId) => recordMutationBatch(set, modelId, mutations, batchId),
  }));
  return { adapter: createStoreAdapter(store), calls, view, state: store.getState(), store };
}

describe('bim.store collaboration mirroring (#5008)', () => {
  it('mirrors generic create, positional update, and remove primitives', () => {
    const { adapter, calls } = fixture();
    const created = adapter.addEntity(MODEL, {
      type: 'IFCWALL',
      attributes: ['0created000000000000000', null, 'Created', null, null, null, null, null, '.NOTDEFINED.'],
    });
    adapter.setPositionalAttribute(created, 2, 'Renamed');
    assert.equal(adapter.removeEntity(created), true);

    const createArgs = calls.find(call => call.kind === 'create')?.args ?? [];
    // The class spelling depends on whether the SDK's type normaliser is
    // installed (it is in the app); the mirrored identity must not.
    assert.deepEqual([createArgs[0], createArgs[1], String(createArgs[2]).toUpperCase(), createArgs[3]], [
      MODEL, created.expressId, 'IFCWALL', '0created000000000000000',
    ]);
    assert.equal(
      roomAttribute(calls.find(call => call.kind === 'create'), 'bsi::ifc::prop::Name'),
      'Created',
    );
    assert.ok(calls.some(call => call.kind === 'attribute'
      && call.args[1] === created.expressId
      && call.args[2] === 'bsi::ifc::prop::Name'
      && call.args[3] === 'Renamed'));
    assert.deepEqual(calls.at(-1), { kind: 'remove', args: [MODEL, created.expressId] });
  });

  it('gives same-express-ID non-roots collision-safe room identities before mirroring attributes', () => {
    const { adapter, calls } = fixture();
    const created = adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Rate', null, 12.5, null, null, null, null, null, null, null],
    });
    const peer = fixture();
    const peerCreated = peer.adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Rate', null, 12.5, null, null, null, null, null, null, null],
    });

    const roomKey = calls[0]?.args[3];
    const peerRoomKey = peer.calls[0]?.args[3];
    assert.equal(created.expressId, peerCreated.expressId);
    assert.match(String(roomKey), /^ifc-lite-store-[0-9a-f-]{36}$/);
    assert.match(String(peerRoomKey), /^ifc-lite-store-[0-9a-f-]{36}$/);
    assert.notEqual(roomKey, peerRoomKey);
    assert.equal(
      roomAttribute(calls[0], 'bsi::ifc::prop::AppliedValue'),
      12.5,
    );
  });

  it('rejects an existing or locally claimed GlobalId before mutating the overlay', () => {
    const { adapter, calls, view } = fixture();
    const attributes = ['0created000000000000000', null, 'Created', null, null, null, null, null, '.NOTDEFINED.'];
    adapter.addEntity(MODEL, { type: 'IFCWALL', attributes });
    const count = view.getMutations().length;

    assert.throws(() => adapter.addEntity(MODEL, { type: 'IFCWALL', attributes }), /already exists/);
    assert.throws(() => adapter.addEntity(MODEL, {
      type: 'IFCWALL',
      attributes: ['0wall000000000000000000', null, 'Duplicate source', null, null, null, null, null, '.NOTDEFINED.'],
    }), /already exists/);
    assert.equal(view.getMutations().length, count);
    assert.equal(calls.filter(call => call.kind === 'create').length, 1);
  });

  it('releases a locally claimed GlobalId when its overlay entity is removed', () => {
    const { adapter } = fixture();
    const attributes = ['0reusable000000000000000', null, 'First', null, null, null, null, null, '.NOTDEFINED.'];
    const first = adapter.addEntity(MODEL, { type: 'IFCWALL', attributes });
    assert.equal(adapter.removeEntity(first), true);
    assert.doesNotThrow(() => adapter.addEntity(MODEL, { type: 'IFCWALL', attributes }));
  });

  it('allows a tombstoned source GlobalId to be reused', () => {
    const { adapter } = fixture();
    assert.equal(adapter.removeEntity({ modelId: MODEL, expressId: 2 }), true);
    assert.doesNotThrow(() => adapter.addEntity(MODEL, {
      type: 'IFCWALL',
      attributes: ['0wall000000000000000000', null, 'Replacement', null, null, null, null, null, '.NOTDEFINED.'],
    }));
  });

  it('allows GlobalId reuse after a peer removes the overlay entity', () => {
    const { adapter, view } = fixture();
    const attributes = ['0remote00000000000000000', null, 'First', null, null, null, null, null, '.NOTDEFINED.'];
    const first = adapter.addEntity(MODEL, { type: 'IFCWALL', attributes });
    assert.equal(deleteRemoteOverlayEntity(dataStore, view, first.expressId), true);
    assert.doesNotThrow(() => adapter.addEntity(MODEL, { type: 'IFCWALL', attributes }));
  });

  it('rejects a GlobalId already claimed by a reconstructed room path', () => {
    const { adapter, view } = fixture(true, actualIfcxStore);
    const count = view.getMutations().length;
    assert.throws(() => adapter.addEntity(MODEL, {
      type: 'IFCWALL',
      attributes: ['0room000000000000000000', null, 'Duplicate room entity'],
    }), /already exists/);
    assert.equal(view.getMutations().length, count);
  });

  it('removes a reconstructed IFCX base entity whose STEP index is empty', () => {
    registerEntityMaps(
      actualIfcxStore,
      new Map([[1, '/m0/0room000000000000000000']]),
      new Map([['/m0/0room000000000000000000', 1]]),
    );
    const { adapter, calls, view } = fixture(true, actualIfcxStore);

    assert.equal(adapter.removeEntity({ modelId: MODEL, expressId: 1 }), true);
    assert.equal(view.isDeleted(1), true);
    assert.deepEqual(calls.at(-1), { kind: 'remove', args: [MODEL, 1] });
  });

  it('rejects GlobalId edits because room identity is path-keyed', () => {
    const { adapter, view } = fixture();
    const first = adapter.addEntity(MODEL, { type: 'IFCWALL', attributes: [
      '0first00000000000000000', null, 'First', null, null, null, null, null, '.NOTDEFINED.',
    ] });
    const before = view.getMutations().length;
    assert.throws(() => adapter.setPositionalAttribute(first, 0, '0second0000000000000000'), /immutable/);
    assert.equal(view.getMutations().length, before, 'a rejected identity edit cannot mutate the overlay');
  });

  for (const scope of ['single', 'private'] as const) {
    it(`keeps GlobalId mutable for a ${scope}-user model outside the shared room`, () => {
      const { adapter, view } = fixture(true, dataStore, undefined, scope);
      adapter.setPositionalAttribute({ modelId: MODEL, expressId: 2 }, 0, `0${scope}00000000000000000`);
      assert.equal(
        view.getPositionalMutationsForEntity(2)?.get(0),
        `0${scope}00000000000000000`,
      );
    });

    it(`skips room reference traversal when adding to a ${scope}-user model`, () => {
      const references = Array.from({ length: 5_000 }, () => '#4');
      const { adapter, calls } = fixture(true, dataStore, undefined, scope);

      assert.doesNotThrow(() => adapter.addEntity(MODEL, {
        type: 'IFCBOOLEANRESULT',
        attributes: ['.UNION.', references, references],
      }));
      assert.equal(calls.length, 0, 'a non-room create must not traverse or encode room references');
    });
  }

  it('preserves structured create and positional values on the collaboration wire', () => {
    const { adapter, calls } = fixture();
    const point = adapter.addEntity(MODEL, { type: 'IFCCARTESIANPOINT', attributes: [[1, 2, 3]] });
    assert.deepEqual(
      roomAttribute(calls[0], 'bsi::ifc::prop::Coordinates'),
      [1, 2, 3],
    );
    const typed = { typed: { type: 'IfcLengthMeasure', value: 4 } };
    adapter.setPositionalAttribute(point, 0, typed);
    assert.deepEqual(calls.at(-1), {
      kind: 'attribute',
      args: [MODEL, point.expressId, 'bsi::ifc::prop::Coordinates', typed],
    });
  });

  it('registers a stable room identity before editing and removing a source GUID-less entity', () => {
    const { adapter, calls } = fixture();
    const point = { modelId: MODEL, expressId: 3 };
    adapter.setPositionalAttribute(point, 0, [4, 5, 6]);
    assert.deepEqual(calls[0]?.args.slice(0, 4), [MODEL, 3, 'IFCCARTESIANPOINT', 'ifc-lite-ref-3']);
    assert.equal(calls[0]?.args[6], 3, 'source identity is explicit metadata, not inferred from the path');
    assert.deepEqual(calls.filter(call => call.kind === 'attribute').at(-1), {
      kind: 'attribute', args: [MODEL, 3, 'bsi::ifc::prop::Coordinates', [4, 5, 6]],
    });
    assert.equal(adapter.removeEntity(point), true);
    assert.deepEqual(calls.at(-1), { kind: 'remove', args: [MODEL, 3] });
  });

  it('registers every cyclic source path before publishing reference attributes', () => {
    const cyclicStore = Object.create(dataStore) as IfcDataStore;
    Object.defineProperty(cyclicStore, 'getEntity', {
      value: (expressId: number) => expressId === 3
        ? { expressId, type: 'IfcBooleanResult', attributes: ['.UNION.', '#4', '#4'] }
        : expressId === 4
          ? { expressId, type: 'IfcBooleanResult', attributes: ['.UNION.', '#3', '#3'] }
          : undefined,
    });
    const { adapter, calls } = fixture(true, cyclicStore, () => true);

    adapter.setPositionalAttribute({ modelId: MODEL, expressId: 3 }, 1, '#4');

    const creates = calls.filter(call => call.kind === 'create');
    assert.equal(creates.length, 2);
    assert.deepEqual(creates.map(call => call.args[5]), [{}, {}]);
    const attributes = calls.filter(call => call.kind === 'attribute');
    assert.deepEqual(
      attributes.find(call => call.args[1] === 3
        && call.args[2] === 'bsi::ifc::prop::FirstOperand')?.args[3],
      { 'ifc-lite::entityPath': '/ifc-lite-ref-4' },
    );
    assert.deepEqual(
      attributes.find(call => call.args[1] === 4
        && call.args[2] === 'bsi::ifc::prop::FirstOperand')?.args[3],
      { 'ifc-lite::entityPath': '/ifc-lite-ref-3' },
    );
  });

  it('retries source mirroring after collaboration is initially unavailable', () => {
    let available = false;
    const { adapter, calls } = fixture(true, ifc2x3Store, () => available);
    const point = { modelId: MODEL, expressId: 3 };

    adapter.setPositionalAttribute(point, 0, [4, 5, 6]);
    available = true;
    adapter.setPositionalAttribute(point, 0, [7, 8, 9]);

    const creates = calls.filter(call => call.kind === 'create');
    assert.equal(creates.length, 2);
    assert.deepEqual(creates[0]?.args.slice(0, 4), [MODEL, 3, 'IFCCARTESIANPOINT', 'ifc-lite-ref-3']);
    assert.deepEqual(creates[1]?.args.slice(0, 4), [MODEL, 3, 'IFCCARTESIANPOINT', 'ifc-lite-ref-3']);
    assert.ok(calls.some(call => call.kind === 'attribute'
      && call.args[1] === 3
      && call.args[2] === 'bsi::ifc::prop::Coordinates'));
  });

  it('retries an unregistered overlay reference before encoding its path', () => {
    let available = false;
    const retryStore = Object.create(dataStore) as IfcDataStore;
    const { adapter, calls } = fixture(true, retryStore, () => available);
    const referenced = adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Base', null, null, null, null, null, null, null, null, null],
    });
    available = true;
    adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Total', null, null, null, null, null, null, null, '.ADD.', [`#${referenced.expressId}`]],
    });

    const retried = calls.filter(call => call.kind === 'create' && call.args[1] === referenced.expressId);
    assert.equal(retried.length, 2, 'the pre-room overlay entity must be published again');
    const parent = calls.filter(call => call.kind === 'create').at(-1);
    const components = roomAttribute(parent, 'bsi::ifc::prop::Components');
    assert.deepEqual(components, [{
      'ifc-lite::entityPath': pathForGuid(retryStore, retried[1]?.args[3] as string),
    }]);
  });

  it('attempts to publish a new entity even when its referenced room entity is unavailable', () => {
    const retryStore = Object.create(dataStore) as IfcDataStore;
    const { adapter, calls } = fixture(true, retryStore, () => false);

    const created = adapter.addEntity(MODEL, {
      type: 'IFCAPPLIEDVALUE',
      attributes: ['Total', null, '#3', null, null, null, null, null, null, null],
    });

    assert.ok(calls.some(call => call.kind === 'create' && call.args[1] === created.expressId));
  });

  it('publishes pending positional overrides when retrying overlay materialization', () => {
    let available = false;
    const retryStore = Object.create(dataStore) as IfcDataStore;
    const { adapter, calls } = fixture(true, retryStore, () => available);
    const created = adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Original', null, 1, null, null, null, null, null, null, null],
    });
    adapter.setPositionalAttribute(created, 2, 2);

    available = true;
    adapter.setPositionalAttribute(created, 0, 'Renamed');

    const retryValue = calls.filter(call => call.kind === 'attribute'
      && call.args[1] === created.expressId
      && call.args[2] === 'bsi::ifc::prop::AppliedValue').at(-1);
    assert.equal(retryValue?.args[3], 2);
  });

  it('materializes references introduced by pending positional overrides', () => {
    let available = false;
    const retryStore = Object.create(dataStore) as IfcDataStore;
    const { adapter, calls } = fixture(true, retryStore, () => available);
    const referenced = adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Base', null, 1, null, null, null, null, null, null, null],
    });
    const owner = adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Total', null, null, null, null, null, null, null, null, null],
    });
    adapter.setPositionalAttribute(owner, 9, [`#${referenced.expressId}`]);
    const unavailableCallCount = calls.length;

    available = true;
    adapter.setPositionalAttribute(owner, 0, 'Renamed');

    const retryCalls = calls.slice(unavailableCallCount);
    const referencedCreate = retryCalls.find(call => call.kind === 'create'
      && call.args[1] === referenced.expressId);
    assert.ok(referencedCreate);
    const components = retryCalls.find(call => call.kind === 'attribute'
      && call.args[1] === owner.expressId
      && call.args[2] === 'bsi::ifc::prop::Components');
    assert.deepEqual(components?.args[3], [{
      'ifc-lite::entityPath': pathForGuid(retryStore, referencedCreate.args[3] as string),
    }]);
  });

  it('does not materialize a stale pending reference when the triggering edit replaces it', () => {
    let available = false;
    const retryStore = Object.create(dataStore) as IfcDataStore;
    const { adapter, calls } = fixture(true, retryStore, () => available);
    const referenced = adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Old component', null, 1, null, null, null, null, null, null, null],
    });
    const owner = adapter.addEntity(MODEL, {
      type: 'IFCCOSTVALUE',
      attributes: ['Total', null, null, null, null, null, null, null, null, null],
    });
    adapter.setPositionalAttribute(owner, 9, [`#${referenced.expressId}`]);
    const unavailableCallCount = calls.length;

    available = true;
    adapter.setPositionalAttribute(owner, 9, null);

    const retryCalls = calls.slice(unavailableCallCount);
    assert.ok(!retryCalls.some(call => call.kind === 'create' && call.args[1] === referenced.expressId));
    assert.deepEqual(retryCalls.at(-1), {
      kind: 'attribute', args: [MODEL, owner.expressId, 'bsi::ifc::prop::Components', null],
    });
  });

  it('suffixes a source materialization path already owned by a live room entity', () => {
    const collisionStore = Object.create(dataStore) as IfcDataStore;
    const { adapter, calls } = fixture(true, collisionStore, () => true);
    adapter.addEntity(MODEL, {
      type: 'IFCWALL',
      attributes: ['ifc-lite-ref-3', null, 'Path owner', null, null, null, null, null, '.NOTDEFINED.'],
    });
    adapter.setPositionalAttribute({ modelId: MODEL, expressId: 3 }, 0, [4, 5, 6]);

    const sourceCreate = calls.find(call => call.kind === 'create' && call.args[1] === 3);
    assert.equal(sourceCreate?.args[3], 'ifc-lite-ref-3-1');
    assert.equal(sourceCreate?.args[6], 3);
  });

  it('leaves out a list of the file that is too long to follow, and publishes the edit (#14773)', () => {
    const broadStore = Object.create(dataStore) as IfcDataStore;
    const references = Array.from({ length: 5_000 }, () => '#4');
    Object.defineProperty(broadStore, 'getEntity', {
      value: (expressId: number) => expressId === 3
        ? { expressId, type: 'IfcBooleanResult', attributes: ['.UNION.', references, references] }
        : expressId === 4
          ? { expressId, type: 'IfcCartesianPoint', attributes: [[0, 0, 0]] }
          : undefined,
    });
    const { adapter, calls } = fixture(true, broadStore, () => true);

    adapter.setPositionalAttribute({ modelId: MODEL, expressId: 3 }, 1, '#4');
    const sent = calls.flatMap((call) => call.kind === 'attribute' && call.args[1] === 3 ? [call.args[2]] : []);
    assert.ok(sent.includes('bsi::ifc::prop::FirstOperand'));
    assert.ok(!sent.includes('bsi::ifc::prop::SecondOperand'));
  });

  it('publishes one step that adds more records than the bound for the file allows (#14743)', async () => {
    const { view, calls, store } = fixture(true, await parseStoreyStore());
    const before = snapshotOverlay(view), modelStore = store.getState().ifcDataStore!;
    const editor = new StoreEditor(modelStore, view);
    const create = (type: string, attributes: Parameters<typeof editor.addEntity>[1]) => editor.addEntity(type, attributes).expressId;
    const lines = new Map(Array.from({ length: 4_000 }, () => {
      const points = [0, 1].map(x => create('IFCCARTESIANPOINT', [[x, 0]]));
      return [create('IFCPOLYLINE', [points.map(id => `#${id}`)]), points] as const;
    }));
    mirrorStoreOverlayDelta(store, MODEL, editor, modelStore, before, 'modelling');
    assert.equal(calls.filter(call => call.kind === 'create').length, 12_000);
    const published = new Map(calls.filter(call => call.kind === 'attribute' && call.args[2] === 'bsi::ifc::prop::Points')
      .map(call => [call.args[1], call.args[3]]));
    assert.equal(published.size, lines.size);
    for (const [line, points] of lines) {
      assert.deepEqual(published.get(line), points.map(id => ({ 'ifc-lite::entityPath': pathForEntity(modelStore, id) })));
    }
  });

  describe('an edited list of a record of the file that the room does not have yet (#14773)', () => {
    const lineStore = () => {
      const store = Object.create(dataStore) as IfcDataStore;
      Object.defineProperty(store, 'getEntity', {
        value: (expressId: number) => expressId === 3
          ? { expressId, type: 'IfcPolyline', attributes: [[4, 4]] }
          : expressId === 4
            ? { expressId, type: 'IfcCartesianPoint', attributes: [[0, 0, 0]] }
            : undefined,
      });
      return store;
    };
    const boundary = { type: 'IFCARBITRARYCLOSEDPROFILEDEF', attributes: ['.AREA.', null, '#3'] };

    it('is published as long as it is', () => {
      const { adapter, calls, view } = fixture(true, lineStore(), () => true);
      view.setPositionalAttribute(3, 0, Array.from({ length: 5_000 }, () => '#4'));
      adapter.addEntity(MODEL, boundary);
      const sent = calls.find((call) => call.kind === 'attribute' && call.args[1] === 3 && call.args[2] === 'bsi::ifc::prop::Points');
      assert.equal((sent?.args[3] as unknown[] | undefined)?.length, 5_000);
    });

    it('is refused when it refers to nothing', () => {
      const { adapter, calls, view } = fixture(true, lineStore(), () => true);
      view.setPositionalAttribute(3, 0, ['#4', '#999']);
      assert.throws(() => adapter.addEntity(MODEL, boundary), /Points of #3 refers to #999/);
      assert.deepEqual(calls, []);
    });
  });

  for (const scope of ['single', 'private'] as const) {
    it(`skips room source traversal for a ${scope}-user model`, () => {
      const broadStore = Object.create(dataStore) as IfcDataStore;
      const references = Array.from({ length: 5_000 }, () => '#4');
      Object.defineProperty(broadStore, 'getEntity', {
        value: (expressId: number) => expressId === 3
          ? { expressId, type: 'IfcBooleanResult', attributes: ['.UNION.', references, references] }
          : expressId === 4
            ? { expressId, type: 'IfcCartesianPoint', attributes: [[0, 0, 0]] }
            : undefined,
      });
      const { adapter, calls } = fixture(true, broadStore, undefined, scope);

      assert.doesNotThrow(() => adapter.setPositionalAttribute(
        { modelId: MODEL, expressId: 3 }, 1, '#4',
      ));
      assert.equal(
        calls.filter(call => call.kind === 'create').length,
        0,
        'a non-room edit must not materialize room entities',
      );
    });
  }

  it('uses IFC2X3 positional names and mirrors undefined as an explicit clear', () => {
    const { adapter, calls } = fixture(true, ifc2x3Store);
    const created = adapter.addEntity(MODEL, {
      type: 'IFCAPPROVALRELATIONSHIP',
      attributes: ['#1', '#2'],
    });

    assert.deepEqual(calls[0]?.args[5], {
      'bsi::ifc::prop::RelatedApproval': { 'ifc-lite::entityPath': '/0project000000000000000' },
      'bsi::ifc::prop::RelatingApproval': { 'ifc-lite::entityPath': '/0wall000000000000000000' },
    });
    adapter.setPositionalAttribute(created, 0, '#2');
    adapter.setPositionalAttribute(created, 0, undefined);
    const edits = calls.filter(call => call.kind === 'attribute');
    assert.deepEqual(edits, [
      {
        kind: 'attribute',
        args: [
          MODEL,
          created.expressId,
          'bsi::ifc::prop::RelatedApproval',
          { 'ifc-lite::entityPath': '/0wall000000000000000000' },
        ],
      },
      { kind: 'attribute', args: [MODEL, created.expressId, 'bsi::ifc::prop::RelatedApproval', null] },
    ]);
  });

  it('encodes STEP references as stable room paths before mirroring', () => {
    const { adapter, calls } = fixture();
    adapter.addEntity(MODEL, { type: 'IFCRELAGGREGATES', attributes: [
      '0relation000000000000000', null, null, null, '#1', ['#2'],
    ] });
    const attributes = calls.find(call => call.kind === 'create')?.args[5] as Record<string, unknown>;
    assert.deepEqual(attributes['bsi::ifc::prop::RelatingObject'], {
      'ifc-lite::entityPath': '/0project000000000000000',
    });
    assert.deepEqual(attributes['bsi::ifc::prop::RelatedObjects'], [{
      'ifc-lite::entityPath': '/0wall000000000000000000',
    }]);
  });

  it('encodes entity-valued branches of mixed SELECT attributes', () => {
    const { adapter, calls } = fixture(true, dataStore, () => true);
    adapter.addEntity(MODEL, {
      type: 'IFCAPPLIEDVALUE',
      attributes: ['Rate', null, '#3', null, null, null, null, null, null, null],
    });
    const appliedValue = calls.at(-1);
    assert.ok(appliedValue);
    assert.deepEqual(
      (appliedValue.args[5] as Record<string, unknown>)['bsi::ifc::prop::AppliedValue'],
      { 'ifc-lite::entityPath': '/ifc-lite-ref-3' },
    );
  });

  it('preserves scalar typed branches of mixed SELECT attributes', () => {
    const { adapter, calls } = fixture(true, dataStore, () => true);
    const scalar = { typed: { type: 'IfcLabel', value: '#3' } };
    adapter.addEntity(MODEL, {
      type: 'IFCAPPLIEDVALUE',
      attributes: ['Rate', null, scalar, null, null, null, null, null, null, null],
    });
    const appliedValue = calls.at(-1);
    assert.ok(appliedValue);
    assert.deepEqual(
      (appliedValue.args[5] as Record<string, unknown>)['bsi::ifc::prop::AppliedValue'],
      scalar,
    );
    assert.equal(calls.filter(call => call.kind === 'create').length, 1);
  });

  it('uses cross-schema reference metadata for IFC5 collaboration stores', () => {
    const { adapter, calls } = fixture(true, ifc5Store);
    adapter.addEntity(MODEL, { type: 'IFCRELAGGREGATES', attributes: [
      '0relation000000000000001', null, null, null, '#1', ['#2'],
    ] });
    const attributes = calls.find(call => call.kind === 'create')?.args[5] as Record<string, unknown>;
    assert.deepEqual(attributes['bsi::ifc::prop::RelatingObject'], {
      'ifc-lite::entityPath': '/0project000000000000000',
    });
    assert.deepEqual(attributes['bsi::ifc::prop::RelatedObjects'], [{
      'ifc-lite::entityPath': '/0wall000000000000000000',
    }]);
  });

  it('preserves reference-shaped strings in text-typed slots', () => {
    const { adapter, calls } = fixture();
    adapter.addEntity(MODEL, {
      type: 'IFCWALL',
      attributes: ['0text000000000000000000', null, '#2', null, null, null, null, null, '.NOTDEFINED.'],
    });
    const attributes = calls.find(call => call.kind === 'create')?.args[5] as Record<string, unknown>;
    assert.equal(attributes['bsi::ifc::prop::Name'], '#2');
  });

  it('publishes every entity an in-store builder creates into the room', async () => {
    const { adapter, calls, view, store } = fixture(true, await parseStoreyStore());
    const wall = adapter.addWall(MODEL, 30, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3 });
    const created = view.getNewEntities().map((entity) => entity.expressId);
    assert.ok(created.includes(wall.expressId));
    assert.ok(created.length > 1, 'a wall builder emits placement, profile, solid and containment records');
    assert.deepEqual(store.getState().undoStacks.get(MODEL), view.getMutations(), 'all builder writes enter real mutation history');
    assert.equal(new Set(store.getState().mutationBatchTags.values()).size, 1, 'the authored graph is one Undo batch');

    const mirrored = calls.filter(call => call.kind === 'create').map(call => call.args[1]);
    for (const expressId of created) {
      assert.ok(mirrored.includes(expressId), `overlay entity #${expressId} must be mirrored`);
    }
    // The wall's own record carries its GlobalId as room identity; the
    // containment rel references the storey by its existing room path.
    const wallCall = calls.find(call => call.kind === 'create' && call.args[1] === wall.expressId);
    assert.equal(wallCall?.args[2], 'IfcWall');
    assert.equal(wallCall?.args[3], view.getNewEntity(wall.expressId)?.attributes[0]);
    const relating = calls.find(call => call.kind === 'attribute'
      && call.args[2] === 'bsi::ifc::prop::RelatingStructure');
    assert.deepEqual(relating?.args[3], { 'ifc-lite::entityPath': '/m0/0storey0000000000000000' });
  });

  it('fails loudly when a builder result cannot be published to the room', async () => {
    const { adapter, view, store } = fixture(true, await parseStoreyStore(), () => false);
    assert.throws(
      () => adapter.addWall(MODEL, 30, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3 }),
      /bim\.store: the new modelling entities could not be published/,
    );
    assert.equal(view.getNewEntities().length, 0, 'failed publication leaves no local builder records');
    assert.equal(view.getMutations().length, 0, 'failed publication leaves no local journal');
    assert.equal(store.getState().undoStacks.size, 0, 'failed publication creates no Undo history');
  });

  it('leaves builder results local outside a shared room', async () => {
    const { adapter, calls, view } = fixture(true, await parseStoreyStore(), undefined, 'single');
    const wall = adapter.addWall(MODEL, 30, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3 });
    assert.ok(view.getNewEntity(wall.expressId));
    assert.deepEqual(calls, []);
  });

  it('rejects read-only room writes before touching the local overlay', () => {
    const { adapter, calls, view } = fixture(false);
    assert.throws(() => adapter.addEntity(MODEL, { type: 'IFCWALL', attributes: [] }), /read-only/);
    assert.throws(() => adapter.setPositionalAttribute({ modelId: MODEL, expressId: 2 }, 2, 'Blocked'), /read-only/);
    assert.throws(() => adapter.removeEntity({ modelId: MODEL, expressId: 2 }), /read-only/);
    const builders: Array<readonly [string, () => unknown]> = [
      ['addColumn', () => adapter.addColumn(MODEL, 1, {} as never)],
      ['addWall', () => adapter.addWall(MODEL, 1, {} as never)],
      ['addSlab', () => adapter.addSlab(MODEL, 1, {} as never)],
      ['addBeam', () => adapter.addBeam(MODEL, 1, {} as never)],
      ['addDoor', () => adapter.addDoor(MODEL, 1, {} as never)],
      ['addWindow', () => adapter.addWindow(MODEL, 1, {} as never)],
      ['addSpace', () => adapter.addSpace(MODEL, 1, {} as never)],
      ['addRoof', () => adapter.addRoof(MODEL, 1, {} as never)],
      ['addPlate', () => adapter.addPlate(MODEL, 1, {} as never)],
      ['addMember', () => adapter.addMember(MODEL, 1, {} as never)],
    ];
    for (const [operation, invoke] of builders) {
      assert.throws(invoke, new RegExp(`bim\\.store\\.${operation}.*read-only`));
    }
    assert.equal(view.getMutations().length, 0);
    assert.deepEqual(calls, []);
  });

  it('refuses script create and delete while Edit mode is off (#5901)', () => {
    const { adapter, calls, view, state } = fixture();
    state.editEnabled = false;
    assert.throws(() => adapter.addEntity(MODEL, { type: 'IFCWALL', attributes: [] }), /Turn on Edit mode/);
    assert.throws(() => adapter.removeEntity({ modelId: MODEL, expressId: 2 }), /Turn on Edit mode/);
    assert.equal(view.getMutations().length, 0);
    assert.deepEqual(calls, []);
  });
});
