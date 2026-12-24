/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14699: an element someone adds to a shared room belonged to no storey in everyone else's model, so the default
 * IFCX download, which writes only what is in the spatial tree, left it out without a word.
 *
 * Real parts throughout: `bim.store` authors into the owner's store, the outbound mirrors publish, each person has a
 * Yjs document of their own, and `createRoomReconstructor` rebuilds the recipient's model.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { reassignElementsToStoreyInStore } from '@ifc-lite/create';
import { Ifc5Exporter } from '@ifc-lite/export';
import { composeIfcx } from '@ifc-lite/ifcx';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { runMirrorEntityCreate } from '@/store/slices/collabSlice.mirrors.js';
import { fakeSession, joiner, localIdOf, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { pathForEntity, registerStoreSlot } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { mirrorAttribute, mirrorEntityDelete, mirrorProperty } from './mutation-bridge.js';
import { bindRoomPropertyApi } from './room-property-api.js';

const MODEL = 'owner-model';
const LOWER = 30, UPPER = 31, FILE_WALL = 50;
const SLOT = roomSlotRef(0);
const docApi = collab as unknown as Parameters<typeof mirrorAttribute>[0];

const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('storey.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#9=IFCUNITASSIGNMENT((#91));',
  '#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  "#31=IFCBUILDINGSTOREY('0storey000000000000001',$,'Level 1',$,$,#20,$,$,.ELEMENT.,3.);",
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31));",
  '#21=IFCLOCALPLACEMENT(#20,#6);',
  "#50=IFCWALL('0filewall0000000000000',$,'File wall',$,$,#21,$,$,$);",
  "#60=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

/** A shared model in the owner's viewer store, and one recipient who joined before anything was added. */
async function sharedRoom({ wallIn = LOWER, shape = false, edit = (text: string) => text } = {}) {
  const bytes = new TextEncoder().encode(edit(STEP.replace('(#50),#30)', `(#50),#${wallIn})`)));
  const store: IfcDataStore = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  registerStoreSlot(store, SLOT);
  const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  await ownerShare(doc, blobs, [{
    modelId: MODEL, name: 'storey.ifc', store, isIfcx: false, meshes: shape ? [{
      expressId: FILE_WALL, ifcType: 'IfcWall', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
    }] : [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'storey.ifc', portableStepSource: bytes,
  }], new Map([[MODEL, SLOT]]));
  const session = fakeSession(doc);
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: store }),
    editEnabled: true, collabRoomId: 'tree', collabSession: session, collabRoomModels: new Map([[MODEL, SLOT]]),
    canCollabEdit: () => true,
    mutationViews: new Map([[MODEL, new MutablePropertyView(store.properties, MODEL)]]),
    storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(),
    removedNewEntities: new Map(), removedMeshes: new Map(), mutationVersion: 0,
    mirrorEntityCreate: (_model, entityId, ifcType, guid, _mesh, initialAttributes, sourceExpressId) => runMirrorEntityCreate({
      session, store, apis: { doc: docApi, placement: collab, geom: collab }, entityId, ifcType, guid, mesh: null,
      initialAttributes, sourceExpressId,
    } as unknown as Parameters<typeof runMirrorEntityCreate>[0]),
    mirrorAttributeEdit: (_model, entityId, name, value) => mirrorAttribute(docApi, session, store, entityId, name, value),
    mirrorEntityRemove: (_model, entityId) => mirrorEntityDelete(docApi, session, store, entityId),
    mirrorPropertyEdit: (_model, entityId, pset, name, value, type) => mirrorProperty(docApi, session, store, entityId, pset, name, value, type),
    mirrorEntityGeometry: () => {},
  });
  const copy = (): RoomDoc => {
    const next = collab.createCollabDoc();
    roomYjs.applyUpdate(next, roomYjs.encodeStateAsUpdate(doc));
    return next;
  };
  const peerDoc = copy(), peer = joiner(peerDoc, blobs, 'tree');
  await peer.reconstructor.reconstruct();
  return {
    doc,
    adapter: createStoreAdapter(useViewerStore),
    path: (id: number) => {
      const found = pathForEntity(store, id);
      assert.ok(found, `#${id} is in the room`);
      return found;
    },
    /** The model of the person already in the room. */
    peer: () => [...peer.store.get().models.values()][0],
    /** That model once it has caught up, and that of someone who joins now. */
    async others() {
      roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(doc));
      await peer.reconstructor.reconstruct(); // what `attachLive` runs after its debounce
      const late = joiner(copy(), blobs, 'tree');
      await late.reconstructor.reconstruct();
      return [['already in the room', peer], ['late joiner', late]].map(([who, person]) => {
        const [model] = (person as typeof peer).store.get().models.values();
        assert.ok(model?.ifcDataStore);
        return { who: who as string, model, store: model.ifcDataStore, notices: (person as typeof peer).notices };
      });
    },
  };
}

