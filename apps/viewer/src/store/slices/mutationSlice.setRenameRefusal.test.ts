/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089 Step 1 viewer tests:
 * - Panel (`mutationSlice.setAttribute`, `setPositionalAttribute`, `setPositionalAttributesBatch`) refuses before first write, shows localized toast, and succeeds after undo.
 * - SDK (`bim.mutate.setAttribute`) throws `SetRenameConflictError` instead of swallowing `null`.
 * - Shared room (`applyRemoteAttribute`) never refuses and forwards the warning to UI notice callback.
 * - All 5 locales (`en`, `de`, `fr`, `it`, `ru`) carry all 4 `notices.edit.setRename*` keys with matching placeholders.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { BulkQueryEngine, MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { useViewerStore } from '../index.js';
import { createMutateAdapter } from '../../sdk/adapters/mutate-adapter.js';
import { applyRemoteAttribute } from '../../lib/collab/mutation-bridge.js';
import { registerRoomSymbolicSource } from '../../lib/collab/room-symbolic-source.js';
import { roomStepExportSource } from '../../lib/collab/room-step-export.js';
import { runBulkTargetBatches } from '../../components/viewer/bulk-target-run.js';
import { dismiss, getToasts } from '../../components/ui/toast-store.js';
import { fixtureModel, fixtureModels } from '../../test/store-fixture.js';
import { typeQuantityReader } from '../../utils/type-quantity-base.js';

const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;
const MODEL_ID = 'set-rename-refusal-test';
const initialStoreState = useViewerStore.getState();
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$,$);
#6=IFCPROJECT('${guid(6)}',$,'Proj',$,$,$,$,$,$);
#9=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#11=IFCPROPERTYSET('${guid(11)}',$,'P',$,(#10,#9));
#12=IFCRELDEFINESBYPROPERTIES('${guid(12)}',$,$,$,(#1),#11);
#14=IFCQUANTITYLENGTH('L',$,$,5.,$);
#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Q',$,$,(#14));
#16=IFCRELDEFINESBYPROPERTIES('${guid(16)}',$,$,$,(#1),#15);
#30=IFCPROPERTYSINGLEVALUE('M',$,IFCLABEL('m'),$);
#31=IFCPROPERTYSET('${guid(31)}',$,'P2',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#1),#31);
#50=IFCWALLTYPE('${guid(50)}',$,'WT',$,$,(#53),$,$,$,.STANDARD.);
#53=IFCELEMENTQUANTITY('${guid(53)}',$,'Q',$,$,(#14));
ENDSEC;
END-ISO-10303-21;
`;

async function mountModel() {
  const store = await new IfcParser().parseColumnar(
    new TextEncoder().encode(SOURCE).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
  const view = new MutablePropertyView(null, MODEL_ID);
  const readTypeQuantities = typeQuantityReader(store);
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  view.setQuantityExtractor((id, live = view) => readTypeQuantities(id, live) ?? extractQuantitiesOnDemand(store, id, live));
  useViewerStore.setState({
    ...initialStoreState,
    ...fixtureModels({ ...fixtureModel(MODEL_ID), ifcDataStore: store }),
    mutationViews: new Map([[MODEL_ID, view]]),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    dirtyModels: new Set(),
    removedNewEntities: new Map(),
    removedMeshes: new Map(),
    storeEditors: new Map(),
    editEnabled: true,
    collabRoomId: null,
  });
  return { store, view };
}

describe('#15089 Step 1 viewer panel, SDK, room warning, and 5-locale notices', () => {
  it('panel refuses with toast, batch refuses before slot 0, SDK throws, and undo unblocks rename', async () => {
    const { store, view } = await mountModel();
    for (const t of getToasts()) dismiss(t.id);
    try {
      const s = useViewerStore.getState();
      s.setProperty(MODEL_ID, 1, 'P', 'N', 'z', PropertyValueType.Label);

      // Panel setAttribute returns null, leaves view unchanged, and pushes a toast naming set + #1 + Undo.
      const res = useViewerStore.getState().setAttribute(MODEL_ID, 11, 'Name', 'R', 'P');
      assert.strictEqual(res, null);
      assert.deepEqual(view.getAttributeMutationsForEntity(11), []);
      const toasts = getToasts();
      assert.ok(toasts.some(t => t.message.includes('"P"') && t.message.includes('#1') && t.message.includes('Undo')));

      // Positional batch refuses BEFORE writing slot 0 (entity #31 stays completely untouched!).
      const batchRes = useViewerStore.getState().setPositionalAttributesBatch(MODEL_ID, [
        { entityId: 31, index: 2, value: 'P2Renamed' },
        { entityId: 11, index: 2, value: 'R' },
      ]);
      assert.strictEqual(batchRes, null);
      assert.strictEqual(view.getPositionalMutationsForEntity(31), null);
      assert.strictEqual(view.getPositionalMutationsForEntity(11), null);

      // SDK bim.mutate.setAttribute THROWS SetRenameConflictError instead of swallowing null.
      const mutate = createMutateAdapter(useViewerStore);
      assert.throws(
        () => mutate.setAttribute({ modelId: MODEL_ID, expressId: 11 }, 'Name', 'R'),
        (err: unknown) => err instanceof Error && err.name === 'SetRenameConflictError' && err.message.includes('#1'),
      );

      // Stale lastSetRenameConflict from a UI refusal must not leak into an unrelated SDK call
      // whose store setAttribute returns early before clearing the module global.
      assert.strictEqual(useViewerStore.getState().setAttribute(MODEL_ID, 11, 'Name', 'R', 'P'), null);
      const earlyReturnMutate = createMutateAdapter({
        getState: () => ({ ...useViewerStore.getState(), setAttribute: () => null }),
        subscribe: useViewerStore.subscribe,
      });
      assert.doesNotThrow(() => earlyReturnMutate.setAttribute({ modelId: MODEL_ID, expressId: 31 }, 'Name', 'P2_OK'));

      // Viewer BulkPropertyEditor (runBulkTargetBatches) refuses as a whole across models BEFORE writing #31.
      const MODEL_ID_2 = 'model-set-rename-refusal-2';
      const view2 = new MutablePropertyView(null, MODEL_ID_2);
      view2.setOnDemandExtractor((id, live = view2, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
      useViewerStore.getState().registerMutationView(MODEL_ID_2, view2);
      try {
        const fakeEntities = {
          count: 2,
          expressId: new Uint32Array([31, 11]),
          typeEnum: new Uint16Array([1, 1]),
          name: new Uint32Array([0, 1]),
          globalId: new Uint32Array([0, 1]),
          getTypeName: () => 'IfcPropertySet',
          getName: (id: number) => (id === 31 ? 'P2' : 'P'),
          getGlobalId: (id: number) => guid(id),
        };
        const engines = new Map([
          [MODEL_ID, new BulkQueryEngine(fakeEntities as never, view)],
          [MODEL_ID_2, new BulkQueryEngine(fakeEntities as never, view2)],
        ]);
        const bulk = await runBulkTargetBatches({
          targets: [{ modelId: MODEL_ID_2, id: 31 }, { modelId: MODEL_ID, id: 31 }, { modelId: MODEL_ID, id: 11 }],
          action: { type: 'SET_ATTRIBUTE', attribute: 'Name', value: 'AllRenamed' },
          getEngine: (m) => engines.get(m),
          isCancelled: () => false,
          onProgress: () => {},
          modelUnavailable: (m) => m,
          entityError: (id, d) => `${id}: ${d ?? ''}`,
        });
        assert.strictEqual(bulk.result.success, false);
        assert.strictEqual(bulk.result.affectedEntityCount, 0);
        assert.deepEqual(view2.getAttributeMutationsForEntity(31), []);
        assert.deepEqual(view.getAttributeMutationsForEntity(31), []);
        assert.deepEqual(view.getAttributeMutationsForEntity(11), []);
      } finally {
        useViewerStore.getState().clearMutationView(MODEL_ID_2);
      }

      // Undo the pending edit -> SDK and panel renames now succeed!
      assert.strictEqual(mutate.undo(MODEL_ID), true);
      mutate.setAttribute({ modelId: MODEL_ID, expressId: 11 }, 'Name', 'R');
      assert.deepEqual(view.getAttributeMutationsForEntity(11), [{ name: 'Name', value: 'R' }]);

      // Undoing a rename while an edit is pending on the renamed name shows a persistent info toast.
      view.setProperty(1, 'R', 'N', 'after-rename', PropertyValueType.Label, undefined, true);
      for (const t of getToasts()) dismiss(t.id);
      assert.strictEqual(useViewerStore.getState().canUndo(MODEL_ID), true);
      useViewerStore.getState().undo(MODEL_ID);
      assert.strictEqual(useViewerStore.getState().canUndo(MODEL_ID), false);
      assert.ok(getToasts().some(t => t.message.includes('"R"') && t.message.includes('#11') && t.message.includes('#1')));
    } finally {
      for (const t of getToasts()) dismiss(t.id);
      useViewerStore.setState(initialStoreState);
    }
  });

  it('viewer quantity edit -> undo unblocks occurrence and type-owned set renames, keeps pending edits refused, and keeps redo safe (#15089 x #15169)', async () => {
    const { view } = await mountModel();
    for (const t of getToasts()) dismiss(t.id);
    try {
      // Type-owned HasPropertySets quantity set (#53 on #50): edit -> refuse -> undo -> rename succeeds,
      // and undoing/redoing the rename emits no false warning toast.
      useViewerStore.getState().setQuantity(MODEL_ID, 50, 'Q', 'L', 9, QuantityType.Length);
      assert.strictEqual(useViewerStore.getState().setAttribute(MODEL_ID, 53, 'Name', 'TQ', 'Q'), null);
      assert.ok(getToasts().some(t => t.message.includes('"Q"') && t.message.includes('#50')));
      for (const t of getToasts()) dismiss(t.id);

      assert.strictEqual(useViewerStore.getState().canUndo(MODEL_ID), true);
      useViewerStore.getState().undo(MODEL_ID);
      assert.notStrictEqual(useViewerStore.getState().setAttribute(MODEL_ID, 53, 'Name', 'TQ', 'Q'), null);
      assert.deepEqual(view.getAttributeMutationsForEntity(53), [{ name: 'Name', value: 'TQ' }]);
      assert.strictEqual(getToasts().length, 0);

      // Undoing and redoing the rename over the undone quantity row must not show a false warning toast.
      useViewerStore.getState().undo(MODEL_ID);
      assert.strictEqual(getToasts().length, 0);
      assert.strictEqual(useViewerStore.getState().canRedo(MODEL_ID), true);
      useViewerStore.getState().redo(MODEL_ID);
      assert.deepEqual(view.getAttributeMutationsForEntity(53), [{ name: 'Name', value: 'TQ' }]);
      assert.strictEqual(getToasts().length, 0);

      // Occurrence quantity set (#15 on #1): two edits -> undo second -> first still refuses;
      // undo first -> redo first -> still refuses (redo safe); undo first again -> rename succeeds.
      useViewerStore.getState().setQuantity(MODEL_ID, 1, 'Q', 'L', 7, QuantityType.Length);
      useViewerStore.getState().setQuantity(MODEL_ID, 1, 'Q', 'L', 8, QuantityType.Length);
      useViewerStore.getState().undo(MODEL_ID);
      assert.strictEqual(useViewerStore.getState().setAttribute(MODEL_ID, 15, 'Name', 'RQ', 'Q'), null);

      useViewerStore.getState().undo(MODEL_ID);
      useViewerStore.getState().redo(MODEL_ID);
      assert.strictEqual(useViewerStore.getState().setAttribute(MODEL_ID, 15, 'Name', 'RQ', 'Q'), null);

      useViewerStore.getState().undo(MODEL_ID);
      assert.notStrictEqual(useViewerStore.getState().setAttribute(MODEL_ID, 15, 'Name', 'RQ', 'Q'), null);
      assert.deepEqual(view.getAttributeMutationsForEntity(15), [{ name: 'Name', value: 'RQ' }]);
    } finally {
      for (const t of getToasts()) dismiss(t.id);
      useViewerStore.setState(initialStoreState);
    }
  });

  it('shared room applyRemoteAttribute never refuses and forwards warning to UI notice callback', async () => {
    const { store, view } = await mountModel();
    try {
      view.setProperty(1, 'P', 'N', 'z', PropertyValueType.Label);
      const delivered: string[] = [];
      const rejected = (applyRemoteAttribute as (
        v: MutablePropertyView, s: typeof store, id: number, attr: string, val: unknown, onWarn?: (w: readonly string[]) => void,
      ) => string | null)(view, store, 11, 'Name', 'R', w => delivered.push(...w));
      assert.strictEqual(rejected, null);
      assert.deepEqual(view.getAttributeMutationsForEntity(11), [{ name: 'Name', value: 'R' }]);
      assert.deepEqual(delivered, [
        'Renamed set "P" (#11) to "R", leaving pending edits (N) on #1 under "P".',
      ]);
      // A warning already delivered via onWarning must NOT stay queued and toast again on a later unrelated undo.
      assert.ok(useViewerStore.getState().setAttribute(MODEL_ID, 31, 'Description', 'unrelated', '') !== null);
      for (const t of getToasts()) dismiss(t.id);
      assert.strictEqual(useViewerStore.getState().canUndo(MODEL_ID), true);
      useViewerStore.getState().undo(MODEL_ID);
      assert.strictEqual(useViewerStore.getState().canUndo(MODEL_ID), false);
      assert.strictEqual(getToasts().length, 0);

      // Created Room entity (IfcSpace) + created IfcPropertySet: remote rename never refuses and forwards warning.
      view.configureExpressIdAllocator(() => 100);
      const room = view.createEntity('IfcSpace', [guid(100), null, 'Room 1', null, null, null, null, null, '.ELEMENT.']);
      const roomPset = view.createEntity('IfcPropertySet', [guid(101), null, 'RoomP', null, []]);
      const roomSet = { name: 'RoomP', globalId: guid(101), properties: [{ name: 'Area', value: 20, type: PropertyValueType.Real }] };
      Object.defineProperty(roomSet, 'expressId', { value: roomPset.expressId });
      view.setOnDemandExtractor((id, live = view, owner = id) => (
        id === room.expressId ? [roomSet] : extractPropertiesOnDemand(store, id, live, owner)
      ));
      view.setProperty(room.expressId, 'RoomP', 'Area', 25, PropertyValueType.Real);
      const roomWarnings: string[] = [];
      const roomRejected = (applyRemoteAttribute as (
        v: MutablePropertyView, s: typeof store, id: number, attr: string, val: unknown, onWarn?: (w: readonly string[]) => void,
      ) => string | null)(view, store, roomPset.expressId, 'bsi::ifc::prop::Name', 'RoomR', w => roomWarnings.push(...w));
      assert.strictEqual(roomRejected, null);
      assert.strictEqual(view.getPositionalMutationsForEntity(roomPset.expressId)?.get(2), 'RoomR');
      assert.deepEqual(roomWarnings, [
        `Renamed set "RoomP" (#${roomPset.expressId}) to "RoomR", leaving pending edits (Area) on #${room.expressId} under "RoomP".`,
      ]);
    } finally {
      for (const t of getToasts()) dismiss(t.id);
      useViewerStore.setState(initialStoreState);
    }
  });

  it('roomStepExportSource exports with a warning instead of throwing and restores refusal afterwards', async () => {
    const store = await new IfcParser().parseColumnar(
      new TextEncoder().encode(SOURCE).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const roomIds = [...new Set([...store.entities.expressId, 11, 31])];
    const roomStore: IfcDataStore = {
      ...store,
      entities: { ...store.entities, expressId: Uint32Array.from(roomIds) },
    };
    const ownerIds = new Map<number, number>();
    const seededIds = new Set<number>();
    for (const id of roomIds) {
      ownerIds.set(id, id);
      seededIds.add(id);
    }
    const structuredAttributes = new Map<number, Record<string, unknown>>([
      [1, { 'bsi::ifc::prop::Name': 'W1' }],
      [6, { 'bsi::ifc::prop::Name': 'Proj' }],
      [11, { 'bsi::ifc::prop::Name': 'R' }],
      [31, { 'bsi::ifc::prop::Name': 'P2' }],
    ]);
    const structuredPsets = new Map<number, Record<string, Record<string, { type: string; value: string }>>>([
      [1, {
        P: { N: { type: 'IfcLabel', value: 'z' }, Keep: { type: 'IfcLabel', value: 'kept' } },
        P2: { M: { type: 'IfcLabel', value: 'm' } },
      }],
    ]);
    registerRoomSymbolicSource(roomStore, {
      dataStore: store,
      source: store.source,
      ownerIds,
      seededIds,
      baselines: new Map(),
      placements: new Map(),
      structuredAttributes,
      structuredPsets,
      structuredQuantities: new Map(),
    });
    const exportSrc = roomStepExportSource(roomStore, undefined, MODEL_ID);
    assert.ok(exportSrc?.mutationView, 'expected room export mutation view');
    const roomExportView = exportSrc.mutationView;
    const exported = new StepExporter(exportSrc.dataStore, roomExportView).export({
      schema: 'IFC4',
      applyMutations: true,
      timeStamp: '2026-12-24T00:00:00',
    });
    assert.ok(
      exported.stats.warnings.includes('Renamed set "P" (#11) to "R", leaving pending edits (N) on #1 under "P".'),
      `expected rename warning in stats.warnings, got: ${JSON.stringify(exported.stats.warnings)}`,
    );
    // Refusal must be back on after snapshotView finishes!
    roomExportView.setProperty(1, 'P2', 'M', 'm2', PropertyValueType.Label);
    assert.throws(
      () => roomExportView.setAttribute(31, 'Name', 'P2Renamed'),
      (err: unknown) => err instanceof Error && err.name === 'SetRenameConflictError',
    );
  });

  it('all 5 locales provide all 4 notices.edit.setRename* keys with matching placeholders', async () => {
    const [en, de, fr, itMod, ru] = await Promise.all([
      import('../../i18n/catalogues/notices.en.js'),
      import('../../i18n/locales/de/notices.js'),
      import('../../i18n/locales/fr/notices.js'),
      import('../../i18n/locales/it/notices.js'),
      import('../../i18n/locales/ru/notices.js'),
    ]);
    const catalogues: Record<string, Record<string, unknown>> = {
      en: en.noticesEn,
      de: de.noticesDe,
      fr: fr.noticesFr,
      it: itMod.noticesIt,
      ru: ru.noticesRu,
    };
    const expected: Record<string, string[]> = {
      'notices.edit.setRenamePendingSource': ['entityId', 'from', 'members', 'recordId', 'to'],
      'notices.edit.setRenamePendingTarget': ['entityId', 'from', 'members', 'recordId', 'to'],
      'notices.edit.setRenameDeletedSet': ['deleted', 'entityId', 'from', 'recordId', 'to'],
      'notices.edit.setRenameWarning': ['entityId', 'from', 'kept', 'members', 'recordId', 'to'],
      'notices.edit.setRenameDeletedWarning': ['entityId', 'from', 'kept', 'recordId', 'to'],
    };
    for (const [locale, cat] of Object.entries(catalogues)) {
      for (const [key, params] of Object.entries(expected)) {
        const msg = cat[key];
        assert.strictEqual(typeof msg, 'string', `${locale} missing ${key}`);
        const found = [...new Set([...(msg as string).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]))].sort();
        assert.deepEqual(found, params, `${locale} placeholder mismatch for ${key}`);
      }
    }
  });
});
