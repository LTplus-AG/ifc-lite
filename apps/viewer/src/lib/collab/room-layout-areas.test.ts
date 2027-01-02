/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14971: splitting or merging a room in a shared room must send the new
 * areas, volume, perimeters and planned areas — in the right unit — alongside
 * the new outline, and keep them consistent across undo, redo, live peers and
 * late joiners.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType, QuantityType, type Quantity } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createRoomsInStore, roomChainInStore } from '../../../../../packages/create/src/in-store/room-store.js';
import type { RoomCandidate } from '@/lib/rooms/storey-rooms.js';
import type { LayoutFace } from '@/lib/rooms/room-layout.js';
import type { Pt } from '@/lib/rooms/plate-geometry.js';
import { syncLayoutEdit } from '@/lib/rooms/room-layout-sync.js';
import { updateRoomOutline } from '@/lib/rooms/room-writes.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { pickElementQuantities } from '@/components/viewer/tools/measure-modes/quantities.js';
import { siConverterFor } from '@/components/viewer/tools/measure-modes/quantity-source.js';
import { currentProjectUnitContext } from '@/lib/units/current-project-unit-context.js';
import { useViewerStore } from '@/store';
import { runMirrorEntityCreate, runMirrorEntityRestore } from '@/store/slices/collabSlice.mirrors.js';
import { recordModellingEdit } from '@/store/slices/mutation-modelling-records.js';
import { createModelMutationView } from '@/utils/model-mutation-view.js';
import { fakeSession, joiner, localIdOf, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import * as collabRuntime from './collab-session-runtime.js';
import { entityForPath, pathForEntity, registerStoreSlot } from './entity-paths.js';
import { bindFileRecords } from './file-records.js';
import { roomSlotRef } from './model-slot-ref.js';
import {
  applyRemoteAttribute, attachRemoteApply, mirrorAttribute, mirrorEntityDelete,
  mirrorProperty, mirrorPropertyDelete, type CollabDocApi,
} from './mutation-bridge.js';
import { mirrorPropertySet } from './property-set-send.js';
import { createRemoteOverlayEntity, deleteRemoteOverlayEntity } from './remote-entity-create.js';
import { bindRoomPropertyApi } from './room-property-api.js';
import { roomUnitsOf } from './room-units.js';
import { collabAttemptApis, type CollabAttempt } from './session-attempt.js';
import { noteSent, noteTheirs, unsentEdits } from './sent-edits.js';

const MODEL = 'owner-model';
const ROOM_ID = 'room-14971';
const STOREY = 42;
const SLOT = roomSlotRef(0);
const FT2 = 0.09290304;
const FT3 = 0.028316846592;
const sqft = (m2: number) => Number((m2 / FT2).toFixed(5));
const cuft = (m3: number) => Number((m3 / FT3).toFixed(5));
const round5 = (n: number | undefined) => (n === undefined ? undefined : Number(n.toFixed(5)));

const BASE_STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('rooms.ifc','2026-12-25T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCC1',$,'P',$,$,$,$,(#5),#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#7,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,$,$);
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);
#10=IFCLOCALPLACEMENT($,#7);
#11=IFCSITE('1CCCCCCCCCCCCCCCCCCC11',$,'Site',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);
#12=IFCLOCALPLACEMENT(#10,#7);
#13=IFCBUILDING('1CCCCCCCCCCCCCCCCCCC13',$,'Building',$,$,#12,$,$,.ELEMENT.,$,$,$);
#14=IFCLOCALPLACEMENT(#12,#7);
#42=IFCBUILDINGSTOREY('1CCCCCCCCCCCCCCCCCCC42',$,'Storey',$,$,#14,$,$,.ELEMENT.,0.);
#43=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC43',$,$,$,#1,(#11));
#44=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC44',$,$,$,#11,(#13));
#45=IFCRELAGGREGATES('1CCCCCCCCCCCCCCCCCCC45',$,$,$,#13,(#42));
#50=IFCPERSON($,'Tester',$,$,$,$,$,$);
#51=IFCORGANIZATION($,'Tests',$,$,$);
#52=IFCPERSONANDORGANIZATION(#50,#51,$);
#53=IFCAPPLICATION(#51,'1','Tests','tests');
#54=IFCOWNERHISTORY(#52,#53,$,.ADDED.,$,$,$,1700000000);
ENDSEC;
END-ISO-10303-21;
`;

const FEET_STEP = BASE_STEP
  .replace('((#3,#4))', '((#3,#4,#60,#70))')
  .replace('ENDSEC;\nEND-ISO', [
    `#60=IFCCONVERSIONBASEDUNIT(#61,.AREAUNIT.,'SQUARE FOOT',#62);`,
    '#61=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);',
    `#62=IFCMEASUREWITHUNIT(IFCAREAMEASURE(${FT2}),#63);`,
    '#63=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
    `#70=IFCCONVERSIONBASEDUNIT(#71,.VOLUMEUNIT.,'CUBIC FOOT',#72);`,
    '#71=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);',
    `#72=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(${FT3}),#73);`,
    '#73=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
    'ENDSEC;\nEND-ISO',
  ].join('\n'));

function box(x0: number, x1: number, y0 = 20, y1 = 23): Pt[] {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

function layoutFace(id: number, x0: number, x1: number): LayoutFace {
  const ring = box(x0, x1);
  return { face: id, centre: ring, inner: ring, outer: ring };
}

function candidateFor(id: number, x0: number, x1: number, expressId: number): RoomCandidate {
  const ring = box(x0, x1);
  const area = (x1 - x0) * 3;
  return {
    face: id,
    centre: ring,
    inner: ring,
    outer: ring,
    interior: [(x0 + x1) / 2, 21.5],
    grossArea: area,
    netArea: area,
    taken: true,
    room: { expressId, boundary: 'inner' },
  };
}

function polygonArea2D(pts: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[(i + 1) % pts.length]!;
    sum += x0 * y1 - x1 * y0;
  }
  return Math.abs(sum) / 2;
}

/** Build a STEP file with one or two rooms (in metres or feet), as another tool would save it. */
async function buildRoomStep(
  rooms: ReadonlyArray<{ x0: number; x1: number; name: string }>,
  options: { feet?: boolean; rewrite?: (text: string) => string } = {},
): Promise<{ text: string; roomIds: number[] }> {
  const base = options.feet ? FEET_STEP : BASE_STEP;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(base).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = createModelMutationView(store, 'seed');
  const editor = new StoreEditor(store, view);
  const roomIds = createRoomsInStore(store, editor, STOREY, rooms.map(({ x0, x1, name }) => {
    const area = (x1 - x0) * 3;
    return { outline: box(x0, x1), height: 3, z: 0, Name: name, grossArea: area, netArea: area, derived: false };
  }));
  let text = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  if (options.rewrite) text = options.rewrite(text);
  return { text, roomIds };
}

/** Read a room's effective Qto_SpaceBaseQuantities + Pset_SpaceCommon from a viewer store + view. */
function readRoomNumbers(store: IfcDataStore, view: MutablePropertyView | null, id: number) {
  const qsets = view ? view.getQuantitiesForEntity(id) : store.quantities.getForEntity(id);
  const psets = view ? view.getForEntity(id) : store.properties.getForEntity(id);
  const qto = new Map<string, Quantity>(
    qsets.filter((s) => s.name === 'Qto_SpaceBaseQuantities').flatMap((s) => s.quantities).map((q) => [q.name, q]),
  );
  const pset = new Map<string, unknown>(
    psets.filter((s) => s.name === 'Pset_SpaceCommon').flatMap((s) => s.properties).map((p) => [p.name, p.value]),
  );
  return {
    qto,
    pset,
    summary: {
      GrossFloorArea: round5(qto.get('GrossFloorArea')?.value),
      NetFloorArea: round5(qto.get('NetFloorArea')?.value),
      GrossVolume: round5(qto.get('GrossVolume')?.value),
      GrossPerimeter: round5(qto.get('GrossPerimeter')?.value),
      NetPerimeter: round5(qto.get('NetPerimeter')?.value),
      GrossPlannedArea: typeof pset.get('GrossPlannedArea') === 'number' ? round5(pset.get('GrossPlannedArea') as number) : undefined,
      NetPlannedArea: typeof pset.get('NetPlannedArea') === 'number' ? round5(pset.get('NetPlannedArea') as number) : undefined,
    },
  };
}

