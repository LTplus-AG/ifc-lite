/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer backend for `bim.store.removeWithParts` (#16138): single undo step,
 * working redo, 3D mesh/visibility sync, read-only preview, shared parts,
 * session-created parts, and spatial/cycle refusals.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { roomSlotRef } from '@/lib/collab/model-slot-ref';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter';

const MODEL = 'm';
const STOREY = 40;
const CW1 = 50;
const CW2 = 55;
const MULLION = 60;
const PANEL = 61;
const SHARED_PANEL = 62;
const SUB_PART = 63;

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;
const FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('cw.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCBUILDINGSTOREY(${guid(40)},$,'L0',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#21);
#42=IFCRELAGGREGATES(${guid(42)},$,$,$,#1,(#40));
#43=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(43)},$,$,$,(#50,#55),#40);
#50=IFCCURTAINWALL(${guid(50)},$,'CW-1',$,$,#51,$,$,.NOTDEFINED.);
#51=IFCLOCALPLACEMENT(#41,#21);
#55=IFCCURTAINWALL(${guid(55)},$,'CW-2',$,$,#56,$,$,.NOTDEFINED.);
#56=IFCLOCALPLACEMENT(#41,#21);
#60=IFCMEMBER(${guid(60)},$,'Mullion',$,$,#64,#80,$,.MULLION.);
#61=IFCPLATE(${guid(61)},$,'Panel',$,$,#65,#81,$,.CURTAIN_PANEL.);
#62=IFCPLATE(${guid(62)},$,'Shared Panel',$,$,#66,#82,$,.CURTAIN_PANEL.);
#63=IFCMEMBER(${guid(63)},$,'Sub',$,$,#67,#83,$,.MULLION.);
#64=IFCLOCALPLACEMENT(#51,#21);
#65=IFCLOCALPLACEMENT(#51,#21);
#66=IFCLOCALPLACEMENT(#41,#21);
#67=IFCLOCALPLACEMENT(#64,#21);
#80=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));
#81=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));
#82=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));
#83=IFCPRODUCTDEFINITIONSHAPE($,$,(#84));
#84=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#85));
#85=IFCEXTRUDEDAREASOLID($,#21,$,1.);
#90=IFCRELAGGREGATES(${guid(90)},$,$,$,#50,(#60,#61,#62));
#91=IFCRELAGGREGATES(${guid(91)},$,$,$,#55,(#62));
#92=IFCRELNESTS(${guid(92)},$,$,$,#60,(#63));
ENDSEC;
END-ISO-10303-21;
`;

function mesh(expressId: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
  } as MeshData;
}

async function seed(step = FIXTURE, withInitialView = false) {
  modelRotationBaker.clear();
  const ifcDataStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(step).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
  const meshes = [MULLION, PANEL, SHARED_PANEL, SUB_PART].map(mesh);
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const geometryResult = {
    meshes,
    totalTriangles: meshes.length,
    totalVertices: 3 * meshes.length,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    instancedGeometryAabbs: new Map(),
  } as unknown as GeometryResult;
  const mutationViews = withInitialView
    ? new Map([[MODEL, new MutablePropertyView(ifcDataStore.properties || null, MODEL)]])
    : new Map<string, MutablePropertyView>();
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore, geometryResult, maxExpressId: 200 }),
    geometryResult,
    editEnabled: true,
    collabRoomId: null,
    changeSets: new Map(),
    activeChangeSetId: null,
    modelPlacement: emptyPlacementState(),
    mutationViews,
    storeEditors: new Map(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    dirtyModels: new Set(),
    mutationVersion: 0,
    removedMeshes: new Map(),
    removedNewEntities: new Map(),
    hiddenEntities: new Set(),
    pendingMeshRemovals: null,
  });
  return { ifcDataStore };
}

const drawn = () => useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes
  .map((m) => m.expressId)
  .sort((a, b) => a - b);

describe('viewer bim.store.removeWithParts (#16138)', () => {
  it('preview: true reports removed and kept without touching history, version, dirty state, or meshes', async () => {
    await seed();
    const adapter = createStoreAdapter(useViewerStore);
    const preview = adapter.removeWithParts!({ modelId: MODEL, expressId: CW1 }, { preview: true });

    assert.deepEqual(preview.removed.map((r) => r.expressId), [CW1, MULLION, SUB_PART, PANEL]);
    assert.deepEqual(preview.kept.map((k) => k.ref.expressId), [SHARED_PANEL]);
    assert.equal(preview.preview, true);

    const state = useViewerStore.getState();
    assert.equal(state.mutationVersion, 0);
    assert.equal(state.dirtyModels.size, 0);
    assert.equal(state.mutationViews.size, 0);
    assert.equal(state.undoStacks.get(MODEL)?.length ?? 0, 0);
    assert.deepEqual(drawn(), [MULLION, PANEL, SHARED_PANEL, SUB_PART]);
  });

  it('removes whole and non-shared parts as one undo step, updates 3D meshes, and supports undo and redo', async () => {
    const { ifcDataStore } = await seed(FIXTURE, true);
    const adapter = createStoreAdapter(useViewerStore);
    const result = adapter.removeWithParts!({ modelId: MODEL, expressId: CW1 });

    assert.deepEqual(result.removed.map((r) => r.expressId), [CW1, MULLION, SUB_PART, PANEL]);
    assert.deepEqual(result.kept.map((k) => k.ref.expressId), [SHARED_PANEL]);
    assert.equal(result.preview, false);
    assert.deepEqual(drawn(), [SHARED_PANEL]);

    const stateAfter = useViewerStore.getState();
    assert.ok(stateAfter.dirtyModels.has(MODEL));
    assert.ok(stateAfter.mutationVersion > 0);
    const undoEntries = stateAfter.undoStacks.get(MODEL) ?? [];
    assert.ok(undoEntries.length > 0);
    // Every recorded mutation shares one single batchId so one undo reverts everything.
    const batchIds = new Set(undoEntries.map((m) => stateAfter.mutationBatchTags.get(m.id)));
    assert.equal(batchIds.size, 1);

    // Exported STEP has no removed parts and retains the shared panel.
    const exported = new TextDecoder().decode(
      new StepExporter(ifcDataStore, stateAfter.mutationViews.get(MODEL)).export({
        schema: 'IFC4',
        applyMutations: true,
        timeStamp: '2027-01-02T00:00:00',
      }).content,
    );
    assert.doesNotMatch(exported, /^#50=/m);
    assert.doesNotMatch(exported, /^#60=/m);
    assert.doesNotMatch(exported, /^#61=/m);
    assert.doesNotMatch(exported, /^#63=/m);
    assert.match(exported, /^#62=/m);

    // One single undo restores all parts and all meshes.
    useViewerStore.getState().undo(MODEL);
    assert.deepEqual(drawn(), [MULLION, PANEL, SHARED_PANEL, SUB_PART]);
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length ?? 0, 0);
    const viewAfterUndo = useViewerStore.getState().mutationViews.get(MODEL)!;
    for (const id of [CW1, MULLION, PANEL, SUB_PART]) {
      assert.equal(viewAfterUndo.isDeleted(id), false, `#${id} restored on undo`);
    }

    // One single redo removes them all again without hiding plain helper records.
    useViewerStore.getState().redo(MODEL);
    assert.deepEqual(drawn(), [SHARED_PANEL]);
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], []);
    for (const id of [CW1, MULLION, PANEL, SUB_PART]) {
      assert.equal(viewAfterUndo.isDeleted(id), true, `#${id} removed again on redo`);
    }
  });

  it('refuses a storey without modifying state and returns empty for an unknown ref', async () => {
    await seed();
    const adapter = createStoreAdapter(useViewerStore);

    assert.throws(
      () => adapter.removeWithParts!({ modelId: MODEL, expressId: STOREY }),
      /IfcBuildingStorey/,
    );
    assert.equal(useViewerStore.getState().mutationVersion, 0);
    assert.equal(useViewerStore.getState().dirtyModels.size, 0);
    assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length ?? 0, 0);

    const unknown = adapter.removeWithParts!({ modelId: MODEL, expressId: 9999 });
    assert.deepEqual(unknown, { removed: [], kept: [], preview: false });
    assert.equal(useViewerStore.getState().mutationVersion, 0);
  });

  it('preserves a surviving sibling after a named RelatedObjects edit across remove, save, undo, and redo (Point 1)', async () => {
    const { ifcDataStore } = await seed(FIXTURE, true);
    const view = useViewerStore.getState().mutationViews.get(MODEL)!;
    view.setAttribute(90, 'RelatedObjects', '(#60,#61)');

    const adapter = createStoreAdapter(useViewerStore);
    const result = adapter.removeWithParts!({ modelId: MODEL, expressId: MULLION });
    assert.deepEqual(result.removed.map((r) => r.expressId), [MULLION, SUB_PART]);
    assert.equal(view.isDeleted(90), false, 'rel #90 stays alive for sibling #61');
    assert.deepEqual(view.getPositionalMutationsForEntity(90)?.get(5), ['#61']);

    const exported = new TextDecoder().decode(
      new StepExporter(ifcDataStore, view).export({
        schema: 'IFC4',
        applyMutations: true,
        timeStamp: '2027-01-02T00:00:00',
      }).content,
    );
    assert.match(exported, /^#90=IFCRELAGGREGATES\([^;]*,#50,\(#61\)\);$/m);

    useViewerStore.getState().undo(MODEL);
    assert.equal(view.isDeleted(MULLION), false);
    assert.equal(view.isDeleted(SUB_PART), false);
    assert.equal(view.getAttributeMutationsForEntity(90).find((a) => a.name === 'RelatedObjects')?.value, '(#60,#61)');

    useViewerStore.getState().redo(MODEL);
    assert.equal(view.isDeleted(MULLION), true);
    assert.equal(view.isDeleted(SUB_PART), true);
    assert.equal(view.isDeleted(90), false);
    assert.deepEqual(view.getPositionalMutationsForEntity(90)?.get(5), ['#61']);
  });

  it('plans only once per viewer call and scans meshes only once across batch redo (Speed)', async (t) => {
    const { ifcDataStore } = await seed(FIXTURE, true);
    const state = useViewerStore.getState;
    const origGetEdges = ifcDataStore.relationships.forward.getEdges.bind(ifcDataStore.relationships.forward);
    let cwForwardReads = 0;
    ifcDataStore.relationships.forward.getEdges = (id, type) => {
      if (id === CW1 && type === undefined) cwForwardReads++;
      return origGetEdges(id, type);
    };
    const origPrune = state().pruneGeometryMeshes;
    let pruneCalls = 0;
    useViewerStore.setState({
      pruneGeometryMeshes: (ids) => {
        pruneCalls++;
        return origPrune(ids);
      },
    });
    t.after(() => {
      ifcDataStore.relationships.forward.getEdges = origGetEdges;
      useViewerStore.setState({ pruneGeometryMeshes: origPrune });
    });

    const adapter = createStoreAdapter(useViewerStore);
    adapter.removeWithParts!({ modelId: MODEL, expressId: CW1 });
    // One plan: extractExactRelatedIds reads forward edges for Aggregates + Nests once (2 calls), never 4.
    assert.equal(cwForwardReads, 2, 'viewer must plan only once per removeWithParts call');
    assert.equal(pruneCalls, 1, 'initial remove prunes all removed part meshes in one batch');

    state().undo(MODEL);
    assert.deepEqual(drawn(), [MULLION, PANEL, SHARED_PANEL, SUB_PART]);

    // Track mesh scans on redo: batch redo must prune and scan meshes once, not once per deleted record.
    pruneCalls = 0;
    let meshArrayReads = 0;
    const model = state().models.get(MODEL)!;
    const rawMeshes = model.geometryResult!.meshes;
    const countedGeo = {
      ...model.geometryResult!,
      get meshes() {
        meshArrayReads++;
        return rawMeshes;
      },
    } as unknown as GeometryResult;
    const nextModels = new Map(state().models);
    nextModels.set(MODEL, { ...model, geometryResult: countedGeo });
    useViewerStore.setState({ models: nextModels, geometryResult: countedGeo });

    state().redo(MODEL);
    assert.equal(pruneCalls, 1, 'batch redo must call pruneGeometryMeshes once, not once per deleted entity');
    assert.ok(meshArrayReads <= 2, `batch redo must scan meshes once (saw ${meshArrayReads} reads)`);
    assert.deepEqual(drawn(), [SHARED_PANEL]);
  });

  it('rolls back applied redo steps and leaves both stacks unmoved if the final pending delete flush throws', async (t) => {
    t.mock.method(console, 'error', () => {});
    await seed(FIXTURE, true);
    const state = useViewerStore.getState;
    // Remove PANEL's mesh so redo must resolve its published id via toGlobalId to hide it.
    const model = state().models.get(MODEL)!;
    const withoutPanel = {
      ...model.geometryResult!,
      meshes: model.geometryResult!.meshes.filter((m) => m.expressId !== PANEL),
    } as GeometryResult;
    const nextModels = new Map(state().models);
    nextModels.set(MODEL, { ...model, geometryResult: withoutPanel });
    useViewerStore.setState({ models: nextModels, geometryResult: withoutPanel });

    const adapter = createStoreAdapter(useViewerStore);
    adapter.removeWithParts!({ modelId: MODEL, expressId: CW1 });
    state().undo(MODEL);

    const view = state().mutationViews.get(MODEL)!;
    const undoBefore = (state().undoStacks.get(MODEL) ?? []).map((m) => m.id);
    const redoBefore = (state().redoStacks.get(MODEL) ?? []).map((m) => m.id);
    assert.ok(redoBefore.length > 0);

    const origToGlobalId = state().toGlobalId;
    t.after(() => useViewerStore.setState({ toGlobalId: origToGlobalId }));
    useViewerStore.setState({
      toGlobalId: (modelId, expressId) => {
        if (expressId === PANEL) throw new Error('published id lookup failed');
        return origToGlobalId(modelId, expressId);
      },
    });

    assert.doesNotThrow(() => state().redo(MODEL));
    for (const id of [CW1, MULLION, PANEL, SUB_PART]) {
      assert.equal(view.isDeleted(id), false, `#${id} rolled back when final redo flush threw`);
    }
    assert.deepEqual(drawn(), [MULLION, SHARED_PANEL, SUB_PART]);
    assert.deepEqual([...state().hiddenEntities], []);
    assert.deepEqual((state().undoStacks.get(MODEL) ?? []).map((m) => m.id), undoBefore, 'undo stack unmoved');
    assert.deepEqual((state().redoStacks.get(MODEL) ?? []).map((m) => m.id), redoBefore, 'redo stack unmoved');
  });

  it('continues restoring unrelated batch edits and dedicated mesh prunes when recovery delete flushes throw twice', async (t) => {
    t.mock.method(console, 'error', () => {});
    await seed(FIXTURE, true);
    const state = useViewerStore.getState;
    // Keep MULLION and SHARED_PANEL meshed; leave PANEL and SUB_PART without meshes so their recovery flushes call toGlobalId.
    const model = state().models.get(MODEL)!;
    const partialGeo = {
      ...model.geometryResult!,
      meshes: model.geometryResult!.meshes.filter((m) => m.expressId === MULLION || m.expressId === SHARED_PANEL),
    } as GeometryResult;
    const nextModels = new Map(state().models);
    nextModels.set(MODEL, { ...model, geometryResult: partialGeo });
    useViewerStore.setState({ models: nextModels, geometryResult: partialGeo });

    const view = state().mutationViews.get(MODEL)!;
    // Mixed batch: delete meshed MULLION + unmeshed PANEL -> edit CW2.Name -> delete unmeshed SUB_PART -> edit CW2.Description.
    view.deleteEntity(MULLION);
    view.deleteEntity(PANEL);
    view.setAttribute(CW2, 'Name', 'Edited-1', 'CW-2');
    view.deleteEntity(SUB_PART);
    view.setAttribute(CW2, 'Description', 'Edited-2', '$');
    const batch = view.getMutations();
    state().recordMutationBatch(MODEL, batch);
    // Simulate MULLION's mesh having been stashed & pruned when the batch originally ran.
    useViewerStore.setState((s) => {
      const m = s.models.get(MODEL)!;
      const kept = m.geometryResult!.meshes.filter((meshItem) => meshItem.expressId !== MULLION);
      const stashed = m.geometryResult!.meshes.filter((meshItem) => meshItem.expressId === MULLION);
      const nextM = new Map(s.models);
      const geo = { ...m.geometryResult!, meshes: kept } as GeometryResult;
      nextM.set(MODEL, { ...m, geometryResult: geo });
      const nextRemoved = new Map(s.removedMeshes);
      nextRemoved.set(`${MODEL}:${MULLION}`, { meshes: stashed });
      return { models: nextM, geometryResult: geo, removedMeshes: nextRemoved };
    });

    const undoBefore = (state().undoStacks.get(MODEL) ?? []).map((m) => m.id);
    const origToGlobalId = state().toGlobalId;
    const origMirrorRestore = state().mirrorEntityRestore;
    const origRoomId = state().collabRoomId;
    const origRoomModels = state().collabRoomModels;
    const origCanEdit = state().canCollabEdit;
    t.after(() => useViewerStore.setState({
      toGlobalId: origToGlobalId,
      mirrorEntityRestore: origMirrorRestore,
      collabRoomId: origRoomId,
      collabRoomModels: origRoomModels,
      canCollabEdit: origCanEdit,
    }));

    let flushThrows = 0;
    let mullionRefusals = 0;
    useViewerStore.setState({
      collabRoomId: 'recovery-test',
      collabRoomModels: new Map([[MODEL, roomSlotRef(0)]]),
      canCollabEdit: () => true,
      // Undo fails when restoring MULLION (last mutation popped from top).
      mirrorEntityRestore: (_modelId, entityId) => {
        if (entityId === MULLION) {
          mullionRefusals++;
          throw new Error('room refused mullion restore');
        }
        return true;
      },
      // During recovery, both unmeshed deletes (PANEL before CW2.Name, SUB_PART before CW2.Description) throw on hide lookup while tombstoned.
      toGlobalId: (modelId, expressId) => {
        if ((expressId === PANEL || expressId === SUB_PART) && view.isDeleted(expressId)) {
          flushThrows++;
          throw new Error(`published id missing for #${expressId}`);
        }
        return origToGlobalId(modelId, expressId);
      },
    });

    state().undo(MODEL);

    assert.equal(mullionRefusals, 1, 'the room must refuse the first restore, or recovery never runs');
    assert.equal(flushThrows, 2, 'recovery delete flush must have thrown twice (before each unrelated edit)');
    assert.equal(view.getAttributeMutationsForEntity(CW2).find((a) => a.name === 'Name')?.value, 'Edited-1', 'first unrelated edit restored despite flush throw');
    assert.equal(view.getAttributeMutationsForEntity(CW2).find((a) => a.name === 'Description')?.value, 'Edited-2', 'second unrelated edit restored despite second flush throw');
    for (const id of [MULLION, PANEL, SUB_PART]) assert.equal(view.isDeleted(id), true, `#${id} stays tombstoned`);
    assert.deepEqual(drawn(), [SHARED_PANEL], 'dedicated mesh of MULLION stays pruned despite sibling lookup throw');
    assert.equal(state().removedMeshes.has(`${MODEL}:${MULLION}`), true, 'MULLION mesh stays in stash');
    assert.deepEqual((state().undoStacks.get(MODEL) ?? []).map((m) => m.id), undoBefore, 'undo stack unmoved');
    assert.deepEqual(state().redoStacks.get(MODEL) ?? [], [], 'redo stack still empty');
  });
});
