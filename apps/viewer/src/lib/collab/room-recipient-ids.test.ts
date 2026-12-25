/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14699, #14792: the model of a person in a shared room is rebuilt after each change by someone else. What they
 * selected and hid, and the shapes on screen, are held by number, so an element keeps its number through every rebuild.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { registerOverlayCapacity } from '@/store/overlay-capacity.js';
import { geomApi, joiner, type RoomDoc } from '@/test/collab-room-harness.js';
import { entityForPath, pathForEntity, registerEntityPath, unregisterEntityPath } from './entity-paths.js';
import { createRemoteOverlayEntity, deleteRemoteOverlayEntity } from './remote-entity-create.js';
import { encodeMesh } from './mesh-codec.js';

const mesh = (x: number, expressId = 0): MeshData => ({
  expressId, ifcType: 'IfcWall', positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 0, 1]),
  normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
});

/** A room of `files`, each a storey with the named elements under it, and one person in it. */
async function room(files: Record<string, string[]>, options: Parameters<typeof joiner>[3] = {}) {
  const doc: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  const slots = Object.keys(files).map((name, order) => collab.createModelSlot(doc, collab.modelSlotId(order), { name, order }));
  const pathOf = (file: string, name: string) => `${slots[Object.keys(files).indexOf(file)].pathPrefix}/${name}`;
  const create = (path: string, ifcClass: string) => collab.createEntity(doc, path, { ifcClass, attributes: {
    'bsi::ifc::class': { code: ifcClass }, 'bsi::ifc::prop::Name': path.slice(path.lastIndexOf('/') + 1),
  } });
  for (const [file, names] of Object.entries(files)) {
    create(pathOf(file, 'project'), 'IfcProject'); create(pathOf(file, 'storey'), 'IfcBuildingStorey');
    collab.setChild(doc, pathOf(file, 'project'), 'storey', pathOf(file, 'storey'));
    for (const name of names) create(pathOf(file, name), 'IfcWall');
  }
  const person = joiner(doc, blobs, 'ids', options);
  const views = new WeakMap<object, MutablePropertyView>();
  const newView = (store: IfcDataStore) => { const view = new MutablePropertyView(store.properties, 'ids'); views.set(store, view); return view; };
  const model = (file: string) => [...person.store.get().models.values()][Object.keys(files).indexOf(file)];
  return {
    doc, blobs, person, pathOf, create, model,
    /** Add an element in the viewer: it gets its number there, and its path in the room. */
    add(file: string, name: string): number {
      const store = model(file).ifcDataStore!, path = pathOf(file, name);
      const { expressId } = new StoreEditor(store, views.get(store) ?? newView(store)).addEntity('IfcWall', [name]);
      registerEntityPath(store, expressId, path);
      create(path, 'IfcWall');
      return expressId;
    },
    rebuild: () => person.reconstructor.reconstruct(),
    async shape(path: string, x: number, expressId?: number) {
      const { hash } = await blobs.put(encodeMesh(mesh(x, expressId)));
      if (!geomApi.getGeometry(doc, hash)) geomApi.createGeometry(doc, hash, { type: 'mesh', blobHash: hash } as never);
      geomApi.setGeometryRef(doc, path, { geomIds: [hash] });
      return hash;
    },
    /** What the number an element had stands for now. */
    nameOf: (file: string, id: number) => model(file).ifcDataStore!.entities.getName(id),
    idOf: (file: string, name: string) => {
      const { expressId, count, getName } = model(file).ifcDataStore!.entities;
      return Array.from(expressId.subarray(0, count)).find((id) => getName(id) === name);
    },
    /** Each shape on screen: whose it is, and where it starts. */
    shapes: (file: string) => (model(file).geometryResult?.meshes ?? [])
      .map((m) => [pathForEntity(model(file).ifcDataStore!, m.expressId - (model(file).idOffset ?? 0)), m.positions[0]]),
  };
}