/** Follow an entity's Representation → ExtrudedAreaSolid → ArbitraryClosedProfileDef → Polyline in the room doc. */
function roomDocOutlineArea(doc: RoomDoc, spacePath: string): number | null {
  const prop = (p: string, name: string) => collab.getAttribute(doc, p, `bsi::ifc::prop::${name}`);
  const refPath = (v: unknown): string | null => (v && typeof v === 'object' && 'ifc-lite::entityPath' in v
    ? String((v as { 'ifc-lite::entityPath': string })['ifc-lite::entityPath']) : null);
  const repShape = refPath(prop(spacePath, 'Representation'));
  if (!repShape) return null;
  const reps = prop(repShape, 'Representations');
  const firstRep = Array.isArray(reps) ? refPath(reps[0]) : null;
  if (!firstRep) return null;
  const items = prop(firstRep, 'Items');
  const solid = Array.isArray(items) ? refPath(items[0]) : null;
  if (!solid) return null;
  const profile = refPath(prop(solid, 'SweptArea'));
  if (!profile) return null;
  const curve = refPath(prop(profile, 'OuterCurve'));
  if (!curve) return null;
  const points = prop(curve, 'Points');
  if (!Array.isArray(points)) return null;
  const coords: Pt[] = [];
  for (const ptRef of points) {
    const ptPath = refPath(ptRef);
    if (!ptPath) continue;
    const c = prop(ptPath, 'Coordinates');
    if (Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') coords.push([c[0], c[1]]);
  }
  return coords.length >= 3 ? Number(polygonArea2D(coords).toFixed(5)) : null;
}

/** Set up a shared room with two real participants: an editor (real viewer store) + a live peer & late joiners. */
async function setupSharedRoom(
  rooms: ReadonlyArray<{ x0: number; x1: number; name: string }>,
  options: { feet?: boolean; rewrite?: (text: string) => string } = {},
) {
  bindRoomPropertyApi(collab);
  const { text } = await buildRoomStep(rooms, options);
  const bytes = new TextEncoder().encode(text);
  const ownerStore = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  registerStoreSlot(ownerStore, SLOT);
  const ownerView = createModelMutationView(ownerStore, MODEL);

  const ownerDoc = collab.createCollabDoc();
  const blobs = new collab.MemoryBlobStore();
  await ownerShare(ownerDoc, blobs, [{
    modelId: MODEL, name: 'rooms.ifc', store: ownerStore, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'rooms.ifc', portableStepSource: bytes,
  }], new Map([[MODEL, SLOT]]));

  const session = fakeSession(ownerDoc);
  const apis = collabAttemptApis(collab);
  const docApi: CollabDocApi = apis.doc;
  const attempt = {
    roomId: ROOM_ID,
    live: true,
    apis,
    placementAppliedLoc: new Map(),
    placementAppliedYaw: new Map(),
    placementsFor: () => ({ file: new Map(), loc: new Map(), yaw: new Map() }),
    hasBlobStore: () => false,
  } as unknown as CollabAttempt;

  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: ownerStore, geometryResult: null }),
    editEnabled: true,
    collabRoomId: ROOM_ID,
    collabSession: session,
    collabRoomModels: new Map([[MODEL, SLOT]]),
    canCollabEdit: () => true,
    mutationViews: new Map([[MODEL, ownerView]]),
    storeEditors: new Map([[MODEL, new StoreEditor(ownerStore, ownerView)]]),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    removedNewEntities: new Map(),
    removedMeshes: new Map(),
    mutationVersion: 0,
    mirrorEntityCreate: (_model, entityId, ifcType, guid, _mesh, initialAttributes, sourceExpressId) => {
      runMirrorEntityCreate({
        session, store: ownerStore, attempt, apis, getRuntime: () => null, setGeometryNotice: () => {},
        entityId, ifcType, guid, mesh: null, point: null, initialAttributes, sourceExpressId,
      });
      if (pathForEntity(ownerStore, entityId)) noteSent(() => useViewerStore.getState().getMutationView(MODEL), ownerStore, entityId, { kind: 'record' });
    },
    mirrorAttributeEdit: (_model, entityId, name, value) => {
      const ok = mirrorAttribute(docApi, session, ownerStore, entityId, name, value);
      if (ok) noteSent(() => useViewerStore.getState().getMutationView(MODEL), ownerStore, entityId, { kind: 'attribute', name });
      return ok;
    },
    mirrorPropertyEdit: (_model, entityId, pset, propName, value, valueType, dataType) => {
      const unit = useViewerStore.getState().getMutationView(MODEL)?.getForEntity(entityId, undefined, { asked: (n) => n === pset }).flatMap((s) => s.properties).find((p) => p.name === propName)?.unit;
      const ok = mirrorProperty(docApi, session, ownerStore, entityId, pset, propName, value, valueType, dataType, unit);
      if (ok) noteSent(() => useViewerStore.getState().getMutationView(MODEL), ownerStore, entityId, { kind: 'property', set: pset, name: propName });
      return ok;
    },
    mirrorPropertyDelete: (_model, entityId, pset, propName) => {
      const ok = mirrorPropertyDelete(docApi, session, ownerStore, entityId, pset, propName);
      if (ok) noteSent(() => useViewerStore.getState().getMutationView(MODEL), ownerStore, entityId, { kind: 'property', set: pset, name: propName });
      return ok;
    },
    mirrorPropertySet: (_model, entityId, psetName) => {
      const sets = useViewerStore.getState().getMutationView(MODEL)?.getForEntity(entityId).filter(({ name }) => name === psetName);
      if (sets && mirrorPropertySet(docApi, session, ownerStore, entityId, psetName, sets)) {
        noteSent(() => useViewerStore.getState().getMutationView(MODEL), ownerStore, entityId, { kind: 'property-set', set: psetName });
      }
    },
    mirrorEntityRemove: (_model, entityId) => {
      mirrorEntityDelete(docApi, session, ownerStore, entityId);
      noteSent(() => useViewerStore.getState().getMutationView(MODEL), ownerStore, entityId, { kind: 'record' });
    },
    mirrorEntityRestore: (_model, entityId) => {
      const restored = runMirrorEntityRestore({
        session, store: ownerStore, attempt, apis, rt: {} as never,
        models: useViewerStore.getState().models, modelId: MODEL, entityId,
      });
      if (restored) noteSent(() => useViewerStore.getState().getMutationView(MODEL), ownerStore, entityId, { kind: 'record' });
      return Boolean(restored);
    },
    mirrorEntityGeometry: () => {},
  });

  // Participant 2: a real peer with its own Y.Doc synced via Yjs updates.
  const peerDoc = collab.createCollabDoc();
  roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));
  const syncToPeer = () => roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(ownerDoc));

  // Peer A: a live viewer holding the model via `attachRemoteApply` (same path a room owner uses when a peer edits).
  const livePeerStore = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  registerStoreSlot(livePeerStore, SLOT);
  // As the viewer does for whoever has the file: the room holds some of its records already (#14903).
  bindFileRecords(peerDoc, collab, SLOT, livePeerStore, undefined);
  const livePeerView = createModelMutationView(livePeerStore, 'live-peer');
  const livePeerRejected: string[] = [];
  const livePropertyWrites: string[] = [];
  const detachLivePeer = attachRemoteApply(docApi, fakeSession(peerDoc), () => ({ modelId: 'live-peer', store: livePeerStore }), noteTheirs(() => livePeerView, {
    isLocallyDeleted: (_m, id) => livePeerView.isDeleted(id),
    onRejectedWrite: (reason) => livePeerRejected.push(reason),
    onEntityCreate: (target, path, ifcClass, attributes, source) =>
      createRemoteOverlayEntity(target.store, livePeerView, path, ifcClass, attributes, (r) => livePeerRejected.push(r), source),
    onProperty: (_m, id, pset, propName, value, type, dataType, unit) => {
      livePropertyWrites.push(propName);
      livePeerView.setProperty(id, pset, propName, value, type, unit === undefined ? null : unit, false, dataType);
    },
    onPropertyDelete: (_m, id, pset, propName) => { livePeerView.deleteProperty(id, pset, propName); },
    onPsetDelete: (_m, id, pset) => { livePeerView.deletePropertySet(id, pset); },
    onQuantity: (_m, id, qset, qty, value, declaration) => {
      const apply = Reflect.get(collabRuntime, 'applyRemoteQuantity') as
        ((v: MutablePropertyView, s: IfcDataStore, e: number, qs: string, q: string, val: number, d?: collab.QuantityDeclaration) => string | null) | undefined;
      const reason = apply?.(livePeerView, livePeerStore, id, qset, qty, value, declaration);
      if (reason) livePeerRejected.push(reason);
    },
    onQuantityDelete: (_m, id, qset, qty) => { livePeerView.deleteQuantity(id, qset, qty); },
    onQsetDelete: (_m, id, qset) => { livePeerView.deleteQuantitySet(id, qset); },
    onAttribute: (_m, id, attrName, value) => {
      const reason = applyRemoteAttribute(livePeerView, livePeerStore, id, attrName, value);
      if (reason) livePeerRejected.push(reason);
    },
    onEntityDelete: (_m, id) => { deleteRemoteOverlayEntity(livePeerStore, livePeerView, id); },
  }));

  // Peer B: a persistent joiner running `createRoomReconstructor`.
  const peerJoiner = joiner(peerDoc, blobs, ROOM_ID);
  await peerJoiner.reconstructor.reconstruct();

  // Discover the IfcSpace expressIds in ownerStore.
  const spaceIds = [...ownerStore.entities.expressId].filter((id) => ownerStore.entities.getTypeName(id) === 'IfcSpace');

  return {
    ownerStore,
    ownerView,
    ownerDoc,
    peerDoc,
    blobs,
    spaceIds,
    livePeerStore,
    livePeerView,
    livePeerRejected,
    livePropertyWrites,
    peerJoiner,
    syncToPeer,
    cleanup: () => detachLivePeer(),
    async joinFresh() {
      syncToPeer();
      const late = joiner(peerDoc, blobs, ROOM_ID);
      await late.reconstructor.reconstruct();
      const [model] = late.store.get().models.values();
      return { model: model!, notices: late.notices };
    },
    async refreshPeer() {
      syncToPeer();
      await peerJoiner.reconstructor.reconstruct();
      const [model] = peerJoiner.store.get().models.values();
      return model!;
    },
  };
}

let mesher: ReturnType<typeof installScriptedMesher>;
const initial = useViewerStore.getState();
beforeEach(() => { mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); mesher.restore(); useViewerStore.setState(initial, true); });

