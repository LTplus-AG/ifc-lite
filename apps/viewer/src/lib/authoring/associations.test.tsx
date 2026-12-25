/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5876: "Add Classification" / "Add Material" wrote look-alike property sets
 * ("Classification [Uniclass]") that no reader or downstream tool recognises.
 * They must create real IFC entities: exported, read back by the parser's own
 * classification / material readers, shown by the panel's effective readers,
 * undone as one step, and schema-correct for IFC2X3 and IFC4.
 *
 * Real viewer store over real parsed models; the export is re-parsed and read
 * through `extractClassificationsOnDemand` / `extractAllMaterialsOnDemand`.
 */

import '@/test/setup-dom.js';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IfcParser, extractAllMaterialsOnDemand, extractClassificationsOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { useViewerStore } from '@/store/index.js';
import { resolveEntityRef } from '@/store/resolveEntityRef.js';
import { pathForEntity, pathForGuid, registerEntityPath, registerStoreSlot } from '@/lib/collab/entity-paths.js';
import { ExpressIdsExhaustedError } from '@ifc-lite/mutations';
import { federationRegistry } from '@ifc-lite/renderer';
import { dismiss, getToasts, toast } from '@/components/ui/toast-store.js';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view.js';
import { recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { cleanup, click, render, settle, type as typeInput } from '@/test/render.js';
import { AddMaterialDialog } from '@/components/viewer/PropertyEditor.js';
import { PropertiesPanel } from '@/components/viewer/PropertiesPanel.js';

// Guarded writer: absence must fail an assertion, rather than a load error (#5876).
const writer: Partial<typeof import('./associations.js')> = await import('./associations.js').catch(() => ({}));
function api() {
  const { addClassificationAssociation, addMaterialAssociation } = writer;
  assert.ok(addClassificationAssociation && addMaterialAssociation,
    'lib/authoring exports the native association writers (#5876)');
  return { addClassificationAssociation, addMaterialAssociation };
}

const step = (schema: string, data: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${data}
ENDSEC;
END-ISO-10303-21;
`;

const IFC4 = step('IFC4', `#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,(#40),$);
#40=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#41,$);
#41=IFCAXIS2PLACEMENT3D(#42,$,$);
#42=IFCCARTESIANPOINT((0.,0.,0.));
#10=IFCWALL('0Wall00000000000000010',$,'Wall A',$,$,$,$,$,$);
#11=IFCWALL('0Wall00000000000000011',$,'Wall B',$,$,$,$,$,$);
#12=IFCWALL('0Wall00000000000000012',$,'Wall C',$,$,$,$,$,$);
#20=IFCMATERIAL('Concrete',$,$);
#21=IFCRELASSOCIATESMATERIAL('0Rel000000000000000021',$,$,$,(#11),#20);
#30=IFCCLASSIFICATION($,$,$,'OmniClass',$,$,$);`);

const IFC2X3 = (withOwnerHistory: boolean) => step('IFC2X3', `${withOwnerHistory ? '#5=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n' : ''}#1=IFCPROJECT('0Project0000000000000a',${withOwnerHistory ? '#5' : '$'},'P',$,$,$,$,$,$);
#10=IFCWALL('0Wall00000000000000010',${withOwnerHistory ? '#5' : '$'},'Wall A',$,$,$,$,$);`);

async function parse(text: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(text);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

async function seed(text: string): Promise<IfcDataStore> {
  const store = await parse(text);
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map(),
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    dirtyModels: new Set(),
    collabRole: null,
    editEnabled: true,
  });
  return store;
}

const view = () => useViewerStore.getState().mutationViews.get('m')!;

async function exportAndReparse(store: IfcDataStore, schema: 'IFC4' | 'IFC2X3'): Promise<{ text: string; reparsed: IfcDataStore }> {
  const out = new StepExporter(store, view()).export({ schema, visibleOnly: false, hiddenEntityIds: new Set<number>() });
  const text = typeof out.content === 'string' ? out.content : new TextDecoder().decode(out.content);
  return { text, reparsed: await parse(text) };
}

describe('Add Classification / Add Material create real IFC entities (#5876)', () => {
  let store: IfcDataStore;

  it('blocks classification and material writes while Edit mode is off, then records both (#5901)', async () => {
    store = await seed(IFC4);
    useViewerStore.setState({ editEnabled: false });
    assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' }),
      { ok: false, reasonKey: 'mutationPermission.editModeRequired' });
    assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Steel' }),
      { ok: false, reasonKey: 'mutationPermission.editModeRequired' });
    assert.equal(useViewerStore.getState().mutationViews.size, 0);
    assert.equal(useViewerStore.getState().undoStacks.size, 0);
    useViewerStore.setState({ editEnabled: true });
    assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' }), { ok: true });
    assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Steel' }), { ok: true });
    assert.ok((useViewerStore.getState().undoStacks.get('m')?.length ?? 0) > 0);
    assert.equal([...view().getNewEntitiesOfType('IFCRELASSOCIATESCLASSIFICATION')].length, 1);
    assert.equal([...view().getNewEntitiesOfType('IFCRELASSOCIATESMATERIAL')].length, 1);
  });

  it('reuses source definitions and reparses new associations in an authored SketchUp IFC4 model', async () => {
    // A tracked IFC-manager for SketchUp 2024 export. Its #34 classification,
    // #62 material and #61 material relationship are independent source data,
    // not the synthetic STEP rows used by the focused schema tests below.
    const authored = readFileSync(new URL('../../../public/samples/building-architecture.ifc', import.meta.url), 'utf8');
    store = await seed(authored);
    assert.equal(extractAllMaterialsOnDemand(store, 30).length, 0, 'the building has no source material');
    assert.deepEqual(extractAllMaterialsOnDemand(store, 52).map((value) => value.name),
      ['concrete_reinforced_in-situ'], 'the source slab is associated with the material before editing');
    assert.deepEqual(api().addClassificationAssociation('m', 262, {
      system: 'CCI Construction', identification: 'E-AAA-WALL', name: 'Outer wall',
    }), { ok: true });
    assert.deepEqual(api().addMaterialAssociation('m', 30, { name: 'concrete_reinforced_in-situ' }), { ok: true });
    assert.equal([...view().getNewEntitiesOfType('IFCCLASSIFICATION')].length, 0, 'source classification reused');
    assert.equal([...view().getNewEntitiesOfType('IFCMATERIAL')].length, 0, 'source material reused');
    assert.equal([...view().getNewEntitiesOfType('IFCRELASSOCIATESMATERIAL')].length, 0, 'source relationship extended');
    assert.deepEqual(view().getPositionalMutationsForEntity(61)?.get(4), ['#52', '#30']);

    const { reparsed } = await exportAndReparse(store, 'IFC4');
    assert.deepEqual(reparsed.getEntity(61)?.attributes.slice(4, 6), [[52, 30], 62],
      'the exported source relationship still names its original slab and material');
    assert.deepEqual(extractClassificationsOnDemand(reparsed, 262)
      .map((value) => [value.system, value.identification, value.name]),
    [['CCI Construction', 'E-AAA-WALL', 'Outer wall']]);
    assert.deepEqual(extractAllMaterialsOnDemand(reparsed, 30).map((value) => value.name),
      ['concrete_reinforced_in-situ']);
    assert.deepEqual(extractAllMaterialsOnDemand(reparsed, 52).map((value) => value.name),
      ['concrete_reinforced_in-situ'], 'the original slab keeps the shared material');
  });

  it('the Add Material dialog writes IfcMaterial + IfcRelAssociatesMaterial, not a property set', async () => {
    store = await seed(IFC4);
    const container = render(<AddMaterialDialog modelId="m" entityId={10} entityType="IfcWall" />);
    click([...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Add material')!);
    const input = [...document.body.querySelectorAll('input')].find((i) => i.placeholder === 'e.g., Concrete C30/37') as HTMLInputElement;
    typeInput(input, 'Steel');
    click([...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Add Material')!);
    const { text, reparsed } = await exportAndReparse(store, 'IFC4');
    cleanup();
    assert.doesNotMatch(text, /Material \[Steel\]/, 'no look-alike property set');
    assert.deepEqual(extractAllMaterialsOnDemand(reparsed, 10).map((m) => m.name), ['Steel']);
  });

  it('says so once when the model has too few ids left for what is added (#14699)', async () => {
    federationRegistry.clear();
    try {
      federationRegistry.registerModel('m', 42);
      store = await seed(IFC4);
      const view = getOrCreateMutationView({ getState: useViewerStore.getState } as never, 'm')!;
      view.setExpressIdWatermark(1_000_041); // One left: the first record fits, the next does not.
      const said = () => getToasts().filter(({ message }) => /not have enough safe entity IDs/.test(message));
      // The classification dialog does not catch the error.
      assert.throws(() => api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' }), ExpressIdsExhaustedError);
      await settle();
      assert.deepEqual(said().map(({ count }) => count), [1]);
      for (const { id } of said()) dismiss(id);
      // A tool that catches it later, and shows its text then, adds to the message on screen instead of a second one.
      await (async () => {
        try { api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' }); }
        catch (error) { for (let i = 0; i < 5; i++) await settle(); toast.error((error as Error).message); }
      })();
      assert.equal(said().length, 1);
      for (const { id } of said()) dismiss(id);
      // The same in a shared room, where the edit is prepared before it is published.
      const { collabRoomId, collabRoomModels } = useViewerStore.getState();
      registerStoreSlot(store, { slotId: 'm0', pathPrefix: '/m0' });
      useViewerStore.setState({ collabRoomId: 'room', collabRoomModels: new Map([['m', { slotId: 'm0', pathPrefix: '/m0' }]]) });
      const addTwo = () => recordModellingEdit(useViewerStore, 'm', (_methods, draft) => { draft.addEntity('IfcMaterial', ['A']); draft.addEntity('IfcMaterial', ['B']); });
      assert.throws(addTwo, ExpressIdsExhaustedError);
      useViewerStore.setState({ collabRoomId, collabRoomModels });
      await settle();
      assert.deepEqual(said().map(({ count }) => count), [1]);
      for (const { id } of said()) dismiss(id);
      // The material dialog shows the text of the error itself.
      const container = render(<AddMaterialDialog modelId="m" entityId={10} entityType="IfcWall" />);
      click([...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Add material')!);
      typeInput([...document.body.querySelectorAll('input')].find((i) => i.placeholder === 'e.g., Concrete C30/37') as HTMLInputElement, 'Steel');
      click([...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Add Material')!);
      await settle();
      cleanup();
      assert.deepEqual(said().map(({ count }) => count), [1]);
      assert.equal(view.getNewEntityCount(), 0);
    } finally { federationRegistry.clear(); }
  });

  describe('IFC4', () => {
    beforeEach(async () => { store = await seed(IFC4); });

    it('a classification exports as IfcClassificationReference + IfcRelAssociatesClassification and reads back', async () => {
      assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25', name: 'Walls' }), { ok: true });
      const { text, reparsed } = await exportAndReparse(store, 'IFC4');
      const relationships = reparsed.getEntitiesByType('IFCRELASSOCIATESCLASSIFICATION');
      assert.equal(relationships.length, 1);
      assert.equal(relationships[0].attributes[1], null, 'IFC4 relationship has optional OwnerHistory');
      assert.deepEqual(relationships[0].attributes[4], [10]);
      const referenceId = relationships[0].attributes[5];
      assert.ok(typeof referenceId === 'number');
      assert.equal(reparsed.getEntity(referenceId)?.type, 'IFCCLASSIFICATIONREFERENCE');
      assert.doesNotMatch(text, /Classification \[/, 'no look-alike property set');
      const read = extractClassificationsOnDemand(reparsed, 10);
      assert.equal(read.length, 1);
      assert.equal(read[0].system, 'Uniclass');
      assert.equal(read[0].identification, 'Ss_25');
      assert.equal(read[0].name, 'Walls');
      // …and the Properties panel sees it before any export.
      assert.deepEqual(extractClassificationsOnDemand(store, 10, view()).map((c) => [c.system, c.identification, c.name]), [['Uniclass', 'Ss_25', 'Walls']]);
    });

    it('one undo removes every entity the add created; redo brings them back', () => {
      api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' });
      assert.equal(view().getNewEntities().length, 3);
      useViewerStore.getState().undo('m');
      assert.equal(view().getNewEntities().filter((e) => !view().isDeleted(e.expressId)).length, 0);
      assert.deepEqual(extractClassificationsOnDemand(store, 10, view()), []);
      useViewerStore.getState().redo('m');
      assert.equal(extractClassificationsOnDemand(store, 10, view()).length, 1);
    });

    it('a second code in the same system reuses its IfcClassification', () => {
      api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' });
      api().addClassificationAssociation('m', 11, { system: 'Uniclass', identification: 'Ss_30' });
      assert.equal([...view().getNewEntitiesOfType('IFCCLASSIFICATION')].length, 1);
      assert.equal([...view().getNewEntitiesOfType('IFCCLASSIFICATIONREFERENCE')].length, 2);
    });

    it('reuses a source IfcClassification by Name and the panel resolves its system', async () => {
      assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'OmniClass', identification: '23-11' }), { ok: true });
      assert.equal([...view().getNewEntitiesOfType('IFCCLASSIFICATION')].length, 0);
      const { reparsed } = await exportAndReparse(store, 'IFC4');
      assert.deepEqual(extractClassificationsOnDemand(reparsed, 10).map((c) => [c.system, c.identification]), [['OmniClass', '23-11']]);
      assert.deepEqual(extractClassificationsOnDemand(store, 10, view()).map((c) => c.system), ['OmniClass']);
    });

    it('a material exports as IfcMaterial + IfcRelAssociatesMaterial and reads back with its category', async () => {
      assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Steel', category: 'Metal' }), { ok: true });
      const { text, reparsed } = await exportAndReparse(store, 'IFC4');
      assert.doesNotMatch(text, /Material \[/, 'no look-alike property set');
      const read = extractAllMaterialsOnDemand(reparsed, 10);
      assert.deepEqual(read.map((m) => [m.type, m.name, m.category]), [['Material', 'Steel', 'Metal']]);
      assert.deepEqual(extractAllMaterialsOnDemand(store, 10, view()).map((m) => m.name), ['Steel']);
    });

    it('#13360 Y1 shares a session-created coloured material across walls after export', async () => {
      assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Paint', color: '#ff0000' }), { ok: true });
      assert.deepEqual(api().addMaterialAssociation('m', 12, { name: 'Paint' }), { ok: true });
      const { reparsed } = await exportAndReparse(store, 'IFC4');
      const paints = reparsed.getEntitiesByType('IFCMATERIAL').filter(row => row.attributes[0] === 'Paint');
      assert.equal(paints.length, 1);
      const definition = reparsed.getEntitiesByType('IFCMATERIALDEFINITIONREPRESENTATION')[0];
      assert.equal(definition.attributes[3], paints[0].expressId);
      const relation = reparsed.getEntitiesByType('IFCRELASSOCIATESMATERIAL')
        .find(row => row.attributes[5] === paints[0].expressId);
      assert.deepEqual(relation?.attributes[4], [10, 12]);
    });

    it('a same-named material reuses its entity and association, preserving its original fields', async () => {
      api().addMaterialAssociation('m', 10, { name: 'Steel', category: 'Metal' });
      api().addMaterialAssociation('m', 12, { name: 'Steel', category: 'Wood' });
      assert.equal([...view().getNewEntitiesOfType('IFCMATERIAL')].length, 1);
      assert.equal([...view().getNewEntitiesOfType('IFCRELASSOCIATESMATERIAL')].length, 1);
      assert.deepEqual(extractAllMaterialsOnDemand(store, 12, view()).map((m) => m.category), ['Metal']);
      const { reparsed } = await exportAndReparse(store, 'IFC4');
      assert.deepEqual(extractAllMaterialsOnDemand(reparsed, 12).map((m) => m.category), ['Metal']);
    });

    it('extends a source material association and one undo restores its original RelatedObjects', async () => {
      assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Concrete' }), { ok: true });
      assert.equal(view().getNewEntities().length, 0, 'source material and relationship are reused');
      assert.deepEqual(view().getPositionalMutationsForEntity(21)?.get(4), ['#11', '#10']);
      assert.deepEqual(extractAllMaterialsOnDemand(store, 10, view()).map((m) => m.name), ['Concrete']);
      const { reparsed } = await exportAndReparse(store, 'IFC4');
      assert.deepEqual(extractAllMaterialsOnDemand(reparsed, 10).map((m) => m.name), ['Concrete']);
      useViewerStore.getState().undo('m');
      assert.equal(view().getPositionalMutationsForEntity(21), null, 'one undo removes the extension');
      const undone = await exportAndReparse(store, 'IFC4');
      assert.deepEqual(extractAllMaterialsOnDemand(undone.reparsed, 10), []);
      assert.deepEqual(extractAllMaterialsOnDemand(undone.reparsed, 11).map((m) => m.name), ['Concrete']);
    });

    it('the mounted Properties panel shows source-reused classification and material associations', async () => {
      assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'OmniClass', identification: '23-11' }), { ok: true });
      assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Concrete' }), { ok: true });
      useViewerStore.setState({
        selectedEntity: { modelId: 'm', expressId: 10 }, selectedEntityId: 10,
        selectedModelId: null, selectedEntities: [], selectedEntityIds: new Set([10]),
      });
      await settle();
      const panel = render(<PropertiesPanel />);
      assert.match(panel.textContent ?? '', /OmniClass/);
      assert.match(panel.textContent ?? '', /23-11/);
      assert.match(panel.textContent ?? '', /Concrete/);
      cleanup();
    });

    it('mirrors authored relationships and source material extensions only for the shared model', () => {
      registerStoreSlot(store, { slotId: 'm0', pathPrefix: '/m0' });
      const original = useViewerStore.getState();
      const creates: Array<{ id: number; type: string; sourceExpressId?: number }> = [];
      const attributes: Array<{ id: number; name: string; value: unknown }> = [];
      useViewerStore.setState({
        collabRoomId: 'room',
        collabRoomModels: new Map([['m', { slotId: 'm0', pathPrefix: '/m0' }]]),
        mirrorEntityCreate: (_modelId, id, type, roomKey, _mesh, _attrs, sourceExpressId) => {
          creates.push({ id, type, sourceExpressId });
          if (roomKey) registerEntityPath(store, id, pathForGuid(store, roomKey));
        },
        mirrorAttributeEdit: (_modelId, id, name, value) => {
          attributes.push({ id, name, value });
        },
      });
      try {
        assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'OmniClass', identification: '23-11' }), { ok: true });
        assert.ok(creates.some((call) => call.type.toUpperCase() === 'IFCCLASSIFICATIONREFERENCE'));
        assert.ok(creates.some((call) => call.type.toUpperCase() === 'IFCRELASSOCIATESCLASSIFICATION'));
        const wallPath = pathForEntity(store, 10);
        assert.ok(wallPath);
        const hasWallRoomPath = (value: unknown) => Array.isArray(value) && value.some((item) =>
          item !== null && typeof item === 'object' && !Array.isArray(item)
          && 'ifc-lite::entityPath' in item && item['ifc-lite::entityPath'] === wallPath);
        assert.ok(attributes.some((call) => call.name === 'bsi::ifc::prop::RelatedObjects'
          && hasWallRoomPath(call.value)), 'relationship references are room paths, not sender-local ids');
        const beforeExtension = creates.length;
        const overlayBeforeExtension = view().getNewEntities().length;
        assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Concrete' }), { ok: true });
        assert.equal(view().getNewEntities().length, overlayBeforeExtension, 'extending source IfcRelAssociatesMaterial creates no duplicate overlay entity');
        assert.deepEqual(
          creates.slice(beforeExtension).map((call) => [call.id, call.type.toUpperCase(), call.sourceExpressId]),
          [[21, 'IFCRELASSOCIATESMATERIAL', 21], [20, 'IFCMATERIAL', 20]],
          'extending an unmaterialized source IfcRelAssociatesMaterial materializes source #21 and #20 without duplicating them',
        );
        const afterMaterialize = creates.length;
        assert.deepEqual(api().addMaterialAssociation('m', 12, { name: 'Concrete' }), { ok: true });
        assert.equal(creates.length, afterMaterialize, 'further extensions of the materialized source IfcRelAssociatesMaterial create no additional room entities');
        assert.ok(attributes.some((call) => call.id === 21 && call.name === 'bsi::ifc::prop::RelatedObjects'
          && hasWallRoomPath(call.value)), 'the source relationship extension is mirrored');
      } finally {
        useViewerStore.setState({
          collabRoomId: original.collabRoomId,
          collabRoomModels: original.collabRoomModels,
          mirrorEntityCreate: original.mirrorEntityCreate,
          mirrorAttributeEdit: original.mirrorAttributeEdit,
        });
      }
    });

    it('an element sees the session associations of the base it aliases', () => {
      api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' });
      api().addMaterialAssociation('m', 10, { name: 'Steel' });
      view().setEntityAlias(99, 10);
      assert.equal(extractClassificationsOnDemand(store, 99, view()).length, 1);
      assert.equal(extractAllMaterialsOnDemand(store, 99, view()).length, 1);
    });

    it('replaces a material association on an element that already has one (#9296)', () => {
      assert.deepEqual(api().addMaterialAssociation('m', 11, { name: 'Steel' }), { ok: true });
      api().addMaterialAssociation('m', 10, { name: 'Steel' });
      assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Wood' }), { ok: true });
    });

    it('refuses text the STEP writer would read as a token', () => {
      assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: '#12' }), { ok: false, reasonKey: 'propertyEditor.association.stepToken' });
      assert.deepEqual(api().addMaterialAssociation('m', 10, { name: '.STEEL.' }), { ok: false, reasonKey: 'propertyEditor.association.stepToken' });
      assert.equal(view()?.getNewEntities().length ?? 0, 0);
    });
  });

  it('keeps source reuse and authored association IDs in the selected model of a federation', async () => {
    const first = await parse(IFC4);
    const second = await parse(IFC4);
    const a = { ...fixtureModel('a', { idOffset: 0 }), ifcDataStore: first, maxExpressId: 30 };
    const b = { ...fixtureModel('b', { idOffset: 1_000_000 }), ifcDataStore: second, maxExpressId: 30 };
    useViewerStore.setState({
      ...fixtureModels(a, b), activeModelId: 'b', mutationViews: new Map(), storeEditors: new Map(),
      undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), collabRole: null,
    });
    assert.deepEqual(api().addClassificationAssociation('b', 10, { system: 'OmniClass', identification: '23-11' }), { ok: true });
    assert.deepEqual(api().addMaterialAssociation('b', 10, { name: 'Concrete' }), { ok: true });
    const created = [...useViewerStore.getState().mutationViews.get('b')!.getNewEntitiesOfType('IFCCLASSIFICATIONREFERENCE')][0];
    assert.deepEqual(resolveEntityRef(1_000_000 + created.expressId), { modelId: 'b', expressId: created.expressId });
    assert.equal(useViewerStore.getState().mutationViews.get('a'), undefined, 'the other model has no overlay');
    const result = new StepExporter(second, useViewerStore.getState().mutationViews.get('b')!).export({ schema: 'IFC4', visibleOnly: false, hiddenEntityIds: new Set<number>() });
    const exported = typeof result.content === 'string' ? result.content : new TextDecoder().decode(result.content);
    const reparsed = await parse(exported);
    assert.deepEqual(extractClassificationsOnDemand(reparsed, 10).map((c) => c.system), ['OmniClass']);
    assert.deepEqual(extractAllMaterialsOnDemand(reparsed, 10).map((m) => m.name), ['Concrete']);
    assert.deepEqual(extractClassificationsOnDemand(first, 10), [], 'the first model remains unchanged');
    assert.deepEqual(extractAllMaterialsOnDemand(first, 10), [], 'the first model remains unchanged');
  });

  describe('IFC2X3', () => {
    it('writes the IFC2X3 layouts with the model\'s OwnerHistory and reads back', async () => {
      store = await seed(IFC2X3(true));
      assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25', name: 'Walls' }), { ok: true });
      assert.deepEqual(api().addMaterialAssociation('m', 10, { name: 'Brick' }), { ok: true });
      const { reparsed } = await exportAndReparse(store, 'IFC2X3');
      const classification = reparsed.getEntitiesByType('IFCCLASSIFICATION');
      assert.equal(classification.length, 1);
      assert.deepEqual(classification[0].attributes, ['Uniclass', '', null, 'Uniclass']);
      const relationships = reparsed.getEntitiesByType('IFCRELASSOCIATESCLASSIFICATION');
      assert.equal(relationships.length, 1);
      assert.equal(relationships[0].attributes[1], 5, 'IFC2X3 relationship keeps the model OwnerHistory');
      assert.deepEqual(reparsed.getEntitiesByType('IFCMATERIAL').map((material) => material.attributes[0]), ['Brick']);
      assert.equal(extractClassificationsOnDemand(reparsed, 10)[0]?.identification, 'Ss_25');
      assert.equal(extractAllMaterialsOnDemand(reparsed, 10)[0]?.name, 'Brick');
    });

    it('refuses when the model has no IfcOwnerHistory, which IFC2X3 requires on the rel', async () => {
      await seed(IFC2X3(false));
      assert.deepEqual(api().addClassificationAssociation('m', 10, { system: 'Uniclass', identification: 'Ss_25' }), { ok: false, reasonKey: 'propertyEditor.association.noOwnerHistory' });
      assert.equal(view().getNewEntities().length, 0);
    });
  });
});