interface FileNode { path: string; children?: Record<string, string>; attributes?: Record<string, unknown> }
/** The default IFCX download: every node by name, with the name of the node that holds it. */
function download(store: IfcDataStore): Map<string, string | undefined> {
  const { data } = JSON.parse(new Ifc5Exporter(store, null).export().content) as { data: FileNode[] };
  assert.equal(new Set(data.map((node) => node.path)).size, data.length, 'every node is written once');
  const held = data.flatMap((node) => Object.values(node.children ?? {})), paths = new Set(data.map((node) => node.path));
  assert.deepEqual(held.filter((child) => !paths.has(child)), [], 'no edge points at a node that is not there');
  assert.equal(new Set(held).size, held.length, 'nothing is held twice');
  const nameOf = new Map(data.map((node) => [node.path, node.attributes?.['bsi::ifc::prop::Name'] as string | undefined]));
  const holder = new Map(data.flatMap((node) => Object.values(node.children ?? {}).map((child) => [child, nameOf.get(node.path)] as const)));
  return new Map(data.flatMap((node) => {
    const name = nameOf.get(node.path);
    return name ? [[name, holder.get(node.path)] as const] : [];
  }));
}

const line = { Start: [0, 0, 0] as [number, number, number], End: [4, 0, 0] as [number, number, number], Thickness: 0.2, Height: 3 };
let mesher: ReturnType<typeof installScriptedMesher>;
const initial = useViewerStore.getState();
beforeEach(() => { bindRoomPropertyApi(collab); mesher = installScriptedMesher(); });
afterEach(async () => { await settleRemesh(); mesher.restore(); useViewerStore.setState(initial, true); });