describe('splitting a room in a shared room (#14971)', () => {
  it('#14971 keeps the first split area and a concurrent Height without a source space quantity set', async () => {
    const set = 'Qto_SpaceBaseQuantities';
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Empty space set' }], {
      // Keep valid STEP references but remove the canonical set from the input.
      rewrite: text => text.replaceAll("'Qto_SpaceBaseQuantities'", "'Qto_Imported'"),
    });
    try {
      const [id] = room.spaceIds;
      const path = pathForEntity(room.ownerStore, id);
      assert.ok(path);
      assert.equal(room.ownerStore.getQuantities(id).some(q => q.name === set), false);
      const docs = [room.ownerDoc, room.peerDoc];
      for (const doc of docs) {
        const space = collab.getEntity(doc, path);
        assert.ok(space);
        assert.equal(collab.entityToJSON(space).quantities[set], undefined);
      }

      // A and B start from the same seed. Freeze both offline updates before
      // delivering either one so neither edit can observe the other's write.
      const split = syncLayoutEdit(useViewerStore, MODEL, [candidateFor(1, 0, 4, id)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)], STOREY);
      assert.equal(split.created.length, 1);
      room.peerDoc.transact(() => {
        collab.setQuantityValue(room.peerDoc, path, set, 'Height', 77, { type: 'IfcQuantityLength' });
      });
      assert.equal(collab.getQuantityValue(room.ownerDoc, path, set, 'Height'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, path, set, 'GrossFloorArea'), undefined);
      const a = roomYjs.encodeStateAsUpdate(room.ownerDoc);
      const b = roomYjs.encodeStateAsUpdate(room.peerDoc);
      roomYjs.applyUpdate(room.ownerDoc, b);
      roomYjs.applyUpdate(room.peerDoc, a);
      for (const doc of docs) {
        assert.equal(collab.getQuantityValue(doc, path, set, 'GrossFloorArea'), 7.5);
        assert.equal(collab.getQuantityValue(doc, path, set, 'Height'), 77);
      }
      const late = await room.joinFresh();
      assert.ok(late.model.ifcDataStore);
      const quantities = readRoomNumbers(late.model.ifcDataStore, null, localIdOf(late.model, path)).qto;
      assert.equal(quantities.get('GrossFloorArea')?.value, 7.5);
      assert.equal(quantities.get('Height')?.value, 77);
      assert.deepEqual(room.livePeerRejected, []);
    } finally {
      room.cleanup();
    }
  });

  it('sends the new outline, areas, volume, perimeters and planned areas to live peer, reconstructed peer and late joiner, and restores them on undo/redo', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room A' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      assert.ok(roomAPath);

      // Split 12 m² (0..4) into 7.5 m² (0..2.5) + 4.5 m² (2.5..4).
      const sync = syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      );
      assert.equal(sync.created.length, 1);
      const roomB = sync.created[0]!;
      const roomBPath = pathForEntity(room.ownerStore, roomB)!;
      assert.ok(roomBPath);
      assert.deepEqual(unsentEdits(room.ownerView, new Set()), [], 'every room edit is marked sent');

      const peerModel = await room.refreshPeer();
      const late = await room.joinFresh();
      assert.deepEqual(room.livePeerRejected, []);
      assert.deepEqual(late.notices, []);

      const expectedA = {
        GrossFloorArea: 7.5, NetFloorArea: 7.5, GrossVolume: 22.5,
        GrossPerimeter: 11, NetPerimeter: 11, GrossPlannedArea: 7.5, NetPlannedArea: 7.5,
      };
      const expectedB = {
        GrossFloorArea: 4.5, NetFloorArea: 4.5, GrossVolume: 13.5,
        GrossPerimeter: 9, NetPerimeter: 9, GrossPlannedArea: 4.5, NetPlannedArea: 4.5,
      };

      // Check new split room outline in the room doc (and both rooms on live peer below).
      assert.equal(roomDocOutlineArea(room.peerDoc, roomBPath), 4.5);

      // Check reconstructed peer AND late joiner.
      for (const [label, model] of [['reconstructed peer', peerModel], ['late joiner', late.model]] as const) {
        const peerA = localIdOf(model, roomAPath);
        const peerB = localIdOf(model, roomBPath);
        const resA = readRoomNumbers(model.ifcDataStore!, null, peerA);
        const resB = readRoomNumbers(model.ifcDataStore!, null, peerB);
        assert.deepEqual(resA.summary, expectedA, `${label} Room A summary`);
        assert.deepEqual(resB.summary, expectedB, `${label} Room B summary`);
        assert.equal(resA.qto.get('GrossFloorArea')?.type, QuantityType.Area, `${label} Room A area type`);
        assert.equal(resA.qto.get('GrossVolume')?.type, QuantityType.Volume, `${label} Room A volume type`);
        assert.equal(resA.qto.get('GrossPerimeter')?.type, QuantityType.Length, `${label} Room A perimeter type`);
        assert.equal(resB.qto.get('GrossFloorArea')?.type, QuantityType.Area, `${label} Room B area type`);
        assert.equal(resB.qto.get('GrossVolume')?.type, QuantityType.Volume, `${label} Room B volume type`);
      }

      // Check live peer (the path a room owner relies on when a joiner splits).
      const liveA = entityForPath(room.livePeerStore, roomAPath)!;
      const liveB = entityForPath(room.livePeerStore, roomBPath)!;
      assert.ok(liveA && liveB);
      const chainA = roomChainInStore(room.livePeerStore, new StoreEditor(room.livePeerStore, room.livePeerView), liveA);
      const chainB = roomChainInStore(room.livePeerStore, new StoreEditor(room.livePeerStore, room.livePeerView), liveB);
      assert.ok(chainA.ok && chainB.ok);
      assert.equal(round5(polygonArea2D(chainA.chain.footprint)), 7.5);
      assert.equal(round5(polygonArea2D(chainB.chain.footprint)), 4.5);
      assert.deepEqual(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary, expectedA, 'live peer Room A');
      assert.deepEqual(readRoomNumbers(room.livePeerStore, room.livePeerView, liveB).summary, expectedB, 'live peer Room B');

      // Undo the split: Room A returns to 12 m² / 36 m³ / 14 m, Room B vanishes.
      useViewerStore.getState().undo(MODEL);
      const peerAfterUndo = await room.refreshPeer();
      const lateAfterUndo = await room.joinFresh();
      const expectedOriginal = {
        GrossFloorArea: 12, NetFloorArea: 12, GrossVolume: 36,
        GrossPerimeter: 14, NetPerimeter: 14, GrossPlannedArea: 12, NetPlannedArea: 12,
      };
      assert.equal(collab.hasEntity(room.peerDoc, roomBPath), false);
      const chainUndo = roomChainInStore(room.livePeerStore, new StoreEditor(room.livePeerStore, room.livePeerView), liveA);
      assert.ok(chainUndo.ok);
      assert.equal(round5(polygonArea2D(chainUndo.chain.footprint)), 12);
      for (const [label, model] of [['peer after undo', peerAfterUndo], ['late joiner after undo', lateAfterUndo.model]] as const) {
        const peerA = localIdOf(model, roomAPath);
        assert.deepEqual(readRoomNumbers(model.ifcDataStore!, null, peerA).summary, expectedOriginal, label);
      }
      assert.deepEqual(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary, expectedOriginal, 'live peer after undo');
      assert.equal(room.livePeerView.isDeleted(liveB), true);

      // Redo the split: 7.5 m² + 4.5 m² return everywhere.
      useViewerStore.getState().redo(MODEL);
      const peerAfterRedo = await room.refreshPeer();
      const lateAfterRedo = await room.joinFresh();
      assert.equal(roomDocOutlineArea(room.peerDoc, roomBPath), 4.5);
      const chainRedoA = roomChainInStore(room.livePeerStore, new StoreEditor(room.livePeerStore, room.livePeerView), liveA);
      assert.ok(chainRedoA.ok);
      assert.equal(round5(polygonArea2D(chainRedoA.chain.footprint)), 7.5);
      for (const [label, model] of [['peer after redo', peerAfterRedo], ['late joiner after redo', lateAfterRedo.model]] as const) {
        assert.deepEqual(readRoomNumbers(model.ifcDataStore!, null, localIdOf(model, roomAPath)).summary, expectedA, `${label} A`);
        assert.deepEqual(readRoomNumbers(model.ifcDataStore!, null, localIdOf(model, roomBPath)).summary, expectedB, `${label} B`);
      }
      const liveBRedo = entityForPath(room.livePeerStore, roomBPath)!;
      assert.deepEqual(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary, expectedA, 'live peer A after redo');
      assert.deepEqual(readRoomNumbers(room.livePeerStore, room.livePeerView, liveBRedo).summary, expectedB, 'live peer B after redo');
    } finally {
      room.cleanup();
    }
  });

  it('keeps non-SI project units (square feet & cubic feet over metres) across split, undo and peer STEP export', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room FT' }], { feet: true });
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const sync = syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      );
      const roomB = sync.created[0]!;
      const roomBPath = pathForEntity(room.ownerStore, roomB)!;

      const peerModel = await room.refreshPeer();
      const late = await room.joinFresh();
      const units = roomUnitsOf(late.model.ifcDataStore!);
      assert.equal(units?.AREAUNIT?.symbol, 'SQUARE FOOT');
      assert.equal(units?.VOLUMEUNIT?.symbol, 'CUBIC FOOT');

      const expectedA = {
        GrossFloorArea: sqft(7.5), NetFloorArea: sqft(7.5), GrossVolume: cuft(22.5),
        GrossPerimeter: 11, NetPerimeter: 11, GrossPlannedArea: sqft(7.5), NetPlannedArea: sqft(7.5),
      };
      const expectedB = {
        GrossFloorArea: sqft(4.5), NetFloorArea: sqft(4.5), GrossVolume: cuft(13.5),
        GrossPerimeter: 9, NetPerimeter: 9, GrossPlannedArea: sqft(4.5), NetPlannedArea: sqft(4.5),
      };

      for (const [label, model] of [['reconstructed peer', peerModel], ['late joiner', late.model]] as const) {
        const resA = readRoomNumbers(model.ifcDataStore!, null, localIdOf(model, roomAPath));
        const resB = readRoomNumbers(model.ifcDataStore!, null, localIdOf(model, roomBPath));
        assert.deepEqual(resA.summary, expectedA, `${label} A`);
        assert.deepEqual(resB.summary, expectedB, `${label} B`);
        // In project units: no stale explicit unit override.
        assert.equal(resA.qto.get('GrossFloorArea')?.explicitUnit, undefined);
        assert.equal(resB.qto.get('GrossFloorArea')?.explicitUnit, undefined);
        assert.equal(resA.qto.get('GrossVolume')?.explicitUnit, undefined);
      }

      // Reconstructed peer's unit context converts ft² / ft³ back to exact SI m² / m³.
      const peerStore = late.model.ifcDataStore!;
      const toSi = siConverterFor(currentProjectUnitContext(peerStore, null).value!);
      const pickedA = pickElementQuantities(peerStore.quantities.getForEntity(localIdOf(late.model, roomAPath)), toSi);
      assert.equal(pickedA.unreadable, 0);
      assert.equal(round5(pickedA.picked.find((q) => q.quantityType === QuantityType.Area)?.value), 7.5);
      assert.equal(round5(pickedA.picked.find((q) => q.quantityType === QuantityType.Volume)?.value), 22.5);

      // Live peer (holding the STEP file, e.g. owner receiving a joiner's split) exports valid STEP in ft² / ft³ with 0 warnings.
      const exported = await exportModelStep({
        modelId: 'live-peer',
        dataStore: room.livePeerStore,
        mutationView: room.livePeerView,
        scheduleState: null,
        options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
      });
      assert.deepEqual(exported.stats.warnings.filter((w) => w.includes('quantity value')), []);
      const exportedText = typeof exported.content === 'string' ? exported.content : new TextDecoder().decode(exported.content);
      const exportedGrossAreas = [...exportedText.matchAll(/IFCQUANTITYAREA\('GrossFloorArea',\$,\$,([^,)]+)/g)]
        .map(([, v]) => round5(Number(v)))
        .sort((a, b) => (a ?? 0) - (b ?? 0));
      assert.deepEqual(exportedGrossAreas, [sqft(4.5), sqft(7.5)]);
      const exportedGrossVols = [...exportedText.matchAll(/IFCQUANTITYVOLUME\('GrossVolume',\$,\$,([^,)]+)/g)]
        .map(([, v]) => round5(Number(v)))
        .sort((a, b) => (a ?? 0) - (b ?? 0));
      assert.deepEqual(exportedGrossVols, [cuft(13.5), cuft(22.5)]);

      // Undo restores 12 m² in ft² and 36 m³ in ft³.
      useViewerStore.getState().undo(MODEL);
      const lateAfterUndo = await room.joinFresh();
      assert.deepEqual(readRoomNumbers(lateAfterUndo.model.ifcDataStore!, null, localIdOf(lateAfterUndo.model, roomAPath)).summary, {
        GrossFloorArea: sqft(12), NetFloorArea: sqft(12), GrossVolume: cuft(36),
        GrossPerimeter: 14, NetPerimeter: 14, GrossPlannedArea: sqft(12), NetPlannedArea: sqft(12),
      });
    } finally {
      room.cleanup();
    }
  });
});

