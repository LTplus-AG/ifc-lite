/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089: shared-room convergence, non-refusable remote attribute apply, and
 * 5-language refusal localization for set-record renames with pending edits.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { extractPropertiesOnDemand, IfcParser } from '@ifc-lite/parser';
import { registerLocale, setLocale } from '@/i18n/registry.js';
import { refusalFrom, shownRefusal } from '@/lib/refusal.js';
import { joiner, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { createModelMutationView } from '@/utils/model-mutation-view.js';
import { roomSymbolicSource } from './room-symbolic-source.js';
import { entityForPath, registerEntityPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, type RemoteApplyHandlers } from './mutation-bridge.js';
import { dispatchSetEvent } from './remote-apply-sets.js';
import { attachRemoteApply } from './remote-apply.js';
import { collabAttemptApis } from './session-attempt.js';

const docApi = collabAttemptApis(collab).doc;
const SLOT = roomSlotRef(0);
const WALL = '0wall00000000000000000';
const P1 = '0pset00000000000000011';
const P2 = '0pset00000000000000012';
const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('room-set-rename.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,$,$);",
  `#50=IFCWALL('${WALL}',$,'Wall',$,$,$,$,$,$);`,
  "#101=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);",
  "#102=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromP'),$);",
  `#11=IFCPROPERTYSET('${P1}',$,'P',$,(#101,#102));`,
  "#103=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromR'),$);",
  `#12=IFCPROPERTYSET('${P2}',$,'R',$,(#103));`,
  "#21=IFCRELDEFINESBYPROPERTIES('0relp00000000000000021',$,$,$,(#50),#11);",
  "#22=IFCRELDEFINESBYPROPERTIES('0relp00000000000000022',$,$,$,(#50),#12);",
  "#104=IFCQUANTITYLENGTH('L',$,$,2.,$);",
  "#13=IFCELEMENTQUANTITY('0qset00000000000000013',$,'Q',$,$,(#104));",
  "#23=IFCRELDEFINESBYPROPERTIES('0relq00000000000000023',$,$,$,(#50),#13);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const parse = (text: string) =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).slice().buffer as ArrayBuffer, { disableWorkerScan: true });

function roomHandlers(
  store: Awaited<ReturnType<typeof parse>>, view: ReturnType<typeof createModelMutationView>,
): RemoteApplyHandlers {
  return {
    viewForModel: () => view,
    isLocallyDeleted: (_m, id) => view.isDeleted(id),
    onProperty: (_m, id, pset, prop, val, type, dataType, unit) => { view.setProperty(id, pset, prop, val, type, unit, false, dataType); },
    onPropertyDelete: (_m, id, pset, prop) => { view.deleteProperty(id, pset, prop); },
    onQuantity: (_m, id, qset, qty, val) => { view.setQuantity(id, qset, qty, val, QuantityType.Length); },
    onAttribute: (_m, id, attr, val, prev) => { assert.equal(applyRemoteAttribute(view, store, id, attr, val, prev), null); },
    onRejectedWrite: reason => assert.fail(reason),
  };
}

before(async () => {
  await import('@/lib/edit-refusals.js');
  for (const tag of ['de', 'fr', 'it', 'ru'] as const) {
    registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
  }
});

afterEach(() => {
  setLocale('en');
});

describe('#15089 shared rooms and 5-language refusal', () => {
  it('condition 2 & 6: local conflict refusal translates into all 5 languages while applyRemoteAttribute never refuses', async () => {
    const store = await parse(STEP);
    const view = createModelMutationView(store, 'm');
    view.setProperty(50, 'P', 'Shared', 'edited', PropertyValueType.Label);

    let caught: unknown;
    try {
      view.setAttribute(11, 'Name', 'R');
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof Error, 'local conflicting rename must throw');
    const setName = () => view.getForEntity(50).find(set => set.globalId === P1)?.name;
    assert.equal(setName(), 'P');
    const refusal = refusalFrom(caught);
    const seen = new Set<string>();
    for (const tag of ['en', 'de', 'fr', 'it', 'ru'] as const) {
      setLocale(tag);
      const text = shownRefusal(refusal);
      assert.ok(text.includes('Shared') && text.includes('R'), `${tag}: ${text}`);
      seen.add(text);
    }
    assert.equal(seen.size, 5, 'each of the 5 languages must produce a distinct localized message');

    // Remote apply is never refused: rename applies, conflicting edit stays under old name.
    const err = applyRemoteAttribute(view, store, 11, 'bsi::ifc::prop::Name', 'R');
    assert.equal(err, null);
    assert.equal(setName(), 'R');
    assert.equal(view.getPropertyMutation(50, 'P', 'Shared')?.value, 'edited');
  });

  for (const whole of [false, true]) {
    it(`uses the original room declaration when a ${whole ? 'whole-set' : 'member'} quantity edit follows a rename`, async () => {
      const store = await parse(STEP);
      const view = createModelMutationView(store, 'm');
      view.setAttribute(13, 'Name', 'AfterQ');
      const doc = collab.createCollabDoc();
      const path = roomSlotPath(SLOT, WALL);
      const declaration = { type: 'IfcQuantityLength', unit: { symbol: 'mm', siScale: 0.001 } };
      doc.getMap(collab.TOP.QUANTITY_TYPES).set(JSON.stringify([path, 'Q', 'L']), { value: 8, ...declaration });
      const received: unknown[] = [], noted: string[] = [];
      const members = new Map([['L', 8]]);
      dispatchSetEvent(docApi, doc, { modelId: 'm', store }, {
        ...roomHandlers(store, view),
        onQuantity: (_model, _id, set, name, value, declared) => { received.push({ set, name, value, declared }); },
      }, whole ? [path, 'quantities'] : [path, 'quantities', 'Q'],
      whole ? new Map([['Q', members]]) : members, { keys: new Map([[whole ? 'Q' : 'L', { action: 'update' }]]) },
      50, path, [], (_path, set) => noted.push(set));
      assert.deepEqual(noted, ['Q']);
      assert.deepEqual(received, [{ set: 'AfterQ', name: 'L', value: 8, declared: declaration }]);
    });
  }

  it('keeps peer-created property and quantity sets at vacated names', async () => {
    const store = await parse(STEP);
    const view = createModelMutationView(store, 'm');
    view.setAttribute(11, 'Name', 'AfterP');
    view.setAttribute(13, 'Name', 'AfterQ');
    const doc = collab.createCollabDoc(), path = roomSlotPath(SLOT, WALL);
    const handlers = roomHandlers(store, view);
    dispatchSetEvent(docApi, doc, { modelId: 'm', store }, handlers, [path, 'psets'],
      new Map([['P', new Map([['N', { type: 'IfcLabel', value: 'new' }]])]]),
      { keys: new Map([['P', { action: 'add' }]]) }, 50, path, [], () => {});
    dispatchSetEvent(docApi, doc, { modelId: 'm', store }, handlers, [path, 'quantities'],
      new Map([['Q', new Map([['L', 8]])]]), { keys: new Map([['Q', { action: 'add' }]]) }, 50, path, [], () => {});
    const property = (name: string) => view.getForEntity(50).find(s => s.name === name)?.properties.find(p => p.name === 'N')?.value;
    const quantity = (name: string) => view.getQuantitiesForEntity(50).find(s => s.name === name)?.quantities.find(q => q.name === 'L')?.value;
    assert.deepEqual([property('P'), property('AfterP'), quantity('Q'), quantity('AfterQ')], ['new', 'a', 8, 2]);
  });

  it('routes a late edit through an intermediate name after direct writes or atomic journal replay', async () => {
    const store = await parse(STEP);
    const direct = createModelMutationView(store, 'm');
    direct.setAttribute(11, 'Name', 'TemporaryP');
    direct.setAttribute(11, 'Name', 'FinalP');
    const replay = createModelMutationView(store, 'm');
    replay.applyMutations(direct.getMutations());
    const path = roomSlotPath(SLOT, WALL);
    for (const view of [direct, replay]) {
      dispatchSetEvent(docApi, collab.createCollabDoc(), { modelId: 'm', store }, roomHandlers(store, view),
        [path, 'psets', 'TemporaryP'], new Map([['N', { type: 'IfcLabel', value: 'late' }]]),
        { keys: new Map([['N', { action: 'update' }]]) }, 50, path, [], () => {});
      const sets = view.getForEntity(50);
      assert.deepEqual(sets.map(set => set.name).sort(), ['FinalP', 'R']);
      assert.equal(sets.find(set => set.name === 'FinalP')?.properties.find(p => p.name === 'N')?.value, 'late');
    }
  });

  it('publishes room aliases only on commit and drops them on rollback or clear', async () => {
    const store = await parse(STEP);
    const view = createModelMutationView(store, 'm');
    const path = roomSlotPath(SLOT, WALL);
    const target = (name: string) => {
      const routed: string[] = [];
      dispatchSetEvent(docApi, collab.createCollabDoc(), { modelId: 'm', store }, {
        ...roomHandlers(store, view), onProperty: (_model, _id, set) => { routed.push(set); },
      }, [path, 'psets', name], new Map([['N', { type: 'IfcLabel', value: 'late' }]]),
      { keys: new Map([['N', { action: 'update' }]]) }, 50, path, [], () => {});
      return routed;
    };
    view.setAttribute(11, 'Name', 'FirstP');
    view.setAttribute(11, 'Name', 'CurrentP');
    const rename = (draft: typeof view) => {
      draft.setAttribute(11, 'Name', 'TemporaryP');
      draft.setAttribute(11, 'Name', 'FinalP');
    };
    assert.throws(() => view.runAtomic(draft => { rename(draft); throw new Error('abort rename'); }), /abort rename/);
    assert.deepEqual(target('TemporaryP'), ['TemporaryP']);
    const prepared = view.prepareAtomic(rename, 'edit');
    assert.deepEqual(target('TemporaryP'), ['TemporaryP']);
    prepared.commit();
    assert.deepEqual(target('TemporaryP'), ['FinalP']);
    prepared.rollback();
    assert.deepEqual(target('TemporaryP'), ['TemporaryP']);
    assert.deepEqual(target('FirstP'), ['CurrentP']);
    view.runAtomic(draft => draft.clear());
    assert.deepEqual(target('FirstP'), ['FirstP']);
    view.runAtomic(rename);
    assert.deepEqual(target('TemporaryP'), ['FinalP']);
    view.clear();
    assert.deepEqual(target('TemporaryP'), ['TemporaryP']);
  });

  for (const undoFirst of [true, false]) {
    it(`routes remote property and quantity edits ${undoFirst ? 'after' : 'before'} undo of Name`, async () => {
      const store = await parse(STEP);
      const view = createModelMutationView(store, 'm');
      const doc = collab.createCollabDoc();
      const handlers = roomHandlers(store, view);
      const path = roomSlotPath(SLOT, WALL);
      view.setAttribute(11, 'Name', 'TemporaryP');
      view.setAttribute(13, 'Name', 'TemporaryQ');
      const undo = () => {
        view.removeAttributeMutation(11, 'Name');
        view.removeAttributeMutation(13, 'Name');
      };
      // Use the pre-existing room dispatcher so the tests also load on the parent.
      if (undoFirst) undo();
      dispatchSetEvent(docApi, doc, { modelId: 'm', store }, handlers, [path, 'psets', 'TemporaryP'],
        new Map([['N', { type: 'IfcLabel', value: 'late' }]]), { keys: new Map([['N', { action: 'update' }]]) },
        50, path, [], () => {});
      dispatchSetEvent(docApi, doc, { modelId: 'm', store }, handlers, [path, 'quantities', 'TemporaryQ'],
        new Map([['L', 8]]), { keys: new Map([['L', { action: 'update' }]]) }, 50, path, [], () => {});
      if (!undoFirst) undo();

      const sets = view.getForEntity(50);
      assert.deepEqual(sets.map(set => set.name).sort(), ['P', 'R']);
      assert.equal(sets.find(set => set.name === 'P')?.properties.find(p => p.name === 'N')?.value, 'late');
      const quantities = view.getQuantitiesForEntity(50);
      assert.deepEqual(quantities.map(set => set.name), ['Q']);
      assert.equal(quantities[0].quantities.find(q => q.name === 'L')?.value, 8);
    });
  }

  for (const late of [false, true]) {
    it(`condition 4: both participants and exports agree on ${late ? 'late-edit-after-rename' : 'edit-then-rename'}`, async () => {
      const storeA = await parse(STEP);
      const docA: RoomDoc = collab.createCollabDoc();
      const blobs = new collab.MemoryBlobStore();
      registerStoreSlot(storeA, SLOT);
      await ownerShare(docA, blobs, [{
        modelId: 'owner', name: 'room-set-rename.ifc', store: storeA, isIfcx: false, meshes: [], idOffset: 0,
        schemaVersion: 'IFC4', fileName: 'room-set-rename.ifc', portableStepSource: new TextEncoder().encode(STEP),
      }], new Map([['owner', SLOT]]));

      const wallPath = roomSlotPath(SLOT, WALL);
      const p1Path = roomSlotPath(SLOT, P1);
      // The ordinary STEP seed puts P.N on the wall. Seed the set record too
      // so its Name travels as a separate attribute through the same Y.Doc.
      const bindSet = (store: typeof storeA) => {
        const id = store.entityIndex.byType.get('IFCPROPERTYSET')?.find(i => store.getEntity(i)?.attributes[0] === P1);
        assert.ok(id !== undefined);
        assert.equal(store.getEntity(id)?.attributes[2], 'P');
        registerEntityPath(store, id, p1Path);
        return id;
      };
      const p1A = bindSet(storeA);
      collab.seedFromStep(docA, { entities: [{
        guid: P1, ifcClass: 'IfcPropertySet', attributes: { 'bsi::ifc::prop::Name': 'P' },
      }] }, { slot: SLOT });
      assert.equal(collab.getPropertyValue(docA, wallPath, 'P', 'N')?.value, 'a');

      const docB: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(docB, roomYjs.encodeStateAsUpdate(docA));
      const joined = joiner(docB, blobs, 'peer');
      await joined.reconstructor.reconstruct();
      const peer = [...joined.store.get().models.values()][0].ifcDataStore!;
      // The reconstructed IFCX view has flattened properties. Use the peer's
      // own portable STEP for record edits and export, with its own local ids.
      const source = roomSymbolicSource(peer);
      assert.ok(source);
      const storeB = source.dataStore;
      registerStoreSlot(storeB, SLOT);
      const p1B = bindSet(storeB);
      const wallA = entityForPath(storeA, wallPath);
      const wallB = entityForPath(storeB, wallPath);
      assert.ok(wallA !== null && wallB !== null);
      assert.equal(source.ownerIds.get(wallB), entityForPath(peer, wallPath));
      assert.equal(entityForPath(storeB, p1Path), p1B);
      assert.ok(collab.hasEntity(docB, p1Path));

      const viewA = createModelMutationView(storeA, 'owner');
      const viewB = createModelMutationView(storeB, 'peer');
      const wire = (doc: RoomDoc, store: typeof storeA, view: typeof viewA, modelId: string) => attachRemoteApply(
        docApi,
        { doc },
        () => ({ modelId, store }),
        roomHandlers(store, view),
      );
      const stopA = wire(docA, storeA, viewA, 'owner');
      const stopB = wire(docB, storeB, viewB, 'peer');
      try {
        const rename = () => {
          viewA.setAttribute(p1A, 'Name', 'RenamedP');
          collab.setAttribute(docA, p1Path, 'bsi::ifc::prop::Name', 'RenamedP');
        };
        if (late) {
          // B has not received A's rename yet. Its P.N arrives at A after the rename.
          rename();
          viewB.setProperty(wallB, 'P', 'N', 'z', PropertyValueType.Label);
          collab.setPropertyValue(docB, wallPath, 'P', 'N', { type: 'IfcLabel', value: 'z' });
          roomYjs.applyUpdate(docA, roomYjs.encodeStateAsUpdate(docB));
        } else {
          viewA.setProperty(wallA, 'P', 'N', 'z', PropertyValueType.Label);
          collab.setPropertyValue(docA, wallPath, 'P', 'N', { type: 'IfcLabel', value: 'z' });
          roomYjs.applyUpdate(docB, roomYjs.encodeStateAsUpdate(docA));
          assert.equal(viewB.getPropertyMutation(wallB, 'P', 'N')?.value, 'z');
          rename();
        }
        roomYjs.applyUpdate(docB, roomYjs.encodeStateAsUpdate(docA));

        const propOf = (view: typeof viewA, wallId: number) =>
          view.getForEntity(wallId).find(s => s.name === 'RenamedP')?.properties.find(p => p.name === 'N')?.value;
        assert.equal(propOf(viewA, wallA), 'z');
        assert.equal(propOf(viewB, wallB), 'z');

        const stepA = new TextDecoder().decode(new StepExporter(storeA, viewA).export({ schema: 'IFC4', applyMutations: true }).content);
        const stepB = new TextDecoder().decode(new StepExporter(storeB, viewB).export({ schema: 'IFC4', applyMutations: true }).content);
        assert.ok(stepA.includes("IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('z'),$)"));
        assert.ok(stepB.includes("IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('z'),$)"));
        assert.ok(stepA.includes("'RenamedP'"));
        assert.ok(stepB.includes("'RenamedP'"));
        const saved = async (text: string, wallId: number) => {
          const sets = extractPropertiesOnDemand(await parse(text), wallId);
          assert.deepEqual(sets.map(set => set.name).sort(), ['R', 'RenamedP']);
          const renamed = sets.find(set => set.name === 'RenamedP');
          assert.equal(renamed?.properties.find(p => p.name === 'N')?.value, 'z');
          return sets;
        };
        assert.deepEqual(await saved(stepA, wallA), await saved(stepB, wallB));
      } finally {
        stopA();
        stopB();
      }
    });
  }
});