describe('edges read off relationship records (#14699)', () => {
  const CONTAINED = ['IfcRelContainedInSpatialStructure', 'RelatingStructure', 'RelatedElements'] as const;
  const AGGREGATES = ['IfcRelAggregates', 'RelatingObject', 'RelatedObjects'] as const;
  /** A room document, written and read by the collaboration package itself. */
  function room(...paths: string[]) {
    const doc = collab.createCollabDoc();
    const create = (path: string, ifcClass: string, props: Record<string, unknown> = {}) => collab.createEntity(doc, path, {
      ifcClass, attributes: { 'bsi::ifc::class': { code: ifcClass }, ...Object.fromEntries(Object.entries(props).map(([key, value]) => [`bsi::ifc::prop::${key}`, value])) },
    });
    for (const path of paths) create(path, path === 'project' ? 'IfcProject' : path.startsWith('storey') ? 'IfcBuildingStorey' : 'IfcWall');
    const to = (path: string) => ({ 'ifc-lite::entityPath': path });
    let relations = 0;
    return {
      doc,
      relate: ([type, parent, children]: typeof CONTAINED | typeof AGGREGATES, from: string, ...targets: string[]) =>
        create(`relation${++relations}`, type, { [parent]: to(from), [children]: targets.map(to) }),
      /** Who is in the composed model, and what each holds. */
      composed: () => {
        const file = collab.readableSnapshot(collab.snapshotToIfcx(doc));
        return Object.fromEntries([...composeIfcx(file)].filter(([path]) => !path.startsWith('relation'))
          .map(([path, node]) => [path, [...node.children.values()].map((child) => child.path)]));
      },
    };
  }

  it('leaves an element the seed placed where it is, and ignores what is gone', () => {
    const { doc, relate, composed } = room('storeyA', 'storeyB', 'wall', 'new');
    collab.setChild(doc, 'storeyA', 'wall', 'wall');
    relate(CONTAINED, 'storeyB', 'wall', 'new', 'gone');
    relate(CONTAINED, 'storeyGone', 'new');
    assert.deepEqual(composed(), { storeyA: ['wall'], storeyB: ['new'], wall: [], new: [] });
  });

  it('places a child that was taken out of its storey where its relation says', () => {
    const { doc, relate, composed } = room('storeyA', 'storeyB', 'wall');
    collab.setChild(doc, 'storeyA', 'wall', 'wall');
    collab.removeChild(doc, 'storeyA', 'wall');
    relate(CONTAINED, 'storeyB', 'wall');
    assert.deepEqual(composed(), { storeyA: [], storeyB: ['wall'], wall: [] });
  });

  it('gives a storey back a child it lost under the same name', () => {
    const { doc, relate, composed } = room('storeyA', 'wall', 'other');
    collab.setChild(doc, 'storeyA', 'other', 'other');
    collab.setChild(doc, 'storeyA', 'wall', 'wall');
    collab.removeChild(doc, 'storeyA', 'wall');
    relate(CONTAINED, 'storeyA', 'wall');
    assert.deepEqual(composed(), { storeyA: ['other', 'wall'], wall: [], other: [] });
  });

  it('counts the last holder of an edge that was pointed at another element', () => {
    const { doc, relate, composed } = room('storeyA', 'storeyB', 'wall', 'other');
    collab.setChild(doc, 'storeyA', 'slot', 'wall');
    collab.setChild(doc, 'storeyA', 'slot', 'other');
    relate(CONTAINED, 'storeyB', 'wall', 'other');
    assert.deepEqual(composed(), { storeyA: ['other'], storeyB: ['wall'], wall: [], other: [] });
  });

  it('keeps a child whose edge already has the name the new one would take', () => {
    const { doc, relate, composed } = room('storeyA', 'old', 'new');
    collab.setChild(doc, 'storeyA', 'new', 'old');
    relate(CONTAINED, 'storeyA', 'new');
    assert.deepEqual(composed(), { storeyA: ['old', 'new'], old: [], new: [] });
  });

  for (const first of ['containment', 'aggregation']) {
    it(`puts a part that is also in a storey into the storey, ${first} first`, () => {
      const { relate, composed } = room('storeyA', 'storeyB', 'assembly', 'beam');
      relate(CONTAINED, 'storeyA', 'assembly');
      const records = [() => relate(CONTAINED, 'storeyB', 'beam'), () => relate(AGGREGATES, 'assembly', 'beam')];
      for (const record of first === 'containment' ? records : records.reverse()) record();
      assert.deepEqual(composed(), { storeyA: ['assembly'], storeyB: ['beam'], assembly: [], beam: [] });
    });
  }

  it('prefers the assembly that has a place itself', () => {
    const { relate, composed } = room('storeyA', 'loose', 'placed', 'beam');
    relate(AGGREGATES, 'loose', 'beam');
    relate(AGGREGATES, 'placed', 'beam');
    relate(CONTAINED, 'storeyA', 'placed');
    assert.deepEqual(composed(), { storeyA: ['placed'], placed: ['beam'], loose: [], beam: [] });
  });

  for (const order of [['loose', 'B', 'A'], ['A', 'B', 'loose'], ['B', 'loose', 'A']]) {
    it(`finds the assembly with a place at the end of a chain, records in the order ${order.join(', ')}`, () => {
      const { relate, composed } = room('storeyA', 'A', 'B', 'loose', 'beam');
      relate(CONTAINED, 'storeyA', 'A');
      for (const parent of order) relate(AGGREGATES, parent, parent === 'A' ? 'B' : 'beam');
      assert.deepEqual(composed(), { storeyA: ['A'], A: ['B'], B: ['beam'], loose: [], beam: [] });
    });
  }

  it('keeps a child the storey inherits under the name the new edge would take', () => {
    const { doc, relate, composed } = room('storeyA', 'template', 'old', 'new');
    collab.setChild(doc, 'template', 'new', 'old');
    collab.setInherit(doc, 'storeyA', 'template', 'template');
    relate(CONTAINED, 'storeyA', 'new');
    assert.deepEqual(composed().storeyA, ['old', 'new']);
  });

  it('reads a long chain of templates that each inherit twice from the next', { timeout: 10_000 }, () => {
    const names = Array.from({ length: 40 }, (_, i) => `template${i}`);
    const { doc, relate, composed } = room('storeyA', ...names, 'old', 'new');
    collab.setInherit(doc, 'storeyA', 'template', names[0]);
    for (const [i, next] of names.slice(1).entries()) { collab.setInherit(doc, names[i], 'left', next); collab.setInherit(doc, names[i], 'right', next); }
    collab.setChild(doc, names.at(-1)!, 'new', 'old');
    relate(CONTAINED, 'storeyA', 'new');
    assert.deepEqual(composed().storeyA, ['old', 'new']);
  });

  it('does not hang an element under one that inherits its deletion', () => {
    for (const depth of [1, 2]) {
      const { doc, relate, composed } = room('storeyA', 'template', 'middle', 'assembly', 'free');
      collab.setAttribute(doc, 'template', 'ifclite::deleted', true);
      collab.setInherit(doc, 'middle', 'template', 'template');
      collab.setInherit(doc, 'assembly', 'template', depth === 1 ? 'template' : 'middle');
      relate(CONTAINED, 'storeyA', 'assembly');
      relate(AGGREGATES, 'assembly', 'free');
      assert.deepEqual(composed(), { storeyA: [], free: [] });
    }
  });

  it('builds on an element that takes its inherited deletion back', () => {
    const { doc, relate, composed } = room('storeyA', 'template', 'assembly', 'free');
    collab.setAttribute(doc, 'template', 'ifclite::deleted', true);
    collab.setInherit(doc, 'assembly', 'template', 'template');
    collab.setAttribute(doc, 'assembly', 'ifclite::deleted', false);
    relate(CONTAINED, 'storeyA', 'assembly');
    relate(AGGREGATES, 'assembly', 'free');
    assert.deepEqual(composed(), { storeyA: ['assembly'], assembly: ['free'], free: [] });
  });

  it('does not take a part along with a deleted element that a later template took it away from', () => {
    const { doc, relate, composed } = room('storeyA', 'giving', 'taking', 'assembly', 'part', 'free');
    collab.setChild(doc, 'giving', 'part', 'part');
    collab.setChild(doc, 'taking', 'part', 'part');
    collab.removeChild(doc, 'taking', 'part');
    collab.setInherit(doc, 'assembly', 'a', 'giving');
    collab.setInherit(doc, 'assembly', 'b', 'taking');
    collab.setAttribute(doc, 'assembly', 'ifclite::deleted', true);
    relate(AGGREGATES, 'part', 'free');
    assert.deepEqual(composed(), { storeyA: [], giving: ['part'], taking: [], part: ['free'], free: [] });
  });

  for (const [what, deleted, holder] of [['one that inherits from it', 'heir', null], ['the holder of one', 'holder', 'heir'], ['nothing', null, null]] as const) {
    it(`keeps an element it places in a storey others inherit from, where ${what} is deleted`, () => {
      const { doc, relate, composed } = room('storeyA', 'heir', 'grandchild', 'holder', 'wall');
      collab.setInherit(doc, 'heir', 'template', 'storeyA');
      collab.setInherit(doc, 'grandchild', 'template', 'heir');
      if (holder) collab.setChild(doc, 'holder', 'held', holder);
      if (deleted) collab.setAttribute(doc, deleted, 'ifclite::deleted', true);
      relate(CONTAINED, 'storeyA', 'wall');
      const { storeyA, wall, ...others } = composed();
      assert.deepEqual([storeyA, wall], [['wall'], []]);
      assert.ok(!Object.values(others).flat().includes('wall'), 'only the storey the relation names holds it');
    });
  }

  it('keeps an element it places in a storey that a deleted element inherits from by a path', () => {
    const { doc, relate, composed } = room('project', 'storeyA', 'heir', 'wall');
    collab.setChild(doc, 'project', 'level', 'storeyA');
    collab.setInherit(doc, 'heir', 'template', 'project/level');
    collab.setAttribute(doc, 'heir', 'ifclite::deleted', true);
    relate(CONTAINED, 'storeyA', 'wall');
    const { storeyA, wall } = composed();
    assert.deepEqual([storeyA, wall], [['wall'], []]);
  });

  it('gives no edge the name of another element', () => {
    const uuid = '00000000-0000-4000-8000-000000000001';
    const { doc, relate } = room('storeyA', 'old', 'wall', uuid);
    collab.setChild(doc, 'storeyA', 'wall', 'old');
    relate(CONTAINED, 'storeyA', 'wall', uuid);
    const { children } = collab.readableSnapshot(collab.snapshotToIfcx(doc)).data.at(-1)!;
    assert.deepEqual(Object.values(children!).sort(), [uuid, 'wall'].sort());
    assert.equal(children![uuid], uuid);
  });

  it('gives no edge a name that would complete a path of someone else', () => {
    const counted = '00000000-0000-4000-8000-000000000001';
    for (const way of ['storeyA/wall', `storeyA/${counted}`]) {
      const { doc, relate, composed } = room('storeyA', 'deleted', 'wall', 'old');
      if (way.endsWith(counted)) collab.setChild(doc, 'storeyA', 'wall', 'old');
      collab.setChild(doc, 'deleted', 'alias', way);
      collab.setAttribute(doc, 'deleted', 'ifclite::deleted', true);
      relate(CONTAINED, 'storeyA', 'wall');
      assert.ok(composed().storeyA.includes('wall'), way);
    }
  });

  it('does not walk a long chain of inheritance again for each of its storeys', () => {
    const chain = Array.from({ length: 1_000 }, (_, i) => `s${i}`), walls = chain.map((name) => `${name}-wall`);
    const { doc, relate } = room(...chain, ...walls);
    for (let i = 1; i < chain.length; i++) collab.setInherit(doc, chain[i], 'template', chain[i - 1]);
    chain.forEach((storey, i) => relate(CONTAINED, storey, walls[i]));
    const snapshot = collab.snapshotToIfcx(doc), get = Map.prototype.get;
    let lookups = 0;
    Map.prototype.get = function (key) { lookups++; return get.call(this, key); };
    try { collab.readableSnapshot(snapshot); } finally { Map.prototype.get = get; }
    assert.ok(lookups < 300 * chain.length, `${lookups} lookups`);
  });

  it('gives many children of one name their edges without searching all names for each', () => {
    const news = Array.from({ length: 3_000 }, (_, i) => `new${i}`);
    const { doc, relate } = room('storeyA', 'old', ...news);
    for (const name of news) collab.setChild(doc, 'storeyA', name, 'old');
    relate(CONTAINED, 'storeyA', ...news);
    const has = Map.prototype.has;
    let lookups = 0;
    Map.prototype.has = function (key) { lookups++; return has.call(this, key); };
    try { assert.equal(Object.keys(collab.readableSnapshot(collab.snapshotToIfcx(doc)).data.at(-1)!.children!).length, news.length); }
    finally { Map.prototype.has = has; }
    assert.ok(lookups < 200 * news.length, `${lookups} lookups`);
  });

  it('does not place an element by a relationship that was taken out of its holder', () => {
    const { doc, relate, composed } = room('storeyA', 'holder', 'wall');
    relate(CONTAINED, 'storeyA', 'wall');
    collab.setChild(doc, 'holder', 'relation1', 'relation1');
    collab.removeChild(doc, 'holder', 'relation1');
    assert.deepEqual(composed(), { storeyA: [], holder: [], wall: [] });
  });

  it('does not place an element by a relationship that is deleted', () => {
    const { doc, relate, composed } = room('storeyA', 'wall');
    relate(CONTAINED, 'storeyA', 'wall');
    collab.setAttribute(doc, 'relation1', 'ifclite::deleted', true);
    assert.deepEqual(composed(), { storeyA: [], wall: [] });
  });

  it('neither places nor builds on a deleted element that had children', () => {
    const { doc, relate, composed } = room('storeyA', 'assembly', 'part', 'free');
    collab.setChild(doc, 'assembly', 'part', 'part');
    collab.removeChild(doc, 'assembly', 'part');
    collab.deleteEntity(doc, 'assembly');
    const nodes = collab.snapshotToIfcx(doc).data.filter(({ path }) => path === 'assembly');
    assert.equal(nodes[0]?.attributes?.['ifclite::deleted'], true, 'the snapshot still names it');
    relate(CONTAINED, 'storeyA', 'assembly');
    relate(AGGREGATES, 'assembly', 'free');
    assert.equal(collab.readableSnapshot(collab.snapshotToIfcx(doc)).data.filter(({ path }) => path === 'storeyA').length, 1, 'no edge is added');
    assert.deepEqual(composed(), { storeyA: [], free: [] });
  });

  it('does not build on a part of a deleted element, which is gone with it', () => {
    for (const placed of [false, true]) {
      const { doc, relate, composed } = room('storeyA', 'assembly', 'part', 'free');
      collab.setChild(doc, 'assembly', 'part', 'part');
      collab.setAttribute(doc, 'assembly', 'ifclite::deleted', true);
      if (placed) relate(CONTAINED, 'storeyA', 'part');
      relate(AGGREGATES, 'part', 'free');
      assert.deepEqual(composed(), { storeyA: [], free: [] });
    }
  });

  it('keeps what an element held that comes back into the tree, and places what is below that', () => {
    const { doc, relate, composed } = room('storeyA', 'assembly', 'old', 'new', 'plate');
    collab.setChild(doc, 'storeyA', 'assembly', 'assembly');
    collab.setChild(doc, 'assembly', 'new', 'old');
    collab.removeChild(doc, 'storeyA', 'assembly');
    relate(AGGREGATES, 'old', 'plate');
    relate(AGGREGATES, 'assembly', 'new');
    relate(CONTAINED, 'storeyA', 'assembly');
    assert.deepEqual(composed(), { storeyA: ['assembly'], assembly: ['old', 'new'], old: ['plate'], new: [], plate: [] });
  });

  it('does not bring an element back below one it holds itself', () => {
    const { doc, relate, composed } = room('storeyA', 'assembly', 'part');
    collab.setChild(doc, 'storeyA', 'assembly', 'assembly');
    collab.setChild(doc, 'storeyA', 'part', 'part');
    collab.setChild(doc, 'assembly', 'part', 'part');
    collab.removeChild(doc, 'storeyA', 'assembly');
    relate(AGGREGATES, 'part', 'assembly');
    assert.deepEqual(composed(), { storeyA: ['part'], part: [] });
  });

  it('starts from the project, whatever the order of the records', () => {
    const { relate, composed } = room('project', 'storeyA', 'loose', 'space');
    relate(AGGREGATES, 'loose', 'space');
    relate(AGGREGATES, 'storeyA', 'space');
    relate(AGGREGATES, 'project', 'storeyA');
    assert.deepEqual(composed(), { project: ['storeyA'], storeyA: ['space'], space: [], loose: [] });
  });

  it('never makes a loop of records that name each other', () => {
    const { relate, composed } = room('a', 'b');
    relate(AGGREGATES, 'a', 'b', 'a');
    relate(AGGREGATES, 'b', 'a');
    assert.deepEqual(composed(), { a: ['b'], b: [] });
  });

  it('ends where the room already holds a loop', { timeout: 5_000 }, () => {
    const { doc, relate } = room('a', 'b', 'new', 'part');
    collab.setChild(doc, 'a', 'b', 'b');
    collab.setChild(doc, 'b', 'a', 'a');
    collab.setChild(doc, 'new', 'part', 'part');
    relate(AGGREGATES, 'a', 'new');
    assert.deepEqual(collab.readableSnapshot(collab.snapshotToIfcx(doc)).data.at(-1), { path: 'a', children: { new: 'new' } });
  });
});

