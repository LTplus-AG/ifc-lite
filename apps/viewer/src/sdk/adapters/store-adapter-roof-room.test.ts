/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { before, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { initSync } from '@ifc-lite/wasm';
import { getFootprintRoofPlaneParts } from '@ifc-lite/create';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { createCollabSession, createEntity, deleteEntity, setAttribute, setPropertyValue, getPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity } from '@ifc-lite/collab';
import { useViewerStore } from '@/store';
import { bindRoomPropertyApi } from '@/lib/collab/room-property-api';
import { registerStoreSlot, registerEntityPath, pathForGuid, pathForEntity } from '@/lib/collab/entity-paths';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import { MODEL, seedNativeSdkModel, settle, nativeSdkMeshes } from '@/test/native-sdk-model';
import { disposeRemeshClient, setRemeshClientFactory } from '@/lib/remesh/remesh-service';

before(() => initSync({ module: readFileSync(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url)) }));

// #9453: a real publication failure must leave the shared building whole,
// surface a notice, and never damage the previous edit's native Undo result.
for (const failure of [{ kind: 'property', at: 1 }, { kind: 'property', at: 3 }, { kind: 'quantity', at: 8 }]) it(`roof room ${failure.kind} failure after ${failure.at} writes preserves native rooms and Undo (#9453, #9357)`, async t => {
  const { store, view, adapter } = await seedNativeSdkModel();
  const failAt = failure.at;
  t.after(() => { disposeRemeshClient(); setRemeshClientFactory(null); });
  bindRoomPropertyApi({ getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity });
  t.after(() => bindRoomPropertyApi({ getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity }));
  const session = await createCollabSession({ roomId: 'Roof review room', user: { id: 'owner', name: 'Owner' }, provider: 'memory' });
  t.after(() => session.dispose());
  const slot = { slotId: 'm0', pathPrefix: '/m0' };
  registerStoreSlot(store, slot);
  const restoredWithoutGuid: number[] = [];
  useViewerStore.setState({ collabRoomId: session.roomId, collabSession: session, collabGeometryNotice: null,
    collabRoomModels: new Map([[MODEL, slot]]),
    mirrorEntityCreate: (_model, id, type, guid) => {
      const previousPath = pathForEntity(store, id);
      if (!guid) { assert.ok(previousPath, 'Undo retains the original expressId and registered room path'); restoredWithoutGuid.push(id); }
      const path = previousPath ?? (guid ? pathForGuid(store, guid) : null);
      assert.ok(path);
      session.transact(() => createEntity(session.doc, path, { ifcClass: type }));
      registerEntityPath(store, id, path);
    },
    mirrorEntityRemove: (_model, id) => {
      const path = pathForEntity(store, id);
      if (path) session.transact(() => deleteEntity(session.doc, path));
      // Match production: a tombstone retains identity for restoring the same id.
    },
    mirrorAttributeEdit: (_model, id, name, value) => {
      const path = pathForEntity(store, id); assert.ok(path);
      session.transact(() => setAttribute(session.doc, path, name, value));
    },
    mirrorPropertyEdit: (_model, id, pset, name, value) => {
      const path = pathForEntity(store, id); assert.ok(path);
      assert.ok(typeof value === 'string' || typeof value === 'number');
      session.transact(() => setPropertyValue(session.doc, path, pset, name,
        { type: typeof value === 'number' ? 'IfcReal' : 'IfcText', value }));
    },
  });
  const space = adapter.addSpace(MODEL, 42, { Position: [0,0,0], Width: 4, Depth: 3, Height: 3, Name: 'Room under roof' });
  // The quantity case also proves that a gable-to-hip edit publishes newly
  // created slab parts before attempting to write their room quantities (#9357).
  const startsGable = failure.kind === 'quantity';
  const roof = adapter.addRoof(MODEL, 42, { Position: [0,0,3], Width: 10, Depth: 8, Thickness: .25,
    EdgeSlopes: startsGable ? [Math.PI/6,0,Math.PI/6,0] : Array(4).fill(Math.PI / 6) });
  await settle();
  // Export-only sets receive fresh GlobalIds per serialization. Preserve every
  // persisted native entity, and compare virtual property/quantity values below.
  // @raw-entity-enumeration-ok exact source/overlay identity is the Undo invariant
  const bytes = () => ({ content: editedModelBytes(store, view),
    ids: new Set([...store.entityIndex.byId.keys(), ...view.getNewEntities().map(entity => entity.expressId)]) });
  const nativeGraph = async (snapshot: ReturnType<typeof bytes>) => {
    const source = snapshot.content;
    const parsed = await new IfcParser().parseColumnar(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength), { disableWorkerScan: true });
    return { schema: parsed.schemaVersion, entities: [...snapshot.ids].sort((a,b) => a-b).flatMap(expressId => {
      const entity = parsed.getEntity(expressId);
      return entity ? [{ expressId, type: entity.type, attributes: entity.attributes }] : [];
    }) };
  };
  const properties = () => structuredClone(view.getForEntity(roof.expressId));
  const sharedDefinitionValues = (definition: { name: string; properties: Array<{ name: string }> }) => {
    const path = pathForEntity(store, roof.expressId); assert.ok(path);
    return Object.fromEntries(definition.properties.map(property => [property.name,
      structuredClone(getPropertyValue(session.doc, path, definition.name, property.name)?.value)]));
  };
  const mesh = (id: number) => {
    const ids = new Set(id === roof.expressId ? getFootprintRoofPlaneParts(store, view, id) : [id]);
    return structuredClone(nativeSdkMeshes().filter(part => ids.has(part.expressId)).sort((a, b) => a.expressId - b.expressId));
  };
  const roomQuantities = async () => {
    const source = editedModelBytes(store, view);
    const parsed = await new IfcParser().parseColumnar(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength), { disableWorkerScan: true });
    return extractQuantitiesOnDemand(parsed, space.expressId).map(({ name, quantities }) => ({ name, quantities }));
  };
  const beforeProperties = properties();
  const initialDefinition = beforeProperties.find(set => set.name === 'IfcLite_RoofFootprint');
  assert.ok(initialDefinition);
  assert.deepEqual(sharedDefinitionValues(initialDefinition), Object.fromEntries(initialDefinition.properties.map(p => [p.name, p.value])),
    'creation publishes the footprint before any edit (#9357 item 7)');
  const initialParts = getFootprintRoofPlaneParts(store, view, roof.expressId);
  assert.equal(initialParts.length, startsGable ? 2 : 4);
  for (const id of initialParts) {
    const path = pathForEntity(store, id); assert.ok(path);
    assert.equal(getPropertyValue(session.doc, path, 'Pset_SlabCommon', 'PitchAngle')?.type, 'IfcPlaneAngleMeasure');
    const volume = view.getQuantitiesForEntity(id).find(q => q.name === 'Qto_SlabBaseQuantities')?.quantities.find(q => q.name === 'NetVolume')?.value;
    assert.ok(typeof volume === 'number' && Number.isFinite(volume) && volume > 0);
    assert.equal(getQuantityValue(session.doc, path, 'Qto_SlabBaseQuantities', 'NetVolume'), volume);
  }

  const before = bytes(), spaceMesh = mesh(space.expressId), roofMesh = mesh(roof.expressId), spaceQuantities = await roomQuantities();
  assert.ok(spaceMesh.length > 0 && roofMesh.length > 0, 'the real native mesher produced both roof and room');
  assert.ok(spaceQuantities.length > 0, 'the exported room has real quantities');
  const edit = adapter.editRoof; assert.ok(edit);
  edit(roof, { EdgeSlopes: startsGable ? Array(4).fill(Math.PI / 6) : [Math.PI/6,0,Math.PI/6,0], Overhang: .25 });
  await settle();
  const editedProperties = properties(), editedRoofMesh = mesh(roof.expressId);
  const publishedDefinition = editedProperties.find(set => set.name === 'IfcLite_RoofFootprint'); assert.ok(publishedDefinition);
  assert.deepEqual(sharedDefinitionValues(publishedDefinition), Object.fromEntries(publishedDefinition.properties.map(p => [p.name, p.value])),
    'a successful edit publishes the recorded definition with its native body (#9357)');
  assert.equal(sharedDefinitionValues(publishedDefinition).Overhang, .25);
  const edited = bytes(), peerBefore = session.snapshot().data;
  // Not part of the snapshot: the type and unit each measure was written with (#14866).
  const sentTypes = () => session.doc.getMap('quantities.types').toJSON(), typesBefore = sentTypes();
  assert.ok(Object.values(typesBefore).some((sent) => (sent as { type?: string }).type === 'IfcQuantityArea'), 'roof measures say what they are');
  const historyState = useViewerStore.getState();
  const historyStack = historyState.undoStacks.get(MODEL) ?? [];
  const historyDepth = historyStack.length;
  const redoDepth = historyState.redoStacks.get(MODEL)?.length ?? 0;
  const historyBatchId = historyState.mutationBatchTags.get(historyStack.at(-1)?.id ?? '');
  const historyBatchCount = historyBatchId === undefined ? 1 : historyStack.filter(mutation => historyState.mutationBatchTags.get(mutation.id) === historyBatchId).length;
  const original = useViewerStore.getState().mirrorPropertyEdit;
  let writes = 0;
  if (failure.kind === 'property') {
    useViewerStore.setState({ mirrorPropertyEdit: (...args) => { original(...args); if (++writes === failAt) throw new Error('Injected roof room publication failure'); } });
  } else {
    let failed = false;
    bindRoomPropertyApi({ getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, deleteQuantityValue, declaredQuantity,
      setQuantityValue: (...args) => {
        setQuantityValue(...args);
        if (!failed && ++writes === failAt) { failed = true; throw new Error('Injected roof room publication failure'); }
      } });
  }
  t.after(() => useViewerStore.setState({ mirrorPropertyEdit: original }));
  assert.throws(() => edit(roof, { Overhang: .5 }), /Injected roof room publication failure/);
  assert.equal(writes, failAt, 'failure followed actual room metadata writes');
  assert.deepEqual(session.snapshot().data, peerBefore, 'no partial roof definition or room graph survives');
  assert.deepEqual(sentTypes(), typesBefore, 'nor a type or unit of a measure that was taken back');
  assert.deepEqual(await nativeGraph(bytes()), await nativeGraph(edited), 'a refused publication commits no persisted native edit');
  assert.deepEqual(properties(), editedProperties, 'refusal preserves every recorded roof property');
  assert.deepEqual(mesh(space.expressId), spaceMesh, 'room mesh stays consistent during refusal');
  assert.deepEqual(await roomQuantities(), spaceQuantities, 'room quantities stay consistent during refusal');
  assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length, historyDepth, 'refusal adds no Undo step');
  const notice = useViewerStore.getState().consumeCollabGeometryNotice();
  assert.match(notice ?? '', /Roof review room/);
  assert.match(notice ?? '', /roof|Roof/);
  useViewerStore.setState({ mirrorPropertyEdit: original });
  bindRoomPropertyApi({ getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity });
  let transactions = 0;
  const observe = () => { transactions++; };
  session.doc.on('afterTransaction', observe);
  const historyWrites: Array<'undo' | 'redo'> = [];
  const failNextHistoryPublication = (direction: 'undo' | 'redo') => {
    let fail = true;
    bindRoomPropertyApi({ getPropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity, deletePropertyValue,
      setPropertyValue: (...args) => {
        setPropertyValue(...args);
        if (fail) { fail = false; historyWrites.push(direction); throw new Error(`Injected ${direction} roof history publication failure`); }
      } });
  };
  const editedDefinition = editedProperties.find(set => set.name === 'IfcLite_RoofFootprint'); assert.ok(editedDefinition);
  const sharedBeforeUndo = sharedDefinitionValues(editedDefinition);
  failNextHistoryPublication('undo');
  assert.doesNotThrow(() => useViewerStore.getState().undo(MODEL), 'Undo completes when its follow-up roof definition publish fails');
  bindRoomPropertyApi({ getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity });
  session.doc.off('afterTransaction', observe);
  assert.deepEqual(historyWrites, ['undo'], 'the injected failure occurred during Undo publication');
  assert.equal(transactions, 1, 'Undo publishes its body and definition atomically');
  assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length, historyDepth - historyBatchCount, 'failed follow-up publication remains one Undo step');
  assert.equal(useViewerStore.getState().redoStacks.get(MODEL)?.length, redoDepth + historyBatchCount, 'Undo remains available for Redo');
  const undoNotice = useViewerStore.getState().consumeCollabGeometryNotice();
  assert.match(undoNotice ?? '', /Roof review room/);
  assert.match(undoNotice ?? '', /Undo|history|shared/i);
  assert.deepEqual(sharedDefinitionValues(editedDefinition), sharedBeforeUndo, 'failed Undo publication restores the complete previous shared definition');
  await settle();
  assert.deepEqual(await nativeGraph(bytes()), await nativeGraph(before), 'Undo restores the complete persisted roof and room IFC graph');
  assert.deepEqual(properties(), beforeProperties, 'Undo restores the recorded roof definition');
  assert.deepEqual(mesh(roof.expressId), roofMesh, 'Undo restores actual native roof meshes');
  assert.deepEqual(mesh(space.expressId), spaceMesh, 'Undo preserves actual native room meshes');
  assert.deepEqual(await roomQuantities(), spaceQuantities, 'Undo preserves exported room quantities');
  assert.ok(restoredWithoutGuid.length > 0, 'Undo exercised restored geometry identities without GUIDs');
  const sharedBeforeRedo = sharedDefinitionValues(editedDefinition);
  transactions = 0;
  session.doc.on('afterTransaction', observe);
  failNextHistoryPublication('redo');
  assert.doesNotThrow(() => useViewerStore.getState().redo(MODEL), 'Redo completes when its follow-up roof definition publish fails');
  bindRoomPropertyApi({ getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity });
  session.doc.off('afterTransaction', observe);
  assert.deepEqual(historyWrites, ['undo', 'redo'], 'the second injected failure occurred during Redo publication');
  assert.equal(transactions, 1, 'Redo publishes its body and definition atomically');
  assert.equal(useViewerStore.getState().undoStacks.get(MODEL)?.length, historyDepth, 'failed follow-up publication adds no extra Undo step');
  assert.equal(useViewerStore.getState().redoStacks.get(MODEL)?.length, redoDepth, 'Redo leaves no extra replay step');
  const redoNotice = useViewerStore.getState().consumeCollabGeometryNotice();
  assert.match(redoNotice ?? '', /Roof review room/);
  assert.match(redoNotice ?? '', /Redo|history|shared/i);
  assert.deepEqual(sharedDefinitionValues(editedDefinition), sharedBeforeRedo, 'failed Redo publication restores the complete previous shared definition');
  await settle();
  assert.deepEqual(await nativeGraph(bytes()), await nativeGraph(edited), 'Redo restores the complete edited IFC graph');
  assert.deepEqual(properties(), editedProperties, 'Redo restores the edited roof definition');
  assert.deepEqual(mesh(roof.expressId), editedRoofMesh, 'Redo restores actual edited native roof meshes');
  assert.deepEqual(mesh(space.expressId), spaceMesh, 'Redo preserves actual native room meshes');
  assert.deepEqual(await roomQuantities(), spaceQuantities, 'Redo preserves exported room quantities');
});