describe('the numbers of a recipient\'s elements (#14699)', () => {
  it('stay when an element before them is deleted, and the freed number is never given out again', async () => {
    const r = await room({ f: ['x', 'wall', 'slab'] });
    for (const name of ['wall', 'slab', 'x']) collab.setChild(r.doc, r.pathOf('f', 'storey'), name, r.pathOf('f', name));
    await r.rebuild();
    const before = Object.fromEntries(['x', 'wall', 'slab', 'storey'].map((name) => [name, r.idOf('f', name)!]));
    collab.deleteEntity(r.doc, r.pathOf('f', 'x'));
    r.create(r.pathOf('f', 'late'), 'IfcWall');
    await r.rebuild();
    for (const name of ['wall', 'slab', 'storey']) assert.equal(r.idOf('f', name), before[name], name);
    assert.equal(r.nameOf('f', before.x), '');
    assert.ok(!Object.values(before).includes(r.idOf('f', 'late')!));
    r.create(r.pathOf('f', 'x'), 'IfcWall');
    await r.rebuild();
    assert.equal(r.idOf('f', 'x'), before.x, 'undone, it is the same element again');
  });

  it('are the ones an element had before the rebuild, unless a deleted one had the number first', async () => {
    const r = await room({ f: ['wall', 'last'] });
    await r.rebuild();
    const last = r.idOf('f', 'last')!, highest = Math.max(...['project', 'storey', 'wall', 'last'].map((name) => r.idOf('f', name)!));
    const mine = r.pathOf('f', 'mine'), next = r.pathOf('f', 'next');
    r.create(mine, 'IfcWall');
    registerEntityPath(r.model('f').ifcDataStore!, highest + 5, mine);
    collab.deleteEntity(r.doc, r.pathOf('f', 'last'));
    await r.rebuild();
    assert.equal(r.idOf('f', 'mine'), highest + 5);
    r.create(next, 'IfcWall');
    registerEntityPath(r.model('f').ifcDataStore!, last, next);
    await r.rebuild();
    assert.equal(r.idOf('f', 'next'), highest + 6);
  });

  it('stay for materials when an element is added', async () => {
    const r = await room({ f: ['wall'] });
    const material = r.pathOf('f', 'concrete');
    collab.createEntity(r.doc, material, { attributes: { 'bsi::ifc::material': { code: 'CONCRETE' } } });
    collab.setInherit(r.doc, r.pathOf('f', 'wall'), 'material', material);
    await r.rebuild();
    const id = r.idOf('f', 'CONCRETE');
    assert.ok(id);
    r.create(r.pathOf('f', 'late'), 'IfcWall');
    await r.rebuild();
    assert.equal(r.idOf('f', 'CONCRETE'), id);
  });

  it('are kept for elements added while a rebuild is running', async () => {
    let during = () => {};
    const r = await room({ f: ['wall'] }, { beforeParse: async () => { during(); during = () => {}; } });
    await r.rebuild();
    // Someone else's element, for which the viewer has no number yet, wants the next one as well.
    r.create(r.pathOf('f', 'theirs'), 'IfcWall');
    let a = 0, b = 0;
    during = () => { a = r.add('f', 'a'); b = r.add('f', 'b'); collab.setChild(r.doc, r.pathOf('f', 'storey'), 'b', r.pathOf('f', 'b')); };
    await r.rebuild();
    await r.rebuild();
    assert.deepEqual([r.idOf('f', 'a'), r.idOf('f', 'b')], [a, b]);
    assert.ok(![a, b].includes(r.idOf('f', 'theirs')!));
  });

  it('are kept for an element added after the last one was deleted, and are new ones', async () => {
    const r = await room({ f: ['wall'] });
    await r.rebuild();
    const first = r.add('f', 'first');
    await r.rebuild();
    assert.equal(r.idOf('f', 'first'), first);
    collab.deleteEntity(r.doc, r.pathOf('f', 'first'));
    await r.rebuild();
    const second = r.add('f', 'second');
    assert.notEqual(second, first);
    await r.rebuild();
    assert.equal(r.idOf('f', 'second'), second);
  });

  it('are the ones a restored element has on screen', async () => {
    const r = await room({ f: ['wall', 'x'] });
    await r.rebuild();
    const before = r.idOf('f', 'x');
    collab.deleteEntity(r.doc, r.pathOf('f', 'x'));
    await r.rebuild();
    const restored = r.add('f', 'x');
    assert.notEqual(restored, before);
    await r.rebuild();
    assert.equal(r.idOf('f', 'x'), restored);
  });

  it('end a rebuild during which an element was deleted and made again', { timeout: 20_000 }, async () => {
    let during = () => {}, parses = 0;
    const r = await room({ f: ['wall', 'x'] }, { beforeParse: async () => {
      if (++parses > 12) throw new Error('rebuilds without end');
      during(); during = () => {};
    } });
    await r.rebuild();
    const first = r.idOf('f', 'x')!;
    let again = 0;
    during = () => {
      collab.deleteEntity(r.doc, r.pathOf('f', 'x'));
      unregisterEntityPath(r.model('f').ifcDataStore!, first);
      again = r.add('f', 'x');
    };
    await r.rebuild();
    assert.notEqual(again, first);
    assert.equal(r.idOf('f', 'x'), again);
    r.create(r.pathOf('f', 'next'), 'IfcWall');
    await r.rebuild();
    assert.ok(![first, again].includes(r.idOf('f', 'next')!));
  });

  it('go back to an earlier one with the element, and the later one stays taken', { timeout: 20_000 }, async () => {
    let parses = 0;
    const r = await room({ f: ['wall', 'x'] }, { beforeParse: async () => { if (++parses > 12) throw new Error('rebuilds without end'); } });
    await r.rebuild();
    const first = r.idOf('f', 'x')!, path = r.pathOf('f', 'x');
    const show = (id: number, before: number) => { const store = r.model('f').ifcDataStore!; unregisterEntityPath(store, before); registerEntityPath(store, id, path); };
    show(first + 5, first);
    await r.rebuild();
    assert.equal(r.idOf('f', 'x'), first + 5);
    // An undo puts the element back on screen with the number it had at first.
    show(first, first + 5);
    r.create(r.pathOf('f', 'next'), 'IfcWall');
    await r.rebuild();
    assert.equal(r.idOf('f', 'x'), first);
    assert.equal(r.idOf('f', 'next'), first + 6);
  });

  it('are new ones although an element was made and deleted by someone else since the last rebuild', async () => {
    const r = await room({ f: ['wall'] });
    await r.rebuild();
    const store = r.model('f').ifcDataStore!, path = r.pathOf('f', 'brief');
    const view = new MutablePropertyView(store.properties, 'ids');
    r.person.store.get().mutationViews.set(r.model('f').id, view);
    r.create(path, 'IfcWall');
    assert.ok(createRemoteOverlayEntity(store, view, path, 'IfcWall', {}));
    const brief = entityForPath(store, path)!;
    collab.deleteEntity(r.doc, path);
    assert.ok(deleteRemoteOverlayEntity(store, view, brief));
    assert.equal(entityForPath(store, path), null);
    r.create(r.pathOf('f', 'next'), 'IfcWall');
    await r.rebuild();
    assert.notEqual(r.idOf('f', 'next'), brief);
  });

  it('return with an element that was made and deleted before a rebuild and is undone after it', async () => {
    const r = await room({ f: ['wall'] }), path = r.pathOf('f', 'brief');
    await r.rebuild();
    const store = r.model('f').ifcDataStore!, view = new MutablePropertyView(store.properties, 'ids');
    r.person.store.get().mutationViews.set(r.model('f').id, view);
    r.create(path, 'IfcWall');
    assert.ok(createRemoteOverlayEntity(store, view, path, 'IfcWall', {}));
    const brief = entityForPath(store, path)!;
    collab.deleteEntity(r.doc, path);
    assert.ok(deleteRemoteOverlayEntity(store, view, brief));
    await r.rebuild();
    r.create(path, 'IfcWall');
    registerEntityPath(r.model('f').ifcDataStore!, brief, path);
    for (let count = 0; count < 2; count++) {
      await r.rebuild();
      assert.equal(r.idOf('f', 'brief'), brief);
    }
  });

  it('never reach those of the next model when an element is added on screen, by anyone', async (t) => {
    const r = await room({ a: ['wall'], b: ['other'] });
    await r.rebuild();
    const span = r.model('b').idOffset! - r.model('a').idOffset!, last = r.pathOf('a', 'last');
    r.create(last, 'IfcWall');
    registerEntityPath(r.model('a').ifcDataStore!, span - 2, last);
    await r.rebuild();
    const store = r.model('a').ifcDataStore!, view = new MutablePropertyView(store.properties, 'ids'), said: string[] = [];
    r.person.store.get().mutationViews.set(r.model('a').id, view);
    // As the viewer's own store does it when it is made.
    t.after(registerOverlayCapacity({ getState: r.person.store.get, setState: () => {}, subscribe: () => () => {} } as never));
    assert.equal(new StoreEditor(store, view).addEntity('IfcWall', []).expressId, span - 1, 'the last one is given');
    assert.throws(() => new StoreEditor(store, view).addEntity('IfcWall', []), /not have enough safe entity IDs/);
    assert.throws(() => new StoreEditor(store, view).runAtomic((draft) => draft.addEntity('IfcWall', [])), /not have enough safe entity IDs/);
    assert.equal(createRemoteOverlayEntity(store, view, r.pathOf('a', 'theirs'), 'IfcWall', {}, (reason) => said.push(reason)), null);
    assert.match(said.join(), /no more new elements.*Leave the room and join it again/);
    assert.equal(view.getNewEntities().length, 1);
  });

  it('never reach those of the next model: the rebuild is refused, with a message, once', async () => {
    const r = await room({ a: ['wall'], b: ['other'] });
    await r.rebuild();
    const [a, b] = [r.model('a'), r.model('b')], room1 = b.idOffset! - a.idOffset!;
    const last = r.pathOf('a', 'last'), beyond = r.pathOf('a', 'beyond');
    r.create(last, 'IfcWall');
    registerEntityPath(a.ifcDataStore!, room1 - 1, last);
    await r.rebuild();
    assert.equal(r.idOf('a', 'last'), room1 - 1, 'the last number of its own is still given');
    assert.deepEqual(r.person.notices, []);
    r.create(beyond, 'IfcWall'); r.create(r.pathOf('b', 'late'), 'IfcWall');
    await r.rebuild();
    await r.rebuild();
    assert.equal(r.idOf('a', 'beyond'), undefined);
    assert.ok(r.idOf('a', 'last'), 'what was on screen stays');
    assert.ok(r.idOf('b', 'late'), 'the other model goes on');
    assert.equal(r.person.notices.length, 1);
    assert.match(r.person.notices[0], /Leave the room and join it again/);
  });

  it('stay as they are, with a message, once, when a change by someone else cannot be read', { timeout: 20_000 }, async (t) => {
    t.mock.method(console, 'error', () => {});
    let failing = false, parses = 0;
    const r = await room({ f: ['wall'] }, { beforeParse: async () => { parses++; if (failing) throw new RangeError('IFCX path resolution work limit exceeded'); } });
    await r.rebuild();
    r.person.reconstructor.attachLive();
    t.after(() => r.person.reconstructor.teardown());
    /** Add an element for someone else, and wait. It gives up in the end, or a failure would keep the process alive. */
    const add = async (name: string, done: () => boolean) => {
      r.create(r.pathOf('f', name), 'IfcWall');
      for (const end = Date.now() + 20_000; !done();) {
        assert.ok(Date.now() < end, `the change with ${name} was not followed`);
        await new Promise((next) => setTimeout(next, 20));
      }
    };
    /** Its rebuild fails: another parse has begun, and what follows the refused parse has run. */
    const fails = async (name: string) => {
      const before = parses;
      await add(name, () => parses > before);
      await new Promise((next) => setTimeout(next, 50));
    };
    failing = true;
    await fails('a');
    await fails('b');
    assert.ok(r.idOf('f', 'wall'));
    assert.equal(r.person.notices.length, 1);
    assert.match(r.person.notices[0], /latest changes in this room could not be shown.*work limit exceeded/);
    failing = false;
    await add('c', () => r.idOf('f', 'c') !== undefined);
    for (const name of ['a', 'b']) assert.ok(r.idOf('f', name), `${name} is there once it can be read`);
    failing = true;
    await add('d', () => r.person.notices.length > 1);
    assert.equal(r.person.notices.length, 2, 'told again after a rebuild that worked');
  });
});