describe('an element added to a shared room is in its storey for everyone (#14699)', () => {
  it('a wall', async () => {
    const room = await sharedRoom();
    const wall = room.path(room.adapter.addWall(MODEL, UPPER, { ...line, Name: 'Added wall' }).expressId);
    for (const { who, model, store, notices } of await room.others()) {
      const storey = localIdOf(model, room.path(UPPER)), id = localIdOf(model, wall);
      assert.equal(store.spatialHierarchy?.elementToStorey.get(id), storey, who);
      assert.deepEqual(store.spatialHierarchy?.byStorey.get(storey), [id], who);
      assert.equal(download(store).get('Added wall'), 'Level 1', who);
      assert.equal(download(store).get('File wall'), 'Level 0', who);
      assert.deepEqual(notices, [], who);
    }
  });

  it('a room, which belongs to the storey itself', async () => {
    const room = await sharedRoom();
    const space = room.path(room.adapter.addSpace(MODEL, LOWER, { Position: [0, 0, 0], Width: 4, Depth: 3, Height: 3, Name: 'Added room' }).expressId);
    for (const { who, model, store } of await room.others()) {
      const storey = localIdOf(model, room.path(LOWER)), id = localIdOf(model, space);
      assert.equal(store.spatialHierarchy?.elementToStorey.get(id), storey, who);
      assert.ok(store.spatialHierarchy?.bySpace.has(id), who);
      assert.equal(download(store).get('Added room'), 'Level 0', who);
    }
  });

  it('a roof and its slabs', async () => {
    const room = await sharedRoom();
    room.adapter.addRoof(MODEL, UPPER, {
      Position: [0, 0, 0], Width: 10, Depth: 8, Thickness: 0.25, EdgeSlopes: Array(4).fill(Math.PI / 6), Name: 'Added roof',
    });
    const slabs = [...useViewerStore.getState().mutationViews.get(MODEL)!.getNewEntitiesOfType('IfcSlab')]
      .map((slab) => slab.attributes[2] as string);
    assert.equal(slabs.length, 4);
    for (const { who, store } of await room.others()) {
      const file = download(store);
      assert.equal(file.get('Added roof'), 'Level 1', who);
      // A model built from IFCX lists the parts of an element with the storey, not with the element.
      for (const slab of slabs) assert.equal(file.get(slab), 'Level 1', `${who}: ${slab}`);
    }
  });

  it('a port nested in an element of the file (#14791)', async () => {
    const room = await sharedRoom({ wallIn: UPPER });
    const port = room.adapter.addEntity(MODEL, { type: 'IfcDistributionPort', attributes: ['0port000000000000000000', null, 'Added port', null, null, null, null, null] }).expressId;
    room.adapter.addEntity(MODEL, { type: 'IfcRelNests', attributes: ['0nest000000000000000000', null, null, null, `#${FILE_WALL}`, [`#${port}`]] });
    const composed = composeIfcx(collab.readableSnapshot(collab.snapshotToIfcx(room.doc)));
    assert.deepEqual([...composed.get(room.path(FILE_WALL))!.children.values()].map(({ path }) => path), [room.path(port)]);
    for (const { who, model, store } of await room.others()) {
      assert.equal(store.spatialHierarchy?.elementToStorey.get(localIdOf(model, room.path(port))), localIdOf(model, room.path(UPPER)), who);
      assert.ok(download(store).has('Added port'), who);
    }
  });

  it('a wall that is removed again leaves nothing behind, and the file\'s own wall stays', async () => {
    const room = await sharedRoom();
    const ref = room.adapter.addWall(MODEL, LOWER, { ...line, Name: 'Added wall' });
    room.adapter.removeEntity(ref);
    for (const { who, model, store } of await room.others()) {
      const storey = localIdOf(model, room.path(LOWER));
      assert.deepEqual(store.spatialHierarchy?.byStorey.get(storey), [localIdOf(model, room.path(FILE_WALL))], who);
      assert.equal(download(store).has('Added wall'), false, who);
      assert.equal(download(store).get('File wall'), 'Level 0', who);
    }
  });

  it('a wall that is undone and redone keeps its number, and a later one gets another', async () => {
    const room = await sharedRoom(), state = () => useViewerStore.getState();
    const added = state().addWall(MODEL, UPPER, { ...line, Name: 'Added wall' });
    assert.ok('expressId' in added);
    const wall = room.path(added.expressId), idOf = (path: string) => localIdOf(room.peer(), path);
    await room.others();
    const id = idOf(wall);
    state().undo(MODEL);
    await room.others();
    assert.throws(() => idOf(wall));
    state().redo(MODEL);
    await room.others();
    assert.equal(idOf(wall), id);
    state().undo(MODEL);
    const other = room.path(room.adapter.addWall(MODEL, UPPER, { ...line, Name: 'Other wall' }).expressId);
    await room.others();
    assert.throws(() => idOf(wall));
    assert.notEqual(idOf(other), id);
  });

  it('a wall whose storey relation arrives later than the wall itself', async () => {
    const room = await sharedRoom();
    const id = room.adapter.addWall(MODEL, UPPER, { ...line, Name: 'Added wall' }).expressId, wall = room.path(id);
    const relation = room.path(useViewerStore.getState().mutationViews.get(MODEL)!.getNewEntities()
      .find((entity) => entity.type.toUpperCase() === 'IFCRELCONTAINEDINSPATIALSTRUCTURE')!.expressId);
    const sent = collab.entityToJSON(collab.getEntity(room.doc, relation)!);
    collab.deleteEntity(room.doc, relation);
    for (const { who, model, store } of await room.others()) {
      assert.equal(store.entities.getName(localIdOf(model, wall)), 'Added wall', who);
      assert.equal(store.spatialHierarchy?.elementToStorey.get(localIdOf(model, wall)), undefined, who);
    }
    collab.createEntity(room.doc, relation, { ifcClass: 'IfcRelContainedInSpatialStructure', attributes: sent.attributes });
    for (const { who, model, store } of await room.others()) {
      assert.equal(store.spatialHierarchy?.elementToStorey.get(localIdOf(model, wall)), localIdOf(model, room.path(UPPER)), who);
    }
  });

  it('a wall that is moved to another storey afterwards', async () => {
    const room = await sharedRoom();
    const id = room.adapter.addWall(MODEL, UPPER, { ...line, Name: 'Added wall' }).expressId, wall = room.path(id);
    await room.others();
    recordModellingCommit(useViewerStore, MODEL, (editor, store) => reassignElementsToStoreyInStore(store, editor, [id], UPPER, LOWER));
    for (const { who, model, store } of await room.others()) {
      assert.equal(store.spatialHierarchy?.elementToStorey.get(localIdOf(model, wall)), localIdOf(model, room.path(LOWER)), who);
      assert.deepEqual(store.spatialHierarchy?.byStorey.get(localIdOf(model, room.path(UPPER))) ?? [], [], who);
      assert.equal(download(store).get('Added wall'), 'Level 0', who);
    }
  });
});

