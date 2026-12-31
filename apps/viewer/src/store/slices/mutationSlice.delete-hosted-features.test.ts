/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14626: deleting an element takes its projections and surface features out of the model, so their meshes and tree
 * rows have to go with them. Both ways into the removal are driven through the real store: the viewer's own
 * `removeEntity` and the `bim.store.removeEntity` adapter. Redo hides no more than the delete did (#14680).
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter';
import { applyRedoToView } from './mutation-history-apply';
import { modelEditTarget } from './mutation-modelling-records';
import { seedSharedMeshedIds } from '@/lib/object-count';
import { registerAuthoredElement } from '@/utils/spatialHierarchy';

const MODEL = 'm', STOREY = 40, WALL = 50, OTHER_WALL = 55, OPENING = 57, PROJECTION = 60, MARKING = 70, SHARED_MARKING = 71;

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;
const FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3'));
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
#50=IFCWALL(${guid(50)},$,'Host',$,$,#51,#85,$,$);
#51=IFCLOCALPLACEMENT(#41,#21);
#55=IFCWALL(${guid(55)},$,'Other host',$,$,#56,#86,$,$);
#56=IFCLOCALPLACEMENT(#41,#21);
#57=IFCOPENINGELEMENT(${guid(57)},$,'Opening without a shape',$,$,#58,$,$,$);
#58=IFCLOCALPLACEMENT(#51,#21);
#59=IFCRELVOIDSELEMENT(${guid(59)},$,$,$,#50,#57);
#60=IFCPROJECTIONELEMENT(${guid(60)},$,'Projection',$,$,#61,#80,$,$);
#61=IFCLOCALPLACEMENT(#51,#21);
#62=IFCRELPROJECTSELEMENT(${guid(62)},$,$,$,#50,#60);
#70=IFCSURFACEFEATURE(${guid(70)},$,'Marking',$,$,#72,#81,$,$);
#71=IFCSURFACEFEATURE(${guid(71)},$,'Shared marking',$,$,#73,#82,$,$);
#72=IFCLOCALPLACEMENT(#51,#21);
#73=IFCLOCALPLACEMENT(#41,#21);
#80=IFCPRODUCTDEFINITIONSHAPE($,$,(#83));
#81=IFCPRODUCTDEFINITIONSHAPE($,$,(#83));
#82=IFCPRODUCTDEFINITIONSHAPE($,$,(#83));
#85=IFCPRODUCTDEFINITIONSHAPE($,$,(#83));
#86=IFCPRODUCTDEFINITIONSHAPE($,$,(#83));
#83=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#84));
#84=IFCEXTRUDEDAREASOLID($,#21,$,1.);
#74=IFCRELADHERESTOELEMENT(${guid(74)},$,$,$,#50,(#70,#71));
#75=IFCRELADHERESTOELEMENT(${guid(75)},$,$,$,#55,(#71));
ENDSEC;
END-ISO-10303-21;
`;

function mesh(expressId: number, entityIds?: number[]): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
    ...(entityIds ? { entityIds: Uint32Array.from(entityIds) } : {}),
  } as MeshData;
}

async function seed(meshes: MeshData[] = [WALL, OTHER_WALL, PROJECTION, MARKING, SHARED_MARKING].map(id => mesh(id)), instanced: number[] = []) {
  modelRotationBaker.clear();
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(FIXTURE).buffer as ArrayBuffer, { disableWorkerScan: true });
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const geometryResult = {
    meshes, totalTriangles: meshes.length, totalVertices: 3 * meshes.length,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    instancedGeometryAabbs: new Map(instanced.map(id => [id, { min: [0, 0, 0], max: [1, 1, 1] }])),
  } as unknown as GeometryResult;
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore, geometryResult, maxExpressId: 200 }),
    geometryResult, editEnabled: true, collabRoomId: null, changeSets: new Map(), activeChangeSetId: null, modelPlacement: emptyPlacementState(),
    mutationViews: new Map([[MODEL, new MutablePropertyView(ifcDataStore.properties || null, MODEL)]]), storeEditors: new Map(),
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(),
    removedMeshes: new Map(), removedNewEntities: new Map(), hiddenEntities: new Set(), pendingMeshRemovals: null,
  });
  return { ifcDataStore, geometryResult };
}

const drawn = () => useViewerStore.getState().models.get(MODEL)!.geometryResult!.meshes.map(m => m.expressId).sort((a, b) => a - b);
const hidden = () => [...useViewerStore.getState().hiddenEntities].sort((a, b) => a - b);

const CALLERS: readonly [string, (id: number) => boolean][] = [
  ['store removeEntity', id => useViewerStore.getState().removeEntity(MODEL, id)],
  ['bim.store.removeEntity', id => createStoreAdapter(useViewerStore).removeEntity({ modelId: MODEL, expressId: id })],
];

for (const [name, remove] of CALLERS) describe(`deleting a host takes its features out of the scene (#14626): ${name}`, () => {
  it('drops the meshes of its projection and surface feature; undo brings each back once, redo drops them again', async () => {
    await seed();
    assert.equal(remove(WALL), true);
    assert.deepEqual(drawn(), [OTHER_WALL, SHARED_MARKING], 'the surface feature another wall still has stays drawn');
    assert.ok([WALL, PROJECTION, MARKING].every(id => useViewerStore.getState().pendingMeshRemovals?.has(id)), 'the renderer is told to drop all three');
    assert.deepEqual(hidden(), [], 'neither what left the scene nor the opening, which has no shape, counts as hidden');

    useViewerStore.getState().undo(MODEL);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL, PROJECTION, MARKING, SHARED_MARKING]);
    assert.equal(useViewerStore.getState().pendingMeshRemovals, null, 'no queued removal may take a restored mesh out again');

    useViewerStore.getState().redo(MODEL);
    assert.deepEqual(drawn(), [OTHER_WALL, SHARED_MARKING]);
    assert.deepEqual(hidden(), [], 'redo hides neither the plain records nor what left the scene');
  });

  it('drops the features whose only relationship to a host is deleted, not the host; undo brings them back (#14854)', async () => {
    await seed();
    assert.equal(remove(62), true);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL, MARKING, SHARED_MARKING], 'the projection');
    assert.equal(remove(74), true);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL, SHARED_MARKING], 'the marking, not the one another wall still has');
    assert.equal(remove(75), true);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL]);
    assert.ok(![PROJECTION, MARKING, SHARED_MARKING].some(id => hidden().includes(id)), 'they left the scene, so they do not count as hidden');

    useViewerStore.getState().undo(MODEL);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL, SHARED_MARKING]);
    useViewerStore.getState().undo(MODEL);
    useViewerStore.getState().undo(MODEL);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL, PROJECTION, MARKING, SHARED_MARKING]);
  });

  it('drops a shared surface feature with its last host', async () => {
    await seed();
    remove(WALL);
    assert.equal(remove(OTHER_WALL), true);
    assert.deepEqual(drawn(), []);
  });

  it('hides a feature that is drawn as an instance or in a mesh other elements share, and shows it again on undo', async () => {
    await seed([mesh(WALL), mesh(OTHER_WALL, [OTHER_WALL, MARKING])], [PROJECTION]);
    remove(WALL);
    assert.deepEqual(hidden(), [PROJECTION, MARKING], 'the opening has no shape to draw');
    useViewerStore.getState().undo(MODEL);
    assert.deepEqual(hidden(), []);
  });

  it('brings back records that have no published id, without an error, and takes them out again on redo (#14903)', async (t) => {
    await seed();
    const state = useViewerStore.getState, { toGlobalId } = state(), errors: string[] = [];
    t.after(() => useViewerStore.setState({ toGlobalId }));
    remove(WALL);
    const deleted = state().undoStacks.get(MODEL)!.filter(({ type }) => type === 'DELETE_ENTITY').map(({ entityId }) => entityId);
    const products = [WALL, OPENING, PROJECTION, MARKING], plain = deleted.filter(id => !products.includes(id));
    assert.ok(plain.length > 0, 'its placement, shape and relationships go with it');
    // As in a room model that was built again: the registry refuses the records it has not published.
    useViewerStore.setState({ toGlobalId: (modelId, id) => {
      if (plain.includes(id)) throw new Error(`Local ID ${id} is not published for model ${modelId}`);
      return toGlobalId(modelId, id);
    } });
    t.mock.method(console, 'error', (message: unknown) => { errors.push(String(message)); });
    const gone = () => deleted.filter(id => state().mutationViews.get(MODEL)!.isDeleted(id));

    state().undo(MODEL);
    assert.deepEqual(errors, []);
    assert.deepEqual(gone(), []);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL, PROJECTION, MARKING, SHARED_MARKING]);
    state().redo(MODEL);
    assert.deepEqual(errors, []);
    assert.deepEqual(gone(), deleted);
    assert.deepEqual(hidden(), []);
  });

  it('leaves nothing hidden after undo of deleting a record that is never drawn (#14903)', async () => {
    await seed();
    assert.equal(remove(62), true);
    useViewerStore.getState().undo(MODEL);
    assert.deepEqual(hidden(), []);
  });

  it('hides an opening that got its shape in the session', async () => {
    await seed();
    modelEditTarget(useViewerStore.getState(), MODEL)!.editor.setPositionalAttribute(OPENING, 6, '#80');
    remove(WALL);
    assert.deepEqual(hidden(), [OPENING]);
  });

  it('hides a host and its features in a reopened snapshot after an element was added', async () => {
    const { geometryResult } = await seed([]);
    // The snapshot has no meshes to read; its drawn ids are known for this one result object only.
    seedSharedMeshedIds(geometryResult, new Set([WALL, OTHER_WALL, PROJECTION, MARKING, SHARED_MARKING]));
    useViewerStore.getState().appendGeometryBatch(MODEL, [mesh(150)]);
    assert.notEqual(useViewerStore.getState().models.get(MODEL)!.geometryResult, geometryResult);
    remove(WALL);
    assert.deepEqual(hidden(), [WALL, PROJECTION, MARKING]);
  });

  it('hides on redo only what is still drawn, and no plain record (#14680)', async () => {
    await seed([mesh(WALL), mesh(PROJECTION), mesh(OTHER_WALL, [OTHER_WALL, PROJECTION])], [MARKING]);
    remove(WALL);
    assert.deepEqual(hidden(), [PROJECTION, MARKING], 'the projection has a mesh of its own and a part in a shared one');
    useViewerStore.getState().undo(MODEL);
    useViewerStore.getState().redo(MODEL);
    assert.deepEqual(hidden(), [PROJECTION, MARKING]);
  });

  it('hides a host and its features again on redo in a reopened snapshot after an element was added (#14680)', async () => {
    const { geometryResult } = await seed([]);
    seedSharedMeshedIds(geometryResult, new Set([WALL, OTHER_WALL, PROJECTION, MARKING, SHARED_MARKING]));
    useViewerStore.getState().appendGeometryBatch(MODEL, [mesh(150)]);
    remove(WALL);
    useViewerStore.getState().undo(MODEL);
    assert.deepEqual(hidden(), []);
    useViewerStore.getState().redo(MODEL);
    assert.deepEqual(hidden(), [WALL, PROJECTION, MARKING]);
  });

  it('takes the scene along on redo when the room refuses the deletion, and hides no plain record (#14680, #14700)', async (t) => {
    t.mock.method(console, 'error', () => {});
    await seed([mesh(WALL), mesh(OTHER_WALL), mesh(MARKING)], [PROJECTION]);
    const state = useViewerStore.getState, send = state().mirrorEntityRemove;
    t.after(() => useViewerStore.setState({ mirrorEntityRemove: send }));
    remove(WALL);
    state().undo(MODEL);
    const redone = state().redoStacks.get(MODEL)!;
    useViewerStore.setState({ mirrorEntityRemove: () => { throw new Error('offline'); } });

    // The step fails as a whole and is taken back.
    state().redo(MODEL);
    assert.deepEqual(drawn(), [WALL, OTHER_WALL, MARKING]);
    assert.deepEqual(hidden(), []);
    assert.deepEqual(state().redoStacks.get(MODEL), redone);

    // Each deletion leaves the scene as the edits say, or taking it back has no mesh to restore.
    for (const mutation of redone.filter(({ type }) => type === 'DELETE_ENTITY')) {
      assert.throws(() => applyRedoToView(state, useViewerStore.setState, MODEL, state().mutationViews.get(MODEL)!, mutation), /offline/);
    }
    assert.deepEqual(drawn(), [OTHER_WALL]);
    assert.deepEqual(hidden(), [PROJECTION], 'the opening has no shape to draw');
  });

  it('takes a feature authored in the session out of the tree and the scene, and undo puts it back', async () => {
    const { ifcDataStore: { spatialHierarchy } } = await seed();
    const { editor } = modelEditTarget(useViewerStore.getState(), MODEL)!;
    const authored = editor.addEntity('IfcSurfaceFeature', ['0000000000000000000100', null, 'New marking', null, null, null, null, null, null]).expressId;
    editor.addEntity('IfcRelAdheresToElement', ['0000000000000000000101', null, null, null, `#${WALL}`, [`#${authored}`]]);
    registerAuthoredElement(spatialHierarchy!, STOREY, authored, 'IfcSurfaceFeature', 'New marking');
    useViewerStore.getState().appendGeometryBatch(MODEL, [mesh(authored)]);
    const listed = () => spatialHierarchy!.byStorey.get(STOREY)!.includes(authored);
    assert.ok(listed() && drawn().includes(authored));

    remove(WALL);
    assert.equal(listed(), false, 'its tree row goes with it');
    assert.equal(drawn().includes(authored), false);

    useViewerStore.getState().undo(MODEL);
    assert.equal(listed(), true);
    assert.equal(drawn().filter(id => id === authored).length, 1);
  });
});