describe('the shapes of a recipient\'s elements (#14699)', () => {
  it('leave with an element that is no longer in the model', async () => {
    const r = await room({ f: ['wall', 'slab'] });
    const [storey, wall] = ['storey', 'wall'].map((name) => r.pathOf('f', name));
    collab.setChild(r.doc, storey, 'wall', wall);
    await r.rebuild();
    // The blob holds the number the wall had for the person who sent it, which is another element's here.
    await r.shape(wall, 5, r.idOf('f', 'slab'));
    await r.rebuild();
    assert.deepEqual(r.shapes('f'), [[wall, 5]]);
    collab.removeChild(r.doc, storey, 'wall');
    await r.rebuild();
    assert.equal(r.idOf('f', 'wall'), undefined);
    assert.deepEqual(r.shapes('f'), []);
  });

  it('follow a record whose content is replaced', async () => {
    const r = await room({ f: ['wall', 'slab'] });
    const [wall, slab] = ['wall', 'slab'].map((name) => r.pathOf('f', name));
    const record = await r.shape(wall, 1);
    const other = await r.shape(slab, 2);
    await r.rebuild();
    collab.setGeometryBlobHash(r.doc, record, other);
    await r.rebuild();
    assert.deepEqual(r.shapes('f').sort(), [[slab, 2], [wall, 2]]);
  });

  it('are fetched again when one was missing and another file gets a shape', async () => {
    const r = await room({ a: ['wall'], b: ['wall'] });
    const bytes = encodeMesh(mesh(4)), { hash } = await new collab.MemoryBlobStore().put(bytes);
    geomApi.createGeometry(r.doc, hash, { type: 'mesh', blobHash: hash } as never);
    geomApi.setGeometryRef(r.doc, r.pathOf('a', 'wall'), { geomIds: [hash] });
    await r.rebuild();
    assert.deepEqual(r.shapes('a'), []);
    await r.blobs.put(bytes);
    geomApi.setGeometryRef(r.doc, r.pathOf('b', 'wall'), { geomIds: [hash] });
    await r.rebuild();
    assert.deepEqual([r.shapes('a'), r.shapes('b')], [[[r.pathOf('a', 'wall'), 4]], [[r.pathOf('b', 'wall'), 4]]]);
  });

  it('are moved to their place although a later file cannot be read', async () => {
    const moved: string[] = [];
    const r = await room({ a: ['wall'], b: ['wall'] }, {
      beforeParse: async (call) => { if (call === 2) throw new Error('unreadable'); },
      reconcile: (_model, store, id) => { moved.push(pathForEntity(store, id)!); },
    });
    const wall = r.pathOf('a', 'wall');
    await r.shape(wall, 1);
    collab.setPlacementBaseline(r.doc, wall, { location: [0, 0, 0] });
    collab.setEntityPlacement(r.doc, wall, { location: [3, 0, 0] });
    await r.rebuild().catch((error: Error) => assert.equal(error.message, 'unreadable'));
    assert.deepEqual(moved, [wall]);
  });

  it('stay with their element when one without a shape leaves the tree and comes back', async () => {
    const r = await room({ f: ['x', 'wall'] });
    const [storey, x, wall] = ['storey', 'x', 'wall'].map((name) => r.pathOf('f', name));
    collab.setChild(r.doc, storey, x, x);
    await r.shape(wall, 5);
    await r.rebuild();
    collab.removeChild(r.doc, storey, x);
    await r.rebuild();
    assert.deepEqual(r.shapes('f'), [[wall, 5]]);
    collab.createEntity(r.doc, r.pathOf('f', 'relation'), { ifcClass: 'IfcRelContainedInSpatialStructure', attributes: {
      'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' },
      'bsi::ifc::prop::RelatingStructure': { 'ifc-lite::entityPath': storey }, 'bsi::ifc::prop::RelatedElements': [{ 'ifc-lite::entityPath': x }],
    } });
    await r.rebuild();
    assert.deepEqual(r.shapes('f'), [[wall, 5]]);
  });

  it('come back when a shape is changed and changed back', async () => {
    const r = await room({ f: ['wall'] });
    const wall = r.pathOf('f', 'wall');
    await r.shape(wall, 1);
    await r.rebuild();
    for (const x of [2, 1]) { await r.shape(wall, x); await r.rebuild(); assert.deepEqual(r.shapes('f'), [[wall, x]]); }
    await r.shape(wall, 2);
    await r.rebuild();
    assert.deepEqual(r.shapes('f'), [[wall, 2]]);
  });

  it('are kept decoded only while a file of the room shows them', async (t) => {
    const r = await room({ a: ['wall'], b: ['wall'] }), fetched: string[] = [], get = r.blobs.get.bind(r.blobs);
    t.mock.method(r.blobs, 'get', (hash: string) => { fetched.push(hash); return get(hash); });
    const [a, b] = ['a', 'b'].map((file) => r.pathOf(file, 'wall'));
    const first = await r.shape(a, 1);
    await r.shape(b, 1);
    await r.rebuild();
    assert.deepEqual([...new Set(fetched)], [first]);
    fetched.length = 0;
    // Still in the other file: not fetched again when it comes back.
    const second = await r.shape(a, 2);
    await r.rebuild();
    await r.shape(a, 1);
    await r.rebuild();
    assert.deepEqual(fetched, [second]);
    // The second one was in no file any more, so it was not kept.
    await r.shape(a, 2);
    await r.rebuild();
    assert.deepEqual(fetched, [second, second]);
  });

  it('are left alone in one file when another file changes', async () => {
    const r = await room({ a: ['x', 'wall'], b: ['wall'] });
    await r.shape(r.pathOf('a', 'wall'), 1);
    await r.shape(r.pathOf('b', 'wall'), 9);
    await r.rebuild();
    const before = r.model('b').geometryResult;
    assert.equal(before?.meshes.length, 1);
    collab.deleteEntity(r.doc, r.pathOf('a', 'x'));
    await r.shape(r.pathOf('a', 'wall'), 3);
    await r.rebuild();
    assert.deepEqual(r.shapes('a'), [[r.pathOf('a', 'wall'), 3]]);
    assert.equal(r.model('b').geometryResult, before);
  });
});