describe('merging two rooms in a shared room (#14971)', () => {
  it('#14971 skips an unchanged null label but applies a new null label on offline merge and undo', async () => {
    const room = await setupSharedRoom([
      { x0: 0, x1: 2.5, name: 'Left' },
      { x0: 2.5, x1: 4, name: 'Right' },
    ]);
    try {
      const [left, right] = room.spaceIds;
      const path = pathForEntity(room.ownerStore, right);
      assert.ok(path);
      const peerId = entityForPath(room.livePeerStore, path);
      assert.ok(peerId !== null);
      const set = 'Pset_SpaceCommon';
      const label = { type: 'IfcLabel', value: null };
      collab.setPropertyValue(room.ownerDoc, path, set, 'Pending', label);
      room.syncToPeer();
      const member = (name: string) => room.livePeerView.getForEntity(peerId)
        .filter(p => p.name === set).flatMap(p => p.properties).find(p => p.name === name);
      assert.equal(member('Pending')?.value, null);
      assert.equal(member('NewLabel'), undefined);
      room.livePropertyWrites.length = 0;

      const merged = syncLayoutEdit(useViewerStore, MODEL,
        [candidateFor(1, 0, 2.5, left), candidateFor(2, 2.5, 4, right)], [layoutFace(1, 0, 4)], STOREY);
      assert.deepEqual(merged.deleted, [right]);
      assert.equal(collab.hasEntity(room.ownerDoc, path), false);
      useViewerStore.getState().undo(MODEL);
      assert.deepEqual(collab.getPropertyValue(room.ownerDoc, path, set, 'Pending'), label);
      collab.setPropertyValue(room.ownerDoc, path, set, 'NewLabel', label);
      room.syncToPeer();

      assert.equal(member('Pending')?.value, null);
      assert.equal(member('NewLabel')?.value, null);
      assert.equal(room.livePropertyWrites.includes('Pending'), false);
      assert.equal(room.livePropertyWrites.filter(name => name === 'NewLabel').length, 1);
      assert.deepEqual(room.livePeerRejected, []);
    } finally {
      room.cleanup();
    }
  });

  function addRightMetadata(text: string): string {
    const right = /^#(\d+)=IFCSPACE\([^\n]*?'Right',/im.exec(text);
    assert.ok(right);
    const last = Math.max(...[...text.matchAll(/^#(\d+)=/gm)].map(match => Number(match[1])));
    // The room carries only the display text of the list and the last
    // NetPlannedArea. Neither is an edit to the original STEP records.
    const rows = [
      `#${last + 1}=IFCPROPERTYLISTVALUE('Finishes',$,(IFCLABEL('A'),IFCLABEL('B')),$);`,
      `#${last + 2}=IFCPROPERTYSET('2BBBBBBBBBBBBBBBBBBB01',$,'Pset_Finishes',$,(#${last + 1}));`,
      `#${last + 3}=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBBB02',$,$,$,(#${right[1]}),#${last + 2});`,
      `#${last + 4}=IFCPROPERTYSINGLEVALUE('NetPlannedArea',$,IFCREAL(99.),$);`,
      `#${last + 5}=IFCPROPERTYSET('2BBBBBBBBBBBBBBBBBBB03',$,'Pset_SpaceCommon',$,(#${last + 4}));`,
      `#${last + 6}=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBBB04',$,$,$,(#${right[1]}),#${last + 5});`,
    ];
    return text.replace('ENDSEC;\nEND-ISO', [...rows, 'ENDSEC;\nEND-ISO'].join('\n'));
  }

  // A layout rewrite materializes GUID-less profile records that the portable
  // STEP source cannot cover. Also exercise the same merge metadata and removal
  // without rewriting geometry, so both participants can export the original file.
  for (const mode of ['layout', 'metadata'] as const) {
    it(`#14971 reconciles restored Right in one offline merge/undo update (${mode})`, async () => {
      const room = await setupSharedRoom([
        { x0: 0, x1: 2.5, name: 'Left' },
        { x0: 2.5, x1: 4, name: 'Right' },
      ], mode === 'metadata' ? { rewrite: addRightMetadata } : {});
      try {
        const [left, right] = room.spaceIds;
        const path = pathForEntity(room.ownerStore, right);
        assert.ok(path);
        const liveId = entityForPath(room.livePeerStore, path);
        assert.ok(liveId !== null);
        const common = 'Pset_SpaceCommon', qto = 'Qto_SpaceBaseQuantities';
        const live = () => readRoomNumbers(room.livePeerStore, room.livePeerView, liveId).summary;
        assert.equal(live().GrossPlannedArea, 4.5);
        if (mode === 'metadata') {
          assert.equal(collab.getPropertyValue(room.peerDoc, path, 'Pset_Finishes', 'Finishes')?.value, 'A, B');
          assert.equal(collab.getPropertyValue(room.peerDoc, path, common, 'NetPlannedArea')?.value, 99);
        }
        if (mode === 'layout') {
          const merged = syncLayoutEdit(useViewerStore, MODEL,
            [candidateFor(1, 0, 2.5, left), candidateFor(2, 2.5, 4, right)], [layoutFace(1, 0, 4)], STOREY);
          assert.deepEqual(merged.deleted, [right]);
        } else {
          recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
            draft.getMutationView().setQuantity(left, qto, 'GrossFloorArea', 12, QuantityType.Area);
            draft.removeEntity(right);
          });
        }
        assert.equal(collab.hasEntity(room.ownerDoc, path), false);
        useViewerStore.getState().undo(MODEL);
        assert.ok(collab.hasEntity(room.ownerDoc, path));
        useViewerStore.getState().setProperty(MODEL, right, common, 'GrossPlannedArea', 200, PropertyValueType.Real);
        // No type-map event to rescue a missed quantity on the replaced root.
        collab.setQuantityValue(room.ownerDoc, path, qto, 'GrossFloorArea', 8);

        const actions: string[] = [];
        room.peerDoc.getMap('entities').observe(event => {
          const change = event.changes.keys.get(path);
          if (change) actions.push(change.action);
        });
        // joinFresh delivers exactly one Yjs update to the STEP-backed live
        // observer (the owner's path), then reconstructs a new recipient.
        const { model } = await room.joinFresh();
        assert.deepEqual(actions, ['update']);
        assert.equal(entityForPath(room.livePeerStore, path), liveId);
        assert.ok(model.ifcDataStore);
        const fresh = readRoomNumbers(model.ifcDataStore, null, localIdOf(model, path)).summary;
        assert.equal(fresh.GrossPlannedArea, 200);
        assert.equal(fresh.GrossFloorArea, 8);
        assert.equal(live().GrossPlannedArea, 200, 'live Right must receive the offline planned area');
        assert.deepEqual(live(), fresh);

        const checkStep = async (modelId: string, dataStore: IfcDataStore, mutationView?: MutablePropertyView) => {
          const { content } = await exportModelStep({
            modelId, dataStore, mutationView, scheduleState: null,
            options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
          });
          const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
          const saved = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
          registerStoreSlot(saved, SLOT);
          const spaces = [...saved.entities.expressId].filter(id => saved.entities.getTypeName(id) === 'IfcSpace');
          assert.equal(spaces.length, 2, modelId);
          const matches = spaces.filter(id => pathForEntity(saved, id) === path);
          assert.equal(matches.length, 1, modelId);
          const [id] = matches;
          assert.deepEqual(saved.getProperties(id).filter(s => s.name === common)
            .flatMap(s => s.properties.filter(p => p.name === 'GrossPlannedArea').map(p => p.value)), [200], modelId);
          assert.deepEqual(saved.getQuantities(id).filter(s => s.name === qto)
            .flatMap(s => s.quantities.filter(q => q.name === 'GrossFloorArea').map(q => q.value)), [8], modelId);
          if (mode === 'metadata' && mutationView) {
            const sets = saved.getProperties(id);
            const finishes = sets.filter(s => s.name === 'Pset_Finishes')
              .flatMap(s => s.properties.filter(p => p.name === 'Finishes'));
            assert.deepEqual(finishes.map(p => [p.structure, p.values]), [['list', ['A', 'B']]], 'live STEP retains IfcPropertyListValue');
            const net = sets.filter(s => s.name === common)
              .map(s => s.properties.find(p => p.name === 'NetPlannedArea')?.value);
            assert.deepEqual(net.sort(), [4.5, 99], 'live STEP retains both same-named properties');
            assert.equal(mutationView.getQuantityMutation(liveId, qto, 'Height'), undefined, 'unchanged Height was not rewritten');
          }
        };
        await checkStep('live-peer', room.livePeerStore, room.livePeerView);
        if (mode === 'metadata') await checkStep(model.id, model.ifcDataStore);
      } finally {
        room.cleanup();
      }
    });
  }

  it('sends the merged outline and combined areas/volume, and undo restores both rooms with their quantity types and units', async () => {
    const room = await setupSharedRoom([
      { x0: 0, x1: 2.5, name: 'Left' },
      { x0: 2.5, x1: 4, name: 'Right' },
    ], { feet: true });
    try {
      const [leftId, rightId] = room.spaceIds;
      const leftPath = pathForEntity(room.ownerStore, leftId)!;
      const rightPath = pathForEntity(room.ownerStore, rightId)!;
      // Add a non-guessable quantity declaration on Right so undo proves TOP.QUANTITY_TYPES restoration too.
      room.ownerDoc.transact(() => {
        collab.setQuantityValue(room.ownerDoc, rightPath, 'Qto_SpaceBaseQuantities', 'CustomSlot', 12, { type: 'IfcQuantityTime' });
      });
      const liveLeft = entityForPath(room.livePeerStore, leftPath)!;
      const liveRight = entityForPath(room.livePeerStore, rightPath)!;
      assert.ok(liveLeft && liveRight);

      // Merge Left (7.5 m²) + Right (4.5 m²) into 12 m².
      const sourceQto = room.ownerStore.getQuantities(leftId).find((s) => s.name === 'Qto_SpaceBaseQuantities');
      assert.ok(sourceQto?.globalId);
      const sync = syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 2.5, leftId), candidateFor(2, 2.5, 4, rightId)],
        [layoutFace(1, 0, 4)],
        STOREY,
      );
      assert.deepEqual(sync.deleted, [rightId]);

      const peerModel = await room.refreshPeer();
      const late = await room.joinFresh();
      const expectedMerged = {
        GrossFloorArea: sqft(12), NetFloorArea: sqft(12), GrossVolume: cuft(36),
        GrossPerimeter: 14, NetPerimeter: 14, GrossPlannedArea: sqft(12), NetPlannedArea: sqft(12),
      };
      assert.equal(collab.hasEntity(room.peerDoc, rightPath), false);
      const chainMerged = roomChainInStore(room.livePeerStore, new StoreEditor(room.livePeerStore, room.livePeerView), liveLeft);
      assert.ok(chainMerged.ok);
      assert.equal(round5(polygonArea2D(chainMerged.chain.footprint)), 12);
      for (const [label, model] of [['peer', peerModel], ['late joiner', late.model]] as const) {
        assert.deepEqual(readRoomNumbers(model.ifcDataStore!, null, localIdOf(model, leftPath)).summary, expectedMerged, label);
      }
      assert.deepEqual(readRoomNumbers(room.livePeerStore, room.livePeerView, liveLeft).summary, expectedMerged, 'live peer merged');
      assert.deepEqual(readRoomNumbers(room.ownerStore, room.ownerView, leftId).summary, expectedMerged, 'owner merged');
      assert.equal(room.livePeerView.isDeleted(liveRight), true);

      // #14971: after replay, each participant's STEP must reopen with just the merged room.
      // Derive the SI targets from the two rectangles, excluding the shared wall.
      const area = 2.5 * 3 + 1.5 * 3;
      const perimeter = 2 * (2.5 + 1.5 + 3);
      for (const [modelId, dataStore, mutationView] of [
        [MODEL, room.ownerStore, room.ownerView],
        ['live-peer', room.livePeerStore, room.livePeerView],
      ] as const) {
        const { content } = await exportModelStep({
          modelId, dataStore, mutationView, scheduleState: null,
          options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
        });
        const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
        const saved = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
        const spaces = [...saved.entities.expressId].filter((id) => saved.entities.getTypeName(id) === 'IfcSpace');
        assert.equal(spaces.length, 1, `${modelId} reopened merged room count`);
        const id = spaces[0];
        registerStoreSlot(saved, SLOT);
        assert.equal(pathForEntity(saved, id), leftPath, `${modelId} surviving space`);

        const units = roomUnitsOf(saved);
        assert.equal(units?.AREAUNIT?.siScale, FT2, modelId);
        assert.equal(units?.VOLUMEUNIT?.siScale, FT3, modelId);
        assert.equal(units?.LENGTHUNIT?.siScale, 1, modelId);
        const sets = saved.getQuantities(id).filter((s) => s.name === 'Qto_SpaceBaseQuantities');
        assert.deepEqual(sets.map((s) => s.globalId), [sourceQto.globalId], `${modelId} surviving quantity set`);
        for (const [name, type, scale, target] of [
          ['GrossFloorArea', QuantityType.Area, FT2, area],
          ['NetFloorArea', QuantityType.Area, FT2, area],
          ['GrossVolume', QuantityType.Volume, FT3, area * 3],
          ['GrossPerimeter', QuantityType.Length, 1, perimeter],
          ['NetPerimeter', QuantityType.Length, 1, perimeter],
          ['Height', QuantityType.Length, 1, 3],
        ] as const) {
          const matches = sets[0].quantities.filter((q) => q.name === name);
          assert.deepEqual(matches.map((q) => q.type), [type], `${modelId} ${name} identity`);
          assert.equal(matches[0].explicitUnitUnresolved, undefined, `${modelId} ${name} unit resolves`);
          assert.equal(matches[0].explicitUnitSiScale, undefined, `${modelId} ${name} inherits project units`);
          assert.equal(round5(matches[0].value * scale), target, `${modelId} ${name} in SI`);
        }
        const common = saved.getProperties(id).filter((s) => s.name === 'Pset_SpaceCommon');
        assert.equal(common.length, 1, `${modelId} planned area set`);
        for (const name of ['GrossPlannedArea', 'NetPlannedArea']) {
          const matches = common[0].properties.filter((p) => p.name === name);
          assert.equal(matches.length, 1, `${modelId} ${name} identity`);
          const [property] = matches;
          assert.equal(property.unit, undefined, `${modelId} ${name} inherits project units`);
          assert.ok(typeof property.value === 'number', `${modelId} ${name}`);
          assert.equal(round5(property.value * FT2), area, `${modelId} ${name} in m²`);
        }
      }

      // Undo merge: Left returns to 7.5 m² (ft²/ft³) AND Right comes back with 4.5 m² (ft²/ft³) + declarations.
      useViewerStore.getState().undo(MODEL);
      const peerUndo = await room.refreshPeer();
      const lateUndo = await room.joinFresh();
      const expectedLeft = {
        GrossFloorArea: sqft(7.5), NetFloorArea: sqft(7.5), GrossVolume: cuft(22.5),
        GrossPerimeter: 11, NetPerimeter: 11, GrossPlannedArea: sqft(7.5), NetPlannedArea: sqft(7.5),
      };
      const expectedRight = {
        GrossFloorArea: sqft(4.5), NetFloorArea: sqft(4.5), GrossVolume: cuft(13.5),
        GrossPerimeter: 9, NetPerimeter: 9, GrossPlannedArea: sqft(4.5), NetPlannedArea: sqft(4.5),
      };
      assert.equal(collab.hasEntity(room.peerDoc, rightPath), true);
      const chainUndoLeft = roomChainInStore(room.livePeerStore, new StoreEditor(room.livePeerStore, room.livePeerView), liveLeft);
      assert.ok(chainUndoLeft.ok);
      assert.equal(round5(polygonArea2D(chainUndoLeft.chain.footprint)), 7.5);
      for (const [label, model] of [['peer undo', peerUndo], ['late joiner undo', lateUndo.model]] as const) {
        const resL = readRoomNumbers(model.ifcDataStore!, null, localIdOf(model, leftPath));
        const resR = readRoomNumbers(model.ifcDataStore!, null, localIdOf(model, rightPath));
        assert.deepEqual(resL.summary, expectedLeft, `${label} Left`);
        assert.deepEqual(resR.summary, expectedRight, `${label} Right`);
        assert.equal(resR.qto.get('GrossFloorArea')?.type, QuantityType.Area, `${label} Right area type`);
        assert.equal(resR.qto.get('GrossVolume')?.type, QuantityType.Volume, `${label} Right volume type`);
        assert.equal(resR.qto.get('CustomSlot')?.type, QuantityType.Time, `${label} Right custom declaration restored`);
      }

      // Redo merge: back to 12 m² and Right removed again.
      useViewerStore.getState().redo(MODEL);
      const lateRedo = await room.joinFresh();
      assert.equal(collab.hasEntity(room.peerDoc, rightPath), false);
      assert.deepEqual(readRoomNumbers(lateRedo.model.ifcDataStore!, null, localIdOf(lateRedo.model, leftPath)).summary, expectedMerged);
    } finally {
      room.cleanup();
    }
  });
});