describe('records of the file in a shared room (#14773)', () => {
  /** Every record of the room that has no GlobalId of its own, with its attributes. */
  const records = (doc: RoomDoc) => [...collab.iterEntities(doc)].map(([path, entity]) => ({ path, ...collab.entityToJSON(entity) }))
    .filter(({ meta }) => meta['ifc-lite::sourceExpressId'] !== undefined);
  const attribute = (record: { attributes: Record<string, unknown> }, name: string) => record.attributes[`bsi::ifc::prop::${name}`];

  it('refer to records that are in the room', async () => {
    const room = await sharedRoom();
    room.adapter.addWall(MODEL, UPPER, { ...line, Name: 'Added wall' });
    const found = records(room.doc), byId = new Map(found.map((record) => [record.meta['ifc-lite::sourceExpressId'], record]));
    const to = (id: number) => ({ 'ifc-lite::entityPath': byId.get(id)?.path });
    assert.deepEqual([...byId.keys()].sort(), [20, 5, 6, 7].sort());
    assert.deepEqual(attribute(byId.get(20)!, 'RelativePlacement'), to(6));
    assert.deepEqual(attribute(byId.get(7)!, 'WorldCoordinateSystem'), to(6));
    assert.deepEqual(attribute(byId.get(6)!, 'Location'), to(5));
    assert.deepEqual(attribute(byId.get(5)!, 'Coordinates'), [0, 0, 0]);
    for (const { who, notices } of await room.others()) assert.deepEqual(notices, [], who);
  });

  it('leave out what refers to a record that is not there', async () => {
    const room = await sharedRoom({ edit: (text) => text.replace('#6=IFCAXIS2PLACEMENT3D(#5,$,$)', '#6=IFCAXIS2PLACEMENT3D(#5,#9999,$)') });
    room.adapter.addWall(MODEL, UPPER, { ...line, Name: 'Added wall' });
    const axes = records(room.doc).find(({ meta }) => meta['ifc-lite::sourceExpressId'] === 6)!;
    assert.ok(attribute(axes, 'Location'));
    assert.equal(attribute(axes, 'Axis'), undefined);
  });

  it('are not followed without end', async () => {
    // A chain of placements longer than an edit should bring along.
    const chain = Array.from({ length: 2_500 }, (_, i) => `#${1000 + i}=IFCLOCALPLACEMENT(${i === 2_499 ? '$' : `#${1001 + i}`},#6);`).join('\n');
    const room = await sharedRoom({ edit: (text) => text.replace('#20=IFCLOCALPLACEMENT($,#6);', `#20=IFCLOCALPLACEMENT(#1000,#6);\n${chain}`) });
    room.adapter.addWall(MODEL, UPPER, { ...line, Name: 'Added wall' });
    const found = records(room.doc), paths = new Set(found.map(({ path }) => path));
    assert.ok(found.length <= 2_100, `${found.length} records`);
    const targets = found.map((record) => attribute(record, 'PlacementRelTo') as { 'ifc-lite::entityPath'?: string } | null | undefined);
    assert.deepEqual(targets.filter((target) => target && !paths.has(target['ifc-lite::entityPath'] ?? '')), []);
  });

  it('come back with their name when a delete from before the share is undone', async () => {
    const room = await sharedRoom();
    useViewerStore.getState().removeEntity(MODEL, FILE_WALL);
    useViewerStore.getState().undo(MODEL);
    for (const { who, model, store } of await room.others()) {
      assert.equal(store.entities.getName(localIdOf(model, room.path(FILE_WALL))), 'File wall', who);
      assert.equal(download(store).get('File wall'), 'Level 0', who);
    }
    const { attributes } = collab.entityToJSON(collab.getEntity(room.doc, room.path(FILE_WALL))!);
    assert.deepEqual(attributes['bsi::ifc::class'], { code: 'IfcWall', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall' });
    assert.equal(attribute({ attributes }, 'ObjectPlacement'), undefined, 'no number of this model');
  });
});
