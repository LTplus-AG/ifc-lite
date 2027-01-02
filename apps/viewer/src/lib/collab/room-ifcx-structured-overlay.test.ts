/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { leaveRoom } from '@/test/room-viewer-harness.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { entityForPath, registerEntityMaps, registerStoreSlot } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { unsentEdits } from './sent-edits.js';

const SLOT = roomSlotRef(0);
const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void };
let rooms = 0;

function makeIfcxDoc(meshOverride?: { points: number[][]; faceVertexIndices: number[] }) {
  return {
    header: {
      id: 'ifcx-structured-overlay-test',
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1.0.0',
      author: 'test',
      timestamp: '2026-12-26T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data: [
      { path: 'project', children: { storey: 'storey' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } },
      { path: 'storey', children: { w0: 'wall0' }, attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' } } },
      {
        path: 'wall0',
        attributes: {
          'bsi::ifc::class': { code: 'IfcWall', uri: '' },
          'bsi::ifc::prop::Name': 'Wall A',
          'usd::usdgeom::mesh': meshOverride ?? { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] },
          'bsi::ifc::presentation::diffuseColor': [0.8, 0.2, 0.1],
          'bsi::ifc::material': { code: 'Concrete', uri: '' },
          'usd::usdgeom::visibility': { visibility: 'inherited' },
          'custom::meta': { tier: 1, flags: [true, false] },
        },
      },
    ],
  };
}

async function joinIfcxOwnerRoom(meshOverride?: { points: number[][]; faceVertexIndices: number[] }) {
  const text = JSON.stringify(makeIfcxDoc(meshOverride));
  const parsed = await parseIfcxViewerModel(
    new TextEncoder().encode(text).buffer as ArrayBuffer,
    undefined,
    { allowEmptyGeometry: true },
  );
  const own = parsed.dataStore;
  registerStoreSlot(own, SLOT);
  const idToPath = new Map<number, string>();
  const pathToId = new Map<string, number>();
  for (const [id, rawPath] of parsed.idToPath ?? []) {
    const qualified = collab.prefixPathForSlot(SLOT, rawPath);
    idToPath.set(id, qualified);
    pathToId.set(qualified, id);
  }
  registerEntityMaps(own, idToPath, pathToId);

  const owners = collab.createCollabDoc() as RoomDoc;
  collab.createModelSlot(owners, 'm0', { name: 'model.ifcx', order: 0 });
  collab.seedFromIfcx(owners, text, { slot: SLOT });

  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(owners));
  };
  await useViewerStore.getState().startCollab({ roomId: `ifcx-struct-${++rooms}`, role: 'editor' });
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('owner'), ifcDataStore: own, schemaVersion: 'IFC5' }),
    collabRoomModels: new Map([['owner', SLOT]]),
  });
  modelEditTarget(useViewerStore.getState(), 'owner');
  useViewerStore.setState({ editEnabled: true });
  useViewerStore.getState().consumeCollabGeometryNotice();

  const peerDoc = collab.createCollabDoc();
  roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(session.doc));
  const wallPath = Array.from(collab.iterEntities(session.doc)).find(([p]) => p.endsWith('wall0'))?.[0];
  assert.ok(wallPath, 'wall0 path in room');
  const wallId = entityForPath(own, wallPath);
  assert.ok(wallId !== null, 'wall0 expressId in owner store');

  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args);

  const syncFromPeer = () => roomYjs.applyUpdate(session.doc, roomYjs.encodeStateAsUpdate(peerDoc));
  const teardown = () => { console.warn = originalWarn; };
  return { doc: session.doc, peerDoc, own, wallPath, wallId, warnings, syncFromPeer, teardown };
}

afterEach(leaveRoom);