describe('room outline updates and unit edge cases in a shared room (#14971)', () => {
  it('replaces an own-unit quantity with the project unit and preserves a custom planned area', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Custom' }], {
      feet: true,
      // Give GrossFloorArea its own unit (#63 = m²) while project unit is ft².
      rewrite: (text) => text.replace(/(IFCQUANTITYAREA\('GrossFloorArea',\$,)\$,[^,)]+/, '$1#63,12.'),
    });
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      // Enter a manual planned area (200 ft²) and mirror it.
      room.ownerView.setProperty(roomA, 'Pset_SpaceCommon', 'GrossPlannedArea', 200, PropertyValueType.Real);
      useViewerStore.getState().mirrorPropertyEdit(MODEL, roomA, 'Pset_SpaceCommon', 'GrossPlannedArea', 200, PropertyValueType.Real);

      // Resize room from 12 m² to 7.5 m² via updateRoomOutline.
      const res = updateRoomOutline(useViewerStore, MODEL, roomA, 'inner', () => [candidateFor(1, 0, 2.5, roomA)]);
      assert.equal(res.ok, true);

      const late = await room.joinFresh();
      const peerA = readRoomNumbers(late.model.ifcDataStore!, null, localIdOf(late.model, roomAPath));
      assert.equal(peerA.summary.GrossFloorArea, sqft(7.5));
      assert.equal(peerA.qto.get('GrossFloorArea')?.explicitUnit, undefined, 'explicit own unit cleared in project unit');
      assert.equal(peerA.summary.GrossPlannedArea, 200, 'manual planned area kept');
      assert.equal(peerA.summary.NetPlannedArea, sqft(7.5), 'unmodified net planned area follows');
    } finally {
      room.cleanup();
    }
  });

  it('when the project area unit cannot be read, keeps the old room areas and omits unreadable areas on the new piece', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Unreadable' }], {
      feet: true,
      rewrite: (text) => text.replace("'SQUARE FOOT',#62)", "'SQUARE FOOT',#999)"),
    });
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const sync = syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      );
      const roomB = sync.created[0]!;
      const roomBPath = pathForEntity(room.ownerStore, roomB)!;

      const late = await room.joinFresh();
      const resA = readRoomNumbers(late.model.ifcDataStore!, null, localIdOf(late.model, roomAPath));
      const resB = readRoomNumbers(late.model.ifcDataStore!, null, localIdOf(late.model, roomBPath));
      // Room A keeps its original areas; volume & perimeter update.
      assert.equal(resA.summary.GrossFloorArea, sqft(12));
      assert.equal(resA.summary.GrossVolume, cuft(22.5));
      assert.equal(resA.summary.GrossPerimeter, 11);
      // New Room B omits unreadable areas & planned areas, while sending volume & perimeter.
      assert.equal(resB.summary.GrossFloorArea, undefined);
      assert.equal(resB.summary.NetFloorArea, undefined);
      assert.equal(resB.summary.GrossPlannedArea, undefined);
      assert.equal(resB.summary.NetPlannedArea, undefined);
      assert.equal(resB.summary.GrossVolume, cuft(13.5));
      assert.equal(resB.summary.GrossPerimeter, 9);
    } finally {
      room.cleanup();
    }
  });

  it('rolls back room quantities and properties cleanly when publication fails mid-edit', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Rollback' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const beforeArea = collab.getQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea');
      const beforePlanned = collab.getPropertyValue(room.ownerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea');
      const mirrorAttr = useViewerStore.getState().mirrorAttributeEdit;
      let calls = 0;
      useViewerStore.setState({
        mirrorAttributeEdit: (...args) => {
          if (++calls === 4) throw new Error('offline');
          return mirrorAttr(...args);
        },
      });
      assert.throws(() => syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      ));
      assert.equal(collab.getQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), beforeArea);
      assert.deepEqual(collab.getPropertyValue(room.ownerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea'), beforePlanned);
      assert.equal(readRoomNumbers(room.ownerStore, room.ownerView, roomA).summary.GrossFloorArea, 12);
    } finally {
      room.cleanup();
    }
  });

  it('rolls back already-written room quantities and properties when entity removal fails after metadata sync', async (t) => {
    t.mock.method(console, 'error', () => {});
    const room = await setupSharedRoom([
      { x0: 0, x1: 2.5, name: 'Left' },
      { x0: 2.5, x1: 4, name: 'Right' },
    ]);
    try {
      const [leftId, rightId] = room.spaceIds;
      const leftPath = pathForEntity(room.ownerStore, leftId)!;
      const rightPath = pathForEntity(room.ownerStore, rightId)!;
      const beforeArea = collab.getQuantityValue(room.ownerDoc, leftPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea');
      const beforeDecl = collab.declaredQuantity(room.ownerDoc, leftPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', beforeArea!);
      const beforePlanned = collab.getPropertyValue(room.ownerDoc, leftPath, 'Pset_SpaceCommon', 'GrossPlannedArea');
      // Fail AFTER mirrorOverlayMetadataDelta has already written Left's new 12 m² area & planned area.
      useViewerStore.setState({ mirrorEntityRemove: () => { throw new Error('remove rejected'); } });
      assert.throws(() => syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 2.5, leftId), candidateFor(2, 2.5, 4, rightId)],
        [layoutFace(1, 0, 4)],
        STOREY,
      ));
      assert.equal(collab.getQuantityValue(room.ownerDoc, leftPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), beforeArea);
      assert.deepEqual(collab.declaredQuantity(room.ownerDoc, leftPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', beforeArea!), beforeDecl);
      assert.deepEqual(collab.getPropertyValue(room.ownerDoc, leftPath, 'Pset_SpaceCommon', 'GrossPlannedArea'), beforePlanned);
      assert.equal(collab.hasEntity(room.ownerDoc, rightPath), true);
      assert.equal(readRoomNumbers(room.ownerStore, room.ownerView, leftId).summary.GrossFloorArea, 7.5);
    } finally {
      room.cleanup();
    }
  });

  it('refuses unreadable or non-finite remote quantities and tombstoned targets without silently overwriting local state', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Guard' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const liveA = entityForPath(room.livePeerStore, roomAPath)!;
      const before = readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary.GrossFloorArea;
      assert.equal(before, 12);

      // 1. Unknown quantity type (`type: null`) and unreadable unit (`unit: null`) are rejected with notice.
      room.ownerDoc.transact(() => {
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 99, { type: null });
      });
      room.syncToPeer();
      assert.equal(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary.GrossFloorArea, 12);
      assert.ok(room.livePeerRejected.some((r) => r.includes('unknown IFC quantity type')));

      room.ownerDoc.transact(() => {
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 88, { type: 'IfcQuantityArea', unit: null });
      });
      room.syncToPeer();
      assert.equal(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary.GrossFloorArea, 12);
      assert.ok(room.livePeerRejected.some((r) => r.includes('unreadable unit')));

      // 2. Standalone TOP.QUANTITY_TYPES update (without rewriting quantities) updates live peer when valid.
      room.ownerDoc.transact(() => {
        room.ownerDoc.getMap(collab.TOP.QUANTITY_TYPES).set(
          JSON.stringify([roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea']),
          { value: 88, type: 'IfcQuantityArea' },
        );
      });
      room.syncToPeer();
      assert.equal(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary.GrossFloorArea, 88);

      // 3. Locally tombstoned entity refuses inbound remote quantity writes via guardTombstonedWrites.
      room.livePeerView.deleteEntity(liveA);
      const rejectedBefore = room.livePeerRejected.length;
      room.ownerDoc.transact(() => {
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 77, { type: 'IfcQuantityArea' });
      });
      room.syncToPeer();
      assert.ok(room.livePeerRejected.length > rejectedBefore, 'tombstoned entity rejects remote quantity write');
      room.livePeerView.restoreFromTombstone(liveA);
      assert.equal(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary.GrossFloorArea, 88, 'refused write never resurrected');
    } finally {
      room.cleanup();
    }
  });

  it('does not publish undo/redo metadata changes when role is viewer or after switching sessions', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Role' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      );
      assert.equal(collab.getQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 7.5);

      // Demote to viewer: local undo runs, room doc keeps 7.5.
      useViewerStore.setState({ canCollabEdit: () => false });
      useViewerStore.getState().undo(MODEL);
      assert.equal(readRoomNumbers(room.ownerStore, room.ownerView, roomA).summary.GrossFloorArea, 12);
      assert.equal(collab.getQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 7.5);

      // Switch to a fresh session (rejoin): redo stays local and never pushes stale session's metadata into the new doc.
      const freshDoc = collab.createCollabDoc();
      collab.createEntity(freshDoc, roomAPath, { ifcClass: 'IfcSpace', quantities: { Qto_SpaceBaseQuantities: { GrossFloorArea: 999 } } });
      useViewerStore.setState({ collabSession: fakeSession(freshDoc), canCollabEdit: () => true });
      useViewerStore.getState().redo(MODEL);
      assert.equal(collab.getQuantityValue(freshDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 999);
    } finally {
      room.cleanup();
    }
  });

  it('preserves unreadable peer entries in the room across a split and undo (F1)', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room F1' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      // Peer adds unreadable quantities and an invalid-type property directly into the room doc.
      room.peerDoc.transact(() => {
        collab.setQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Other', 5, { type: null });
        collab.setQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Rent', 9, { type: 'IfcQuantityArea', unit: null });
        collab.setPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Bad', { type: 'IfcNotAType', value: 'x', source: 'manual' });
      });
      roomYjs.applyUpdate(room.ownerDoc, roomYjs.encodeStateAsUpdate(room.peerDoc));

      // Owner splits Room A and then undoes: none of the peer's unreadable entries may be deleted.
      syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      );
      room.syncToPeer();
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Other'), 5);
      assert.deepEqual(collab.declaredQuantity(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Other', 5), { type: null });
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Rent'), 9);
      assert.deepEqual(collab.declaredQuantity(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Rent', 9), { type: 'IfcQuantityArea', unit: null });
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Bad'), { type: 'IfcNotAType', value: 'x', source: 'manual' });

      useViewerStore.getState().undo(MODEL);
      room.syncToPeer();
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Other'), 5);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Rent'), 9);
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Bad'), { type: 'IfcNotAType', value: 'x', source: 'manual' });
    } finally {
      room.cleanup();
    }
  });

  it('does not rewrite untouched quantities during a split, preserving concurrent peer edits and untouched own units (F2)', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room F2' }], {
      feet: true,
      // Add an untouched ExtraArea = 10 m² (#63) in a ft² project file.
      rewrite: (text) => text
        .replace(/(=IFCELEMENTQUANTITY\('[^']+',[^,]*,'Qto_SpaceBaseQuantities',[^(]*\()/, '$1#901,')
        .replace('ENDSEC;\nEND-ISO', "#901=IFCQUANTITYAREA('ExtraArea',$,#63,10.,$);\nENDSEC;\nEND-ISO"),
    });
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const heightWrites: number[] = [];
      const extraWrites: number[] = [];
      const qsets = room.ownerDoc.getMap('entities').get(roomAPath) as { get(k: string): { get(k: string): { observe(fn: (ev: { changes: { keys: Map<string, unknown> } }) => void): void } } };
      const qtoMap = qsets.get('quantities').get('Qto_SpaceBaseQuantities');
      qtoMap.observe((ev) => {
        if (ev.changes.keys.has('Height')) heightWrites.push(1);
        if (ev.changes.keys.has('ExtraArea')) extraWrites.push(1);
      });

      // Concurrent edit by peer on untouched Height = 77 BEFORE exchanging updates.
      room.peerDoc.transact(() => {
        collab.setQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Height', 77, { type: 'IfcQuantityLength' });
      });

      // Owner splits Room A (0..4 -> 2.5 + 1.5).
      syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      );
      assert.equal(heightWrites.length, 0, 'split must not rewrite untouched Height');
      assert.equal(extraWrites.length, 0, 'split must not rewrite untouched ExtraArea');

      // Exchange updates in both directions: peer's concurrent Height = 77 survives!
      roomYjs.applyUpdate(room.ownerDoc, roomYjs.encodeStateAsUpdate(room.peerDoc));
      room.syncToPeer();
      assert.equal(collab.getQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Height'), 77);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Height'), 77);
      assert.equal(round5(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea')), sqft(7.5));

      // Live peer's exported STEP file keeps untouched ExtraArea = 10 in its own m² unit (#63).
      const exported = await exportModelStep({
        modelId: 'live-peer',
        dataStore: room.livePeerStore,
        mutationView: room.livePeerView,
        scheduleState: null,
        options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
      });
      const text = typeof exported.content === 'string' ? exported.content : new TextDecoder().decode(exported.content);
      assert.match(text, /IFCQUANTITYAREA\('ExtraArea',\$,#63,10\.?,\$\)/);
    } finally {
      room.cleanup();
    }
  });

  it('#14971 restores only the last deleted source quantity on the live peer after Undo', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Last quantity' }], {
      feet: true,
      // Non-inferable name, with its own m² unit (#63) in a square-foot project.
      rewrite: (text) => text.replace(/IFCQUANTITYAREA\('GrossFloorArea',\$,\$,[^,)]+/, "IFCQUANTITYAREA('Stated',$,#63,9.5"),
    });
    try {
      const [id] = room.spaceIds;
      const path = pathForEntity(room.ownerStore, id)!;
      const peerId = entityForPath(room.livePeerStore, path)!;
      const set = 'Qto_SpaceBaseQuantities';
      const live = () => readRoomNumbers(room.livePeerStore, room.livePeerView, peerId).qto;
      const source = live();
      assert.ok(source.has('NetFloorArea'));
      assert.equal(source.get('Stated')?.explicitUnitSiScale, 1);
      assert.equal(source.get('Stated')?.value, 9.5);

      // Keep the sibling deletions in a separate history entry from the last member.
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        for (const name of source.keys()) {
          if (name !== 'Stated') draft.getMutationView().deleteQuantity(id, set, name);
        }
      });
      room.syncToPeer();
      assert.deepEqual([...live().keys()], ['Stated']);
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().deleteQuantity(id, set, 'Stated');
      });
      room.syncToPeer();
      assert.equal(collab.getQuantityValue(room.peerDoc, path, set, 'Stated'), undefined);
      assert.equal(room.livePeerView.isQuantitySetDeleted(peerId, set), true);
      assert.equal(live().size, 0);

      useViewerStore.getState().undo(MODEL);
      room.syncToPeer();
      // Read the original live view before any reconstruction. The room sends project units.
      const restored = live();
      assert.deepEqual([...restored.keys()], ['Stated'], 'NetFloorArea and other siblings stay deleted');
      const quantity = restored.get('Stated')!;
      assert.equal(quantity.type, QuantityType.Area);
      assert.equal(quantity.unit, undefined);
      assert.equal(quantity.explicitUnit, undefined);
      assert.equal(quantity.explicitUnitSiScale, undefined);
      assert.equal(quantity.explicitUnitUnresolved, undefined);
      assert.equal(roomUnitsOf(room.livePeerStore)?.AREAUNIT?.siScale, FT2);
      assert.equal(round5(quantity.value), sqft(9.5));
      assert.equal(round5(quantity.value * FT2), 9.5);
      assert.equal(collab.getQuantityValue(room.peerDoc, path, set, 'Stated'), quantity.value);
      assert.equal(collab.getQuantityValue(room.peerDoc, path, set, 'NetFloorArea'), undefined);
      assert.deepEqual(room.livePeerRejected, []);
    } finally {
      room.cleanup();
    }
  });

  it('dispatches each declared remote quantity edit and refusal exactly once on an existing element (F3)', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room F3' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const calls: Array<{ qset: string; qty: string; value: number }> = [];
      const refusals: string[] = [];
      const docApi = collabAttemptApis(collab).doc;
      const detach = attachRemoteApply(docApi, fakeSession(room.peerDoc), () => ({ modelId: 'count-peer', store: room.livePeerStore }), {
        isLocallyDeleted: () => false,
        onRejectedWrite: (reason) => refusals.push(reason),
        onProperty: () => {},
        onPropertyDelete: () => {},
        onAttribute: () => {},
        onQuantity: (_m, _id, qset, qty, value, declaration) => {
          calls.push({ qset, qty, value });
          const apply = Reflect.get(collabRuntime, 'applyRemoteQuantity') as
            ((v: MutablePropertyView, s: IfcDataStore, e: number, qs: string, q: string, val: number, d?: collab.QuantityDeclaration) => string | null) | undefined;
          const reason = apply?.(room.livePeerView, room.livePeerStore, entityForPath(room.livePeerStore, roomAPath)!, qset, qty, value, declaration);
          if (reason) refusals.push(reason);
        },
      });
      try {
        room.ownerDoc.transact(() => {
          collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 7.5, { type: 'IfcQuantityArea' });
        });
        room.syncToPeer();
        assert.equal(calls.length, 1, 'valid declared quantity dispatched once');
        assert.equal(refusals.length, 0);

        room.ownerDoc.transact(() => {
          collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 99, { type: null });
        });
        room.syncToPeer();
        assert.equal(calls.length, 2, 'refused declared quantity dispatched once');
        assert.equal(refusals.length, 1, 'refusal reported once');
      } finally {
        detach();
      }
    } finally {
      room.cleanup();
    }
  });

  it('restores quantities on a live peer after a source-backed quantity set is deleted and undone without resurrecting deleted siblings', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Restore Qset' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const liveA = entityForPath(room.livePeerStore, roomAPath)!;
      assert.equal(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).summary.GrossFloorArea, 12);

      // Delete the whole source-backed quantity set -> live peer runs onQsetDelete (masks deletedQsets).
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().deleteQuantitySet(roomA, 'Qto_SpaceBaseQuantities');
      });
      room.syncToPeer();
      assert.equal(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).qto.size, 0, 'qset hidden on live peer');

      // Partial restore: writing only GrossFloorArea shows it without resurrecting deleted siblings.
      room.ownerDoc.transact(() => {
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 9.5, { type: 'IfcQuantityArea' });
      });
      room.syncToPeer();
      const partial = readRoomNumbers(room.livePeerStore, room.livePeerView, liveA);
      assert.equal(partial.summary.GrossFloorArea, 9.5);
      assert.equal(partial.qto.get('GrossFloorArea')?.type, QuantityType.Area);
      assert.equal(partial.qto.has('NetFloorArea'), false, 'deleted sibling stays hidden');
      assert.equal(partial.qto.has('Height'), false, 'deleted sibling stays hidden');

      // Delete the restored member so the qset vanishes again, then undo the whole-set deletion.
      room.ownerDoc.transact(() => {
        collab.deleteQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea');
      });
      room.syncToPeer();
      assert.equal(readRoomNumbers(room.livePeerStore, room.livePeerView, liveA).qto.size, 0);

      useViewerStore.getState().undo(MODEL);
      room.syncToPeer();
      const restored = readRoomNumbers(room.livePeerStore, room.livePeerView, liveA);
      assert.equal(restored.summary.GrossFloorArea, 12);
      assert.equal(restored.summary.NetFloorArea, 12);
      assert.equal(restored.summary.GrossVolume, 36);
      assert.equal(restored.qto.get('Height')?.value, 3);
    } finally {
      room.cleanup();
    }
  });

  it('reconciles absent source quantities and properties on a live peer when delete and partial restore arrive in one sync', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Single Sync' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const liveA = entityForPath(room.livePeerStore, roomAPath)!;
      const before = readRoomNumbers(room.livePeerStore, room.livePeerView, liveA);
      assert.equal(before.summary.GrossFloorArea, 12);
      assert.equal(before.summary.NetFloorArea, 12);
      assert.equal(before.qto.get('Height')?.value, 3);
      assert.equal(before.summary.GrossPlannedArea, 12);
      assert.equal(before.summary.NetPlannedArea, 12);

      // Delete both source-backed sets and partially recreate each BEFORE syncing once (Yjs emits 'update' at path.length === 2).
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().deleteQuantitySet(roomA, 'Qto_SpaceBaseQuantities');
        draft.getMutationView().deletePropertySet(roomA, 'Pset_SpaceCommon');
      });
      room.ownerDoc.transact(() => {
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 9.5, { type: 'IfcQuantityArea' });
        collab.setPropertyValue(room.ownerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea', { type: 'IfcAreaMeasure', value: 9.5, source: 'manual' });
      });
      room.syncToPeer();

      const live = readRoomNumbers(room.livePeerStore, room.livePeerView, liveA);
      assert.deepEqual([...live.qto.keys()], ['GrossFloorArea'], 'deleted source quantity siblings stay hidden');
      assert.equal(live.summary.GrossFloorArea, 9.5);
      assert.equal(live.qto.get('GrossFloorArea')?.type, QuantityType.Area);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 9.5);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'NetFloorArea'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Height'), undefined);
      assert.equal(live.summary.GrossPlannedArea, 9.5);
      assert.equal(live.summary.NetPlannedArea, undefined, 'deleted source property sibling stays hidden');
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea'), undefined);
      assert.equal(room.livePeerRejected.length, 0);

      // Invalid-only single-sync replacement must NOT delete valid live values (unknown type, unreadable unit, invalid pset type).
      room.ownerDoc.transact(() => {
        collab.deleteQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea');
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 5, { type: null });
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'UnreadableUnit', 6, { type: 'IfcQuantityArea', unit: null });
        collab.deletePropertyValue(room.ownerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea');
        collab.setPropertyValue(room.ownerDoc, roomAPath, 'Pset_SpaceCommon', 'BadProp', { type: 'IfcNotAType', value: 'x', source: 'manual' });
      });
      room.syncToPeer();

      const kept = readRoomNumbers(room.livePeerStore, room.livePeerView, liveA);
      assert.deepEqual([...kept.qto.keys()], ['GrossFloorArea'], 'invalid-only replacement keeps prior live quantity');
      assert.equal(kept.summary.GrossFloorArea, 9.5);
      assert.equal(kept.summary.GrossPlannedArea, 9.5, 'invalid-only replacement keeps prior live property');
      assert.ok(room.livePeerRejected.some((r) => r.includes('unknown IFC quantity type')));
      assert.ok(room.livePeerRejected.some((r) => r.includes('unreadable unit')));

      // Mixed single-sync replacement clears prior members once a valid incoming member is accepted and refuses invalid ones.
      room.ownerDoc.transact(() => {
        collab.deleteQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea');
        collab.deleteQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'UnreadableUnit');
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Bad', 5, { type: null });
        collab.setQuantityValue(room.ownerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossVolume', 20, { type: 'IfcQuantityVolume' });
      });
      room.syncToPeer();

      const replaced = readRoomNumbers(room.livePeerStore, room.livePeerView, liveA);
      assert.deepEqual([...replaced.qto.keys()], ['GrossVolume'], 'previous member cleared and invalid declaration refused');
      assert.equal(replaced.summary.GrossVolume, 20);
      assert.equal(replaced.qto.get('GrossVolume')?.type, QuantityType.Volume);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossVolume'), 20);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'Bad'), 5);
      assert.ok(room.livePeerRejected.filter((r) => r.includes('unknown IFC quantity type')).length >= 2);
    } finally {
      room.cleanup();
    }
  });

  it('preserves a touched property’s explicit unit across split, unit-only edit, and undo in a square-foot project', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Prop Unit' }], {
      feet: true,
      // Give NetPlannedArea its own explicit m² unit (#63) while the project area unit is ft².
      rewrite: (text) => text.replace(
        /(IFCPROPERTYSINGLEVALUE\('NetPlannedArea',\$,IFCREAL\()[^)]+(\),)\$/,
        '$112.$2#63',
      ),
    });
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const liveA = entityForPath(room.livePeerStore, roomAPath)!;
      const propOf = (store: IfcDataStore, view: MutablePropertyView | null, id: number, name: string) => {
        const sets = view ? view.getForEntity(id) : store.properties.getForEntity(id);
        return sets.find((s) => s.name === 'Pset_SpaceCommon')?.properties.find((p) => p.name === name);
      };
      assert.equal(propOf(room.ownerStore, room.ownerView, roomA, 'NetPlannedArea')?.unit, 'm²');
      assert.equal(propOf(room.ownerStore, room.ownerView, roomA, 'NetPlannedArea')?.value, 12);

      // Split 12 m² -> 7.5 m² (Room A, keeps its explicit 'm²' unit) + 4.5 m² (Room B, created in project ft²).
      const sync = syncLayoutEdit(
        useViewerStore, MODEL,
        [candidateFor(1, 0, 4, roomA)],
        [layoutFace(1, 0, 2.5), layoutFace(2, 2.5, 4)],
        STOREY,
      );
      const roomB = sync.created[0]!;
      const roomBPath = pathForEntity(room.ownerStore, roomB)!;
      room.syncToPeer();

      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea')?.value, 7.5);
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea')?.unit, 'm²');
      assert.equal(round5(collab.getPropertyValue(room.peerDoc, roomBPath, 'Pset_SpaceCommon', 'NetPlannedArea')?.value as number), round5(sqft(4.5)));
      assert.equal(collab.getPropertyValue(room.peerDoc, roomBPath, 'Pset_SpaceCommon', 'NetPlannedArea')?.unit, undefined);
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea')?.unit, undefined);

      const liveB = entityForPath(room.livePeerStore, roomBPath)!;
      assert.equal(propOf(room.livePeerStore, room.livePeerView, liveA, 'NetPlannedArea')?.value, 7.5);
      assert.equal(propOf(room.livePeerStore, room.livePeerView, liveA, 'NetPlannedArea')?.unit, 'm²');
      assert.equal(round5(propOf(room.livePeerStore, room.livePeerView, liveB, 'NetPlannedArea')?.value as number), round5(sqft(4.5)));
      assert.equal(propOf(room.livePeerStore, room.livePeerView, liveB, 'NetPlannedArea')?.unit, undefined);

      const rebuilt = await room.refreshPeer();
      const late = await room.joinFresh();
      for (const [label, model] of [['rebuilt', rebuilt], ['late joiner', late.model]] as const) {
        const netA = propOf(model.ifcDataStore!, null, localIdOf(model, roomAPath), 'NetPlannedArea');
        const netB = propOf(model.ifcDataStore!, null, localIdOf(model, roomBPath), 'NetPlannedArea');
        assert.equal(netA?.value, 7.5, `${label} Room A NetPlannedArea value`);
        assert.equal(netA?.unit, 'm²', `${label} Room A NetPlannedArea unit`);
        assert.equal(round5(netB?.value as number), round5(sqft(4.5)), `${label} Room B NetPlannedArea value`);
        assert.equal(netB?.unit, undefined, `${label} Room B NetPlannedArea unit`);
      }

      // Unit-only change (same value 7.5, unit 'm²' -> 'ft²') must not be skipped by propertyAgrees, and undo restores 'm²'.
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().setProperty(roomA, 'Pset_SpaceCommon', 'NetPlannedArea', 7.5, PropertyValueType.Real, 'ft²');
      });
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea')?.unit, 'ft²');
      assert.equal(propOf(room.livePeerStore, room.livePeerView, liveA, 'NetPlannedArea')?.unit, 'ft²');

      useViewerStore.getState().undo(MODEL);
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea')?.unit, 'm²');
      assert.equal(propOf(room.livePeerStore, room.livePeerView, liveA, 'NetPlannedArea')?.unit, 'm²');

      // Adding an explicit unit to a previously unitless property and undoing clears the session unit on the live peer too.
      const grossValue = propOf(room.ownerStore, room.ownerView, roomA, 'GrossPlannedArea')?.value as number;
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().setProperty(roomA, 'Pset_SpaceCommon', 'GrossPlannedArea', grossValue, PropertyValueType.Real, 'm²');
      });
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea')?.unit, 'm²');
      assert.equal(propOf(room.livePeerStore, room.livePeerView, liveA, 'GrossPlannedArea')?.unit, 'm²');

      useViewerStore.getState().undo(MODEL);
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea')?.unit, undefined);
      assert.equal(propOf(room.livePeerStore, room.livePeerView, liveA, 'GrossPlannedArea')?.unit, undefined);
    } finally {
      room.cleanup();
    }
  });

  it('marks published DETACH_PROPERTY_SET and DETACH_QUANTITY_SET edits as sent so they do not stay in unsentEdits', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Detach Sent' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const psetGuid = room.ownerStore.getProperties(roomA).find((s) => s.name === 'Pset_SpaceCommon')?.globalId;
      const qsetGuid = room.ownerStore.getQuantities(roomA).find((s) => s.name === 'Qto_SpaceBaseQuantities')?.globalId;
      assert.ok(psetGuid && qsetGuid);

      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().deletePropertySet(roomA, 'Pset_SpaceCommon', { globalId: psetGuid });
        draft.getMutationView().deleteQuantitySet(roomA, 'Qto_SpaceBaseQuantities', { globalId: qsetGuid });
      });
      room.syncToPeer();

      const types = room.ownerView.getMutations().map((m) => m.type);
      assert.ok(types.includes('DETACH_PROPERTY_SET'));
      assert.ok(types.includes('DETACH_QUANTITY_SET'));
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), undefined);
      assert.deepEqual(unsentEdits(room.ownerView, new Set()), [], 'published detach edits must not remain in unsentEdits');
    } finally {
      room.cleanup();
    }
  });

  it('scopes DETACH_PROPERTY_SET and DETACH_QUANTITY_SET to the targeted source set on same-named sets and undo', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Same-Name Detach' }], {
      rewrite: (text) => {
        const spaceMatch = /#(\d+)=IFCSPACE\(/i.exec(text);
        assert.ok(spaceMatch);
        const spaceId = spaceMatch[1];
        const maxId = Math.max(...[...text.matchAll(/^#(\d+)=/gm)].map((m) => Number(m[1])));
        const extra = [
          `#${maxId + 1}=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('from-file-B'),$);`,
          `#${maxId + 2}=IFCPROPERTYSINGLEVALUE('GrossPlannedArea',$,IFCREAL(99.),$);`,
          `#${maxId + 3}=IFCPROPERTYSET('2BBBBBBBBBBBBBBBBBBB01',#2,'Pset_SpaceCommon',$,(#${maxId + 1},#${maxId + 2}));`,
          `#${maxId + 4}=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBBB02',#2,$,$,(#${spaceId}),#${maxId + 3});`,
          `#${maxId + 5}=IFCQUANTITYCOUNT('OtherQty',$,$,5.,$);`,
          `#${maxId + 6}=IFCQUANTITYAREA('GrossFloorArea',$,$,99.,$);`,
          `#${maxId + 7}=IFCELEMENTQUANTITY('2BBBBBBBBBBBBBBBBBBB03',#2,'Qto_SpaceBaseQuantities',$,$,(#${maxId + 5},#${maxId + 6}));`,
          `#${maxId + 8}=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBBB04',#2,$,$,(#${spaceId}),#${maxId + 7});`,
        ].join('\n');
        return text.replace('ENDSEC;\nEND-ISO-10303-21;', `${extra}\nENDSEC;\nEND-ISO-10303-21;`);
      },
    });
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const psetA = room.ownerStore.getProperties(roomA).find((s) => s.name === 'Pset_SpaceCommon' && s.globalId !== '2BBBBBBBBBBBBBBBBBBB01');
      const qsetA = room.ownerStore.getQuantities(roomA).find((s) => s.name === 'Qto_SpaceBaseQuantities' && s.globalId !== '2BBBBBBBBBBBBBBBBBBB03');
      assert.ok(psetA?.globalId && qsetA?.globalId);

      // Peer writes locally-rejected entries on set B's disjoint member names; owner does not accept them.
      room.peerDoc.transact(() => {
        collab.setPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Other', { type: 'IfcNotAType', value: 'x', source: 'manual' });
        collab.setQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty', 77, { type: null });
      }, 'peer-bad');
      roomYjs.applyUpdate(room.ownerDoc, roomYjs.encodeStateAsUpdate(room.peerDoc));

      // Owner also has unrelated unsent local edits on set B's disjoint member names (present in setOverlay.before.entries).
      const unsentProp = room.ownerView.setProperty(roomA, 'Pset_SpaceCommon', 'Other', 'local-unsent', PropertyValueType.Label);
      const unsentQty = room.ownerView.setQuantity(roomA, 'Qto_SpaceBaseQuantities', 'OtherQty', 88, QuantityType.Count);

      // Detach ONLY first owner set A by GlobalId via recordModellingEdit.
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().deletePropertySet(roomA, 'Pset_SpaceCommon', { globalId: psetA.globalId });
        draft.getMutationView().deleteQuantitySet(roomA, 'Qto_SpaceBaseQuantities', { globalId: qsetA.globalId });
      });
      room.syncToPeer();

      // Shared keys owned by A now expose B's values (99), A-only keys are deleted, and B's disjoint peer entries remain intact.
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea')?.value, 99);
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 99);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'NetFloorArea'), undefined);
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Other'), { type: 'IfcNotAType', value: 'x', source: 'manual' });
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty'), 77);
      assert.deepEqual(collab.declaredQuantity(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty', 77), { type: null });

      // Detaching set A marks ONLY set A's detaches sent; unrelated unsent edits on set B's disjoint members stay unsent.
      const remainingUnsent = unsentEdits(room.ownerView, new Set()).map((m) => m.id);
      assert.deepEqual(remainingUnsent, [unsentProp.id, unsentQty.id]);

      // Undo restores set A's members (12) in Yjs without overwriting set B's disjoint peer entries.
      useViewerStore.getState().undo(MODEL);
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea')?.value, 12);
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea')?.value, 12);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 12);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'NetFloorArea'), 12);
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Other'), { type: 'IfcNotAType', value: 'x', source: 'manual' });
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty'), 77);
      assert.deepEqual(collab.declaredQuantity(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty', 77), { type: null });

      // Redo re-exposes B's shared keys (99) and re-deletes A-only keys while keeping set B's disjoint peer entries intact.
      useViewerStore.getState().redo(MODEL);
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea')?.value, 99);
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'NetPlannedArea'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 99);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'NetFloorArea'), undefined);
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Other'), { type: 'IfcNotAType', value: 'x', source: 'manual' });
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty'), 77);
    } finally {
      room.cleanup();
    }
  });

  it('does not touch shared keys still owned by an earlier surviving namesake set when detaching a later set B', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Detach Later B' }], {
      rewrite: (text) => {
        const spaceMatch = /#(\d+)=IFCSPACE\(/i.exec(text);
        assert.ok(spaceMatch);
        const spaceId = spaceMatch[1];
        const maxId = Math.max(...[...text.matchAll(/^#(\d+)=/gm)].map((m) => Number(m[1])));
        const extra = [
          `#${maxId + 1}=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('from-file-B'),$);`,
          `#${maxId + 2}=IFCPROPERTYSINGLEVALUE('GrossPlannedArea',$,IFCREAL(99.),$);`,
          `#${maxId + 3}=IFCPROPERTYSET('2BBBBBBBBBBBBBBBBBBB01',#2,'Pset_SpaceCommon',$,(#${maxId + 1},#${maxId + 2}));`,
          `#${maxId + 4}=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBBB02',#2,$,$,(#${spaceId}),#${maxId + 3});`,
          `#${maxId + 5}=IFCQUANTITYCOUNT('OtherQty',$,$,5.,$);`,
          `#${maxId + 6}=IFCQUANTITYAREA('GrossFloorArea',$,$,99.,$);`,
          `#${maxId + 7}=IFCELEMENTQUANTITY('2BBBBBBBBBBBBBBBBBBB03',#2,'Qto_SpaceBaseQuantities',$,$,(#${maxId + 5},#${maxId + 6}));`,
          `#${maxId + 8}=IFCRELDEFINESBYPROPERTIES('2BBBBBBBBBBBBBBBBBBB04',#2,$,$,(#${spaceId}),#${maxId + 7});`,
        ].join('\n');
        return text.replace('ENDSEC;\nEND-ISO-10303-21;', `${extra}\nENDSEC;\nEND-ISO-10303-21;`);
      },
    });
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;

      // Peer writes locally-rejected entries on the shared keys owned by earlier set A.
      room.peerDoc.transact(() => {
        collab.setPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea', { type: 'IfcNotAType', value: 'x', source: 'manual' });
        collab.setQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 77, { type: null });
      }, 'peer-bad-shared');
      roomYjs.applyUpdate(room.ownerDoc, roomYjs.encodeStateAsUpdate(room.peerDoc));

      // Owner holds unsent local edits on first owner A's shared keys.
      const unsentAProp = room.ownerView.setProperty(roomA, 'Pset_SpaceCommon', 'GrossPlannedArea', 55, PropertyValueType.Real);
      const unsentAQty = room.ownerView.setQuantity(roomA, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 55, QuantityType.Area);

      // Detach ONLY the later namesake set B by its GlobalIds.
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().deletePropertySet(roomA, 'Pset_SpaceCommon', { globalId: '2BBBBBBBBBBBBBBBBBBB01' });
        draft.getMutationView().deleteQuantitySet(roomA, 'Qto_SpaceBaseQuantities', { globalId: '2BBBBBBBBBBBBBBBBBBB03' });
      });
      room.syncToPeer();

      // B's disjoint keys are deleted, while A's shared keys keep the peer's rejected Yjs entries AND stay unsent.
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Other'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty'), undefined);
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea'), { type: 'IfcNotAType', value: 'x', source: 'manual' });
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 77);
      assert.deepEqual(collab.declaredQuantity(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 77), { type: null });
      assert.deepEqual(unsentEdits(room.ownerView, new Set()).map((m) => m.id), [unsentAProp.id, unsentAQty.id]);

      // Undo restores B's disjoint keys without touching A's shared keys in Yjs or their unsent status.
      useViewerStore.getState().undo(MODEL);
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Other')?.value, 'from-file-B');
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty'), 5);
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea'), { type: 'IfcNotAType', value: 'x', source: 'manual' });
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 77);
      assert.deepEqual(collab.declaredQuantity(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 77), { type: null });

      // Redo re-deletes B's disjoint keys while A's shared keys still survive untouched in Yjs and stay unsent.
      useViewerStore.getState().redo(MODEL);
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'Other'), undefined);
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'OtherQty'), undefined);
      assert.deepEqual(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'GrossPlannedArea'), { type: 'IfcNotAType', value: 'x', source: 'manual' });
      assert.equal(collab.getQuantityValue(room.peerDoc, roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'), 77);
      assert.deepEqual(unsentEdits(room.ownerView, new Set()).map((m) => m.id), [unsentAProp.id, unsentAQty.id]);
    } finally {
      room.cleanup();
    }
  });

  it('preserves a renamed property’s unit across a subsequent value-only edit on both peers', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Rename Value Edit' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const liveA = entityForPath(room.livePeerStore, roomAPath)!;
      const propOf = (view: MutablePropertyView, id: number, name: string) =>
        view.getForEntity(id).find((s) => s.name === 'Pset_SpaceCommon')?.properties.find((p) => p.name === name);

      // Both peers have a unit-changing rename NetPlannedArea -> PlannedNet with explicit unit 'ft²'.
      room.ownerView.renameProperty([roomA], { psetName: 'Pset_SpaceCommon', propName: 'NetPlannedArea' }, { psetName: 'Pset_SpaceCommon', propName: 'PlannedNet' });
      room.ownerView.setProperty(roomA, 'Pset_SpaceCommon', 'PlannedNet', 12, PropertyValueType.Real, 'ft²');
      room.livePeerView.renameProperty([liveA], { psetName: 'Pset_SpaceCommon', propName: 'NetPlannedArea' }, { psetName: 'Pset_SpaceCommon', propName: 'PlannedNet' });
      room.livePeerView.setProperty(liveA, 'Pset_SpaceCommon', 'PlannedNet', 12, PropertyValueType.Real, 'ft²');

      // Owner publishes the renamed set, then performs a value-only edit (no unit arg; retained via unitKept).
      recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
        draft.getMutationView().setProperty(roomA, 'Pset_SpaceCommon', 'PlannedNet', 13, PropertyValueType.Real);
      });
      room.syncToPeer();
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'PlannedNet')?.unit, 'ft²');

      useViewerStore.getState().setProperty(MODEL, roomA, 'Pset_SpaceCommon', 'PlannedNet', 15, PropertyValueType.Real);
      room.syncToPeer();

      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'PlannedNet')?.value, 15);
      assert.equal(collab.getPropertyValue(room.peerDoc, roomAPath, 'Pset_SpaceCommon', 'PlannedNet')?.unit, 'ft²');
      assert.equal(propOf(room.ownerView, roomA, 'PlannedNet')?.value, 15);
      assert.equal(propOf(room.ownerView, roomA, 'PlannedNet')?.unit, 'ft²');
      assert.equal(propOf(room.livePeerView, liveA, 'PlannedNet')?.value, 15);
      assert.equal(propOf(room.livePeerView, liveA, 'PlannedNet')?.unit, 'ft²');
    } finally {
      room.cleanup();
    }
  });

  it('restores raw non-numeric quantity entries on rollback instead of deleting them', async () => {
    const room = await setupSharedRoom([{ x0: 0, x1: 4, name: 'Room Raw Qty Rollback' }]);
    try {
      const [roomA] = room.spaceIds;
      const roomAPath = pathForEntity(room.ownerStore, roomA)!;
      const readRawQty = (name: string) => {
        const entity = room.ownerDoc.getMap('entities').get(roomAPath) as { get(k: string): unknown } | undefined;
        const qsets = entity?.get('quantities') as { get(k: string): unknown } | undefined;
        const qset = qsets?.get('Qto_SpaceBaseQuantities') as { get(k: string): unknown } | undefined;
        return qset?.get(name);
      };
      const writeRawQty = (name: string, raw: unknown, rawType?: unknown) => {
        room.ownerDoc.transact(() => {
          const entity = room.ownerDoc.getMap('entities').get(roomAPath) as { get(k: string): unknown };
          const qsets = entity.get('quantities') as { get(k: string): unknown };
          const qset = qsets.get('Qto_SpaceBaseQuantities') as { set(k: string, v: unknown): void };
          qset.set(name, raw);
          if (rawType !== undefined) {
            room.ownerDoc.getMap('quantities.types').set(JSON.stringify([roomAPath, 'Qto_SpaceBaseQuantities', name]), rawType);
          }
        }, 'peer-raw');
      };

      // Case 1: overwrite non-numeric quantity then fail on a later quantity in the same batch.
      writeRawQty('GrossFloorArea', 'unreadable-raw', { raw: 'custom-decl' });
      assert.throws(() => {
        recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
          draft.getMutationView().setQuantity(roomA, 'Qto_SpaceBaseQuantities', 'GrossFloorArea', 9.5, QuantityType.Area);
          draft.getMutationView().setQuantity(roomA, 'Qto_SpaceBaseQuantities', 'NetFloorArea', Number.NaN, QuantityType.Area);
        });
      }, /non-finite/);
      assert.equal(readRawQty('GrossFloorArea'), 'unreadable-raw');
      assert.deepEqual(
        room.ownerDoc.getMap('quantities.types').get(JSON.stringify([roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'])),
        { raw: 'custom-decl' },
      );

      // Case 2: delete the only entry in the qset (which drops the empty Y.Map) then fail after metadata publication.
      room.ownerDoc.transact(() => {
        const entity = room.ownerDoc.getMap('entities').get(roomAPath) as { get(k: string): unknown };
        const qsets = entity.get('quantities') as { get(k: string): unknown };
        const qset = qsets.get('Qto_SpaceBaseQuantities') as { keys(): IterableIterator<string>; delete(k: string): void };
        for (const key of Array.from(qset.keys())) if (key !== 'GrossFloorArea') qset.delete(key);
      }, 'peer-only-raw');
      const originalRemove = useViewerStore.getState().mirrorEntityRemove;
      useViewerStore.setState({
        mirrorEntityRemove: () => { throw new Error('Injected removal failure after raw quantity delete'); },
      });
      try {
        assert.throws(() => {
          recordModellingEdit(useViewerStore, MODEL, (_methods, draft) => {
            draft.getMutationView().deleteQuantity(roomA, 'Qto_SpaceBaseQuantities', 'GrossFloorArea');
            draft.removeEntity(STOREY);
          });
        }, /Injected removal failure/);
      } finally {
        useViewerStore.setState({ mirrorEntityRemove: originalRemove });
      }
      assert.equal(readRawQty('GrossFloorArea'), 'unreadable-raw');
      assert.deepEqual(
        room.ownerDoc.getMap('quantities.types').get(JSON.stringify([roomAPath, 'Qto_SpaceBaseQuantities', 'GrossFloorArea'])),
        { raw: 'custom-decl' },
      );
    } finally {
      room.cleanup();
    }
  });
});