describe('IFCX-seeded room structured attribute overlays (#15374 follow-up)', () => {
  it('silently skips unchanged mesh, diffuseColor, material, visibility, and custom structured attrs on applyIfcxOverlay and mergeBranch("layer") while preserving local undo/redo and mutationVersion', async () => {
    const { peerDoc, wallPath, wallId, warnings, syncFromPeer, teardown } = await joinIfcxOwnerRoom();
    try {
      const store = useViewerStore.getState;
      const view = store().getMutationView('owner');
      assert.ok(view);

      // Build live local undo + redo stacks + change set before receiving a structured-only overlay.
      const csId = store().createChangeSet('Local IFCX edits');
      store().setProperty('owner', wallId, 'Pset_WallCommon', 'Reference', 'Edit-1');
      store().setProperty('owner', wallId, 'Pset_WallCommon', 'Reference', 'Edit-2');
      store().undo('owner');
      assert.equal(store().canUndo('owner'), true);
      assert.equal(store().canRedo('owner'), true);
      const versionBefore = store().mutationVersion;
      const changeSetCountBefore = store().changeSets.get(csId)?.mutations.length ?? 0;
      assert.ok(changeSetCountBefore > 0);

      // 1. Structured-only applyIfcxOverlay (with reordered keys on material/custom) must leave zero trace.
      const unchangedLayer = collab.snapshotToIfcx(peerDoc);
      const wallNode = unchangedLayer.data.find((entry) => entry.path === wallPath);
      assert.ok(wallNode?.attributes);
      wallNode.attributes['bsi::ifc::material'] = { uri: '', code: 'Concrete' };
      wallNode.attributes['custom::meta'] = { flags: [true, false], tier: 1 };
      // Drop plain Name so only structured attributes are repeated here.
      delete wallNode.attributes['bsi::ifc::prop::Name'];
      collab.applyIfcxOverlay(peerDoc, unchangedLayer);
      syncFromPeer();

      assert.equal(store().collabGeometryNotice, null, 'unchanged structured overlay must not show a notice');
      assert.deepEqual(warnings, [], 'unchanged structured overlay must not log console warnings');
      assert.equal(store().mutationVersion, versionBefore, 'mutationVersion must not bump on no-op overlay');
      assert.equal(store().canUndo('owner'), true, 'local undo must survive unchanged structured overlay');
      assert.equal(store().canRedo('owner'), true, 'local redo must survive unchanged structured overlay');
      assert.equal(store().changeSets.get(csId)?.mutations.length, changeSetCountBefore, 'change set must survive unchanged structured overlay');
      const currentRef = () => view.getForEntity(wallId).find((s) => s.name === 'Pset_WallCommon')?.properties.find((p) => p.name === 'Reference')?.value;
      assert.equal(currentRef(), 'Edit-1');
      store().redo('owner');
      assert.equal(currentRef(), 'Edit-2');
      store().undo('owner');
      assert.equal(currentRef(), 'Edit-1');

      // 2. applyIfcxOverlay with a real plain Name edit alongside unchanged structured attrs applies cleanly.
      const namedLayer = collab.snapshotToIfcx(peerDoc);
      const namedWall = namedLayer.data.find((entry) => entry.path === wallPath);
      assert.ok(namedWall?.attributes);
      namedWall.attributes['bsi::ifc::prop::Name'] = 'Overlay Wall A';
      collab.applyIfcxOverlay(peerDoc, namedLayer);
      syncFromPeer();

      // Part 2's real Name edit legitimately invalidates wallId's local undo/redo history,
      // while the repeated structured attributes emit zero refusal warnings.
      const noticeAfterName = store().consumeCollabGeometryNotice();
      assert.doesNotMatch(noticeAfterName ?? '', /could not be applied|no IFC slot/);
      assert.deepEqual(warnings, []);
      assert.equal(view.getPositionalMutationsForEntity(wallId)?.get(2), 'Overlay Wall A');

      // 3. Real mergeBranch(..., 'layer') path also repeats unchanged structured attrs without notices.
      const parentSession = await collab.createCollabSession({ roomId: `ifcx-branch-${rooms}`, user: { id: 'p', name: 'P' }, provider: 'memory' });
      roomYjs.applyUpdate(parentSession.doc, roomYjs.encodeStateAsUpdate(peerDoc));
      const branch = await collab.forkSession(parentSession, { name: 'layer-branch', provider: 'memory' });
      try {
        collab.setAttribute(branch.session.doc, wallPath, 'bsi::ifc::prop::Name', 'Branch Wall A');
        collab.mergeBranch(parentSession, branch, 'layer');
        roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(parentSession.doc));
        syncFromPeer();
      } finally {
        branch.session.dispose();
        parentSession.dispose();
      }

      assert.equal(store().collabGeometryNotice, null, 'mergeBranch("layer") must not show notices for unchanged structured attrs');
      assert.deepEqual(warnings, []);
      assert.equal(view.getPositionalMutationsForEntity(wallId)?.get(2), 'Branch Wall A');
    } finally {
      teardown();
    }
  });

  it('still refuses genuinely changed or newly added structured attributes with a notice', async () => {
    const { peerDoc, wallPath, warnings, syncFromPeer, teardown } = await joinIfcxOwnerRoom();
    try {
      const store = useViewerStore.getState;
      const expectRejected = (label: string, mutate: () => void, attrSubstr: string) => {
        warnings.length = 0;
        store().consumeCollabGeometryNotice();
        mutate();
        syncFromPeer();
        const notice = store().consumeCollabGeometryNotice();
        assert.ok(notice, `${label}: expected notice`);
        assert.match(notice, new RegExp(attrSubstr), `${label}: notice must name ${attrSubstr}`);
        assert.equal(warnings.length, 1, `${label}: expected 1 console warning`);
      };

      expectRejected('changed diffuseColor', () => {
        collab.setAttribute(peerDoc, wallPath, 'bsi::ifc::presentation::diffuseColor', [0.1, 0.2, 0.9]);
      }, 'bsi::ifc::presentation::diffuseColor');

      expectRejected('changed material', () => {
        collab.setAttribute(peerDoc, wallPath, 'bsi::ifc::material', { code: 'Steel', uri: '' });
      }, 'bsi::ifc::material');

      expectRejected('changed visibility', () => {
        collab.setAttribute(peerDoc, wallPath, 'usd::usdgeom::visibility', { visibility: 'invisible' });
      }, 'usd::usdgeom::visibility');

      expectRejected('newly added structured attr (add action)', () => {
        collab.setAttribute(peerDoc, wallPath, 'custom::added', { k: 1 });
      }, 'custom::added');

      expectRejected('changed mesh coordinate', () => {
        collab.setAttribute(peerDoc, wallPath, 'usd::usdgeom::mesh', {
          points: [[0, 0, 0], [2, 0, 0], [0, 1, 0]],
          faceVertexIndices: [0, 1, 2],
        });
      }, 'usd::usdgeom::mesh');
    } finally {
      teardown();
    }
  });

  it('handles a large mesh fast when unchanged and detects first-vertex, last-vertex, and length changes', async () => {
    const vertexCount = 15_000;
    const makeBigMesh = (tweakIndex?: number) => {
      const points: number[][] = new Array(vertexCount);
      for (let i = 0; i < vertexCount; i++) {
        points[i] = [i === tweakIndex ? i + 0.5 : i, i * 0.25, 0];
      }
      const faceVertexIndices: number[] = new Array(vertexCount * 3);
      for (let i = 0; i < vertexCount; i++) {
        faceVertexIndices[i * 3] = i;
        faceVertexIndices[i * 3 + 1] = (i + 1) % vertexCount;
        faceVertexIndices[i * 3 + 2] = (i + 2) % vertexCount;
      }
      return { points, faceVertexIndices };
    };

    const { peerDoc, wallPath, warnings, syncFromPeer, teardown } = await joinIfcxOwnerRoom(makeBigMesh());
    try {
      const store = useViewerStore.getState;

      // Unchanged 15k-vertex mesh repeated via overlay: zero notice and bounded time.
      const unchangedCopy = makeBigMesh();
      const t0 = performance.now();
      collab.setAttribute(peerDoc, wallPath, 'usd::usdgeom::mesh', unchangedCopy);
      syncFromPeer();
      const unchangedMs = performance.now() - t0;
      assert.equal(store().collabGeometryNotice, null, 'unchanged large mesh must not emit a notice');
      assert.deepEqual(warnings, []);
      assert.ok(unchangedMs < 2000, `unchanged large mesh sync took ${unchangedMs.toFixed(1)}ms`);

      // Single coordinate edit at vertex 0 (first vertex): fast mismatch, refused.
      collab.setAttribute(peerDoc, wallPath, 'usd::usdgeom::mesh', makeBigMesh(0));
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /usd::usdgeom::mesh/);

      // Single coordinate edit at vertex 14,999 (last vertex): must NOT be missed by sampling.
      const lastTweaked = makeBigMesh(vertexCount - 1);
      // Restore baseline first on peerDoc so owner sees oldValue === baseline? No: owner already has vertex-0-tweaked in Y.Doc,
      // so compare against a freshly matching baseline -> set lastTweaked directly (differs at both 0 and last) AND test exact last-only diff!
      collab.setAttribute(peerDoc, wallPath, 'usd::usdgeom::mesh', makeBigMesh());
      syncFromPeer();
      store().consumeCollabGeometryNotice();
      warnings.length = 0;
      collab.setAttribute(peerDoc, wallPath, 'usd::usdgeom::mesh', lastTweaked);
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /usd::usdgeom::mesh/, 'last-vertex edit must be detected');
      assert.equal(warnings.length, 1);

      // Length mismatch: detected and refused immediately.
      warnings.length = 0;
      collab.setAttribute(peerDoc, wallPath, 'usd::usdgeom::mesh', {
        points: [[0, 0, 0]],
        faceVertexIndices: [0],
      });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /usd::usdgeom::mesh/);
      assert.equal(warnings.length, 1);
    } finally {
      teardown();
    }
  });

  it('never hides a local unsent edit when a peer repeats an equal previous value', async () => {
    const { peerDoc, wallPath, wallId, warnings, syncFromPeer, teardown } = await joinIfcxOwnerRoom();
    try {
      const store = useViewerStore.getState;
      const view = store().getMutationView('owner');
      assert.ok(view);

      // 1. Local unsent edit on Name (slot attribute): repeating oldValue 'Wall A' must NOT be skipped,
      //    and must still be recorded through applyRemoteAttribute (not dropped as a no-op).
      view.setAttribute(wallId, 'Name', 'Local Unsent Name');
      const unsentBefore = unsentEdits(view, new Set()).filter((m) => m.entityId === wallId);
      assert.equal(unsentBefore.length, 1);

      // Repeating ONLY unchanged structured attrs on this wall must preserve the local unsent Name edit untouched!
      const structuredOnly = collab.snapshotToIfcx(peerDoc);
      const sWall = structuredOnly.data.find((entry) => entry.path === wallPath);
      assert.ok(sWall?.attributes);
      delete sWall.attributes['bsi::ifc::prop::Name'];
      collab.applyIfcxOverlay(peerDoc, structuredOnly);
      syncFromPeer();
      assert.equal(store().collabGeometryNotice, null);
      assert.equal(
        view.getAttributeMutationsForEntity(wallId).find((m) => m.name === 'Name')?.value,
        'Local Unsent Name',
        'unchanged structured overlay must not overwrite an unrelated local unsent edit',
      );
      assert.equal(unsentEdits(view, new Set()).filter((m) => m.entityId === wallId).length, 1);

      // Repeating equal Name 'Wall A' (has IFC slot!) MUST still reach applyRemoteAttribute.
      collab.setAttribute(peerDoc, wallPath, 'bsi::ifc::prop::Name', 'Wall A');
      syncFromPeer();
      assert.equal(
        view.getPositionalMutationsForEntity(wallId)?.get(2),
        'Wall A',
        'equal previous value on an IFC slot must still reach the model',
      );

      // 2. Local unsent setEntityType (IfcWall -> IfcSlab): peer repeating oldValue bsi::ifc::class { code: 'IfcWall' }
      //    must NOT be skipped — it must surface a refusal notice.
      view.setEntityType(wallId, 'IfcSlab', null, 'IfcWall');
      warnings.length = 0;
      store().consumeCollabGeometryNotice();
      collab.setAttribute(peerDoc, wallPath, 'bsi::ifc::class', { code: 'IfcWall', uri: '' });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/, 'unsent local retype must not be hidden by equal oldValue');
      assert.equal(warnings.length, 1);

      // 3. Local unsent attribute override on a non-slot structured attribute key ('bsi::ifc::material'):
      //    peer repeating oldValue { code: 'Concrete', uri: '' } must NOT be silently skipped.
      view.setAttribute(wallId, 'bsi::ifc::material', 'Local Steel');
      warnings.length = 0;
      store().consumeCollabGeometryNotice();
      collab.setAttribute(peerDoc, wallPath, 'bsi::ifc::material', { code: 'Concrete', uri: '' });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::material/, 'unsent local edit on same non-slot key must not be hidden by equal oldValue');
      assert.equal(warnings.length, 1);
    } finally {
      teardown();
    }
  });

  it('skips unchanged occurrence-spelled bsi::ifc::class on IFCX type nodes (hello-wall pattern) while still refusing changes, local retypes, and non-string codes', async () => {
    const windowClass = { code: 'IfcWindow', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWindow' };
    const helloWallTypeIfcx = {
      header: {
        id: 'ifcx-type-node-test',
        ifcxVersion: 'ifcx_alpha',
        dataVersion: '1.0.0',
        author: 'test',
        timestamp: '2026-12-26T00:00:00Z',
      },
      imports: [],
      schemas: {},
      data: [
        { path: 'project', children: { storey: 'storey', winType: 'windowType' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } },
        { path: 'storey', children: { w0: 'window0' }, attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' } } },
        { path: 'windowType', attributes: { 'bsi::ifc::class': windowClass, 'bsi::ifc::prop::Name': 'Window Type A' } },
        { path: 'window0', inherits: { windowType: 'windowType' }, attributes: { 'bsi::ifc::class': windowClass, 'bsi::ifc::prop::Name': 'Window 1' } },
      ],
    };
    const text = JSON.stringify(helloWallTypeIfcx);
    const parsed = await parseIfcxViewerModel(
      new TextEncoder().encode(text).buffer as ArrayBuffer,
      undefined,
      { allowEmptyGeometry: true },
    );
    const own = parsed.dataStore;
    registerStoreSlot(own, SLOT);
    const idToPath = new Map<number, string>();
    const pathToId = new Map<string, number>();
    for (const [id, rawPath] of parsed.idToPath ?? []) {
      const qualified = collab.prefixPathForSlot(SLOT, rawPath);
      idToPath.set(id, qualified);
      pathToId.set(qualified, id);
    }
    registerEntityMaps(own, idToPath, pathToId);

    const owners = collab.createCollabDoc() as RoomDoc;
    collab.createModelSlot(owners, 'm0', { name: 'hello-wall.ifcx', order: 0 });
    collab.seedFromIfcx(owners, text, { slot: SLOT });

    let session!: CollabSession;
    hook.__collabSessionCreated = (created) => {
      session = created;
      roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(owners));
    };
    await useViewerStore.getState().startCollab({ roomId: `ifcx-type-${++rooms}`, role: 'editor' });
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('owner'), ifcDataStore: own, schemaVersion: 'IFC5' }),
      collabRoomModels: new Map([['owner', SLOT]]),
    });
    modelEditTarget(useViewerStore.getState(), 'owner');
    useViewerStore.setState({ editEnabled: true });
    useViewerStore.getState().consumeCollabGeometryNotice();

    const peerDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(session.doc));
    const typePath = Array.from(collab.iterEntities(session.doc)).find(([p]) => p.endsWith('windowType'))?.[0];
    assert.ok(typePath);
    const typeId = entityForPath(own, typePath);
    assert.ok(typeId !== null);
    assert.equal(own.entities.getTypeName(typeId), 'IfcWindowType', 'viewer promotes inherited windowType node to IfcWindowType');

    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    const syncFromPeer = () => roomYjs.applyUpdate(session.doc, roomYjs.encodeStateAsUpdate(peerDoc));
    try {
      const store = useViewerStore.getState;
      const view = store().getMutationView('owner');
      assert.ok(view);

      store().setProperty('owner', typeId, 'Pset_WindowCommon', 'Reference', 'T-1');
      store().setProperty('owner', typeId, 'Pset_WindowCommon', 'Reference', 'T-2');
      store().undo('owner');
      const versionBefore = store().mutationVersion;

      // 1. Re-sending unchanged class (and ASCII uppercase variant) on IfcWindowType leaves zero trace.
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { ...windowClass });
      syncFromPeer();
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { code: 'IFCWINDOW', uri: windowClass.uri });
      syncFromPeer();
      assert.equal(store().collabGeometryNotice, null, 'unchanged occurrence class on IFCX type node must not show a notice');
      assert.deepEqual(warnings, []);
      assert.equal(store().mutationVersion, versionBefore);
      assert.equal(store().canUndo('owner'), true);
      assert.equal(store().canRedo('owner'), true);

      // 2. Real class change on the type node refuses with 1 notice — and repeating that mismatch
      //    must ALSO refuse (never silently swallowed just because Yjs oldValue now holds IfcDoor).
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { code: 'IfcDoor', uri: '' });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/);
      assert.equal(warnings.length, 1);

      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { code: 'IfcDoor', uri: '' });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/, 'repeated refused class mismatch must not be silently swallowed');
      assert.equal(warnings.length, 2);

      // Repeating a refused class mismatch on a non-promoted occurrence (window0) must also refuse every time.
      const winPath = Array.from(collab.iterEntities(session.doc)).find(([p]) => p.endsWith('window0'))?.[0];
      assert.ok(winPath);
      collab.setAttribute(peerDoc, winPath, 'bsi::ifc::class', { code: 'IfcDoor', uri: '' });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/);
      collab.setAttribute(peerDoc, winPath, 'bsi::ifc::class', { code: 'IfcDoor', uri: '' });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/, 'repeated refused class on occurrence must not be silently swallowed');
      assert.equal(warnings.length, 4);

      // Restore original class on peerDoc before testing local retype & malformed repeat.
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { ...windowClass });
      syncFromPeer();
      store().consumeCollabGeometryNotice();
      warnings.length = 0;

      // 3. Malformed non-string code ({ code: 42 }) is refused on every send, even when repeated unchanged.
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { code: 42 });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/);
      assert.equal(warnings.length, 1);
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { code: 42 });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/);
      assert.equal(warnings.length, 2);

      // 4. Local unsent type override on the type node is never hidden when peer repeats previous class,
      //    and once that local type override is undone (`removeTypeMutation`), repeating the unchanged class skips again.
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { ...windowClass });
      syncFromPeer();
      store().consumeCollabGeometryNotice();
      warnings.length = 0;
      view.setEntityType(typeId, 'IfcDoorType', null, 'IfcWindowType');
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { ...windowClass });
      syncFromPeer();
      assert.match(store().consumeCollabGeometryNotice() ?? '', /bsi::ifc::class/);
      assert.equal(warnings.length, 1);

      view.removeTypeMutation(typeId);
      warnings.length = 0;
      collab.setAttribute(peerDoc, typePath, 'bsi::ifc::class', { ...windowClass });
      syncFromPeer();
      assert.equal(store().collabGeometryNotice, null, 'once local type override is undone, unchanged class skips again');
      assert.deepEqual(warnings, []);
    } finally {
      console.warn = originalWarn;
    }
  });
});
