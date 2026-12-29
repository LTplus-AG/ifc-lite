/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Child edges changed by edits rather than by layers (#14465): undone, made by
 * two users at once, or followed by a deletion. A child leaves the model only
 * when a removal took it; every other child whose edge is gone is a root.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { composeIfcx, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import { AutomergeHistorySidecar } from '../src/branch/history-automerge.js';
import { MemoryHistorySidecar } from '../src/branch/history.js';
import { createEntity, deleteEntity, getAttribute, moveEntity, promoteEntityType, removeChild, setAttribute, setChild } from '../src/doc/entity.js';
import { createCollabDoc, ENTITY_KEY, entitiesMap, LOCAL_ORIGIN } from '../src/doc/schema.js';
import { seedFromIfcx } from '../src/snapshot/from-ifcx.js';
import { extractMinimalLayer } from '../src/snapshot/minimal-layer.js';
import { snapshotToIfcx } from '../src/snapshot/to-ifcx.js';
import { createUndoManager } from '../src/undo.js';

type Model = Record<string, Record<string, string>>;

const file = (data: IfcxNode[]): IfcxFile => ({
  header: { id: 'edits', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test', timestamp: '2026-01-01T00:00:00Z' },
  imports: [], schemas: {}, data,
});

const compose = (...data: IfcxNode[][]): Model => Object.fromEntries([...composeIfcx(file(data.flat()))]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([path, n]) => [path, Object.fromEntries([...n.children].map(([name, c]) => [name, c.path] as const).sort())]));

const model = (doc: Y.Doc): Model => compose(snapshotToIfcx(doc).data);

const PATHS = ['a', 'b', 'c', 'd', 'e'];

function rooms(edges: Record<string, Record<string, string>> = {}): Y.Doc {
  const doc = createCollabDoc();
  seedFromIfcx(doc, file(PATHS.map(path => (
    { path, attributes: { 'bsi::ifc::class': { code: 'IfcSpace' } }, ...(edges[path] ? { children: edges[path] } : {}) }))));
  return doc;
}

const childrenOf = (doc: Y.Doc, path: string) => entitiesMap(doc).get(path)?.get(ENTITY_KEY.CHILDREN) as Y.Map<string>;

function copyOf(doc: Y.Doc): Y.Doc {
  const copy = createCollabDoc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
}

function random(seed: number): (below: number) => number {
  let state = seed + 1;
  return below => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

interface Edit { does: 'set' | 'remove' | 'delete'; path: string; name: string; child: string }

/** An edit; a child comes after its parent, so there are no cycles. */
function randomEdit(next: (below: number) => number, kinds: ReadonlyArray<Edit['does']>): Edit {
  const parent = next(4);
  return { does: kinds[next(kinds.length)], path: PATHS[parent], name: `x${next(2)}`, child: PATHS[parent + 1 + next(4 - parent)] };
}

/** Make the edit if it can be made. An entity is deleted once nothing holds it. */
function make(doc: Y.Doc, { does, path, name, child }: Edit): boolean {
  const entities = entitiesMap(doc);
  if (!entities.has(path) || (does === 'set' && !entities.has(child))) return false;
  if (does === 'delete' && [...entities.keys()].some(holder => [...childrenOf(doc, holder).values()].includes(path))) return false;
  doc.transact(() => {
    if (does === 'set') setChild(doc, path, name, child);
    else if (does === 'remove') removeChild(doc, path, name);
    else deleteEntity(doc, path);
  }, LOCAL_ORIGIN);
  return true;
}

/** The edit as a layer over `doc`. The children of a deleted entity stay: they are displaced first. */
function asLayer(doc: Y.Doc, { does, path, name, child }: Edit): IfcxNode[] {
  if (does !== 'delete') return [{ path, children: { [name]: does === 'set' ? child : null } }];
  const held = [...(entitiesMap(doc).has(path) ? childrenOf(doc, path).keys() : [])];
  return [
    { path, children: Object.fromEntries(held.map(role => [role, path])) },
    { path, children: Object.fromEntries(held.map(role => [role, null])), attributes: { 'ifclite::deleted': true } },
  ];
}

const ALL: ReadonlyArray<Edit['does']> = ['set', 'set', 'set', 'remove', 'remove', 'delete'];

describe('undo', () => {
  it('of a removal and of the edge before it leaves the child where it was: a root', () => {
    const doc = rooms();
    const undo = createUndoManager(doc, { captureTimeout: 0 });
    doc.transact(() => setChild(doc, 'a', 'x', 'd'), LOCAL_ORIGIN);
    doc.transact(() => removeChild(doc, 'a', 'x'), LOCAL_ORIGIN);
    expect(Object.keys(model(doc))).toEqual(['a', 'b', 'c', 'e']);
    undo.undo();
    expect(model(doc)).toEqual({ a: { x: 'd' }, b: {}, c: {}, d: {}, e: {} });
    undo.undo();
    expect(model(doc)).toEqual({ a: {}, b: {}, c: {}, d: {}, e: {} });
    undo.redo();
    undo.redo();
    expect(Object.keys(model(doc))).toEqual(['a', 'b', 'c', 'e']);
  });

  it('gives back the model before each edit', () => {
    for (let seed = 0; seed < 200; seed++) {
      const next = random(seed);
      const doc = rooms();
      const undo = createUndoManager(doc, { captureTimeout: 0 });
      const models = [model(doc)];
      for (let i = 0; i < 7; i++) {
        const steps = undo.manager.undoStack.length;
        make(doc, randomEdit(next, ALL));
        if (undo.manager.undoStack.length > steps) models.push(model(doc));
      }
      const last = models.at(-1);
      for (const before of models.slice(0, -1).reverse()) {
        undo.undo();
        expect(model(doc), `seed ${seed}`).toEqual(before);
      }
      for (let i = 1; i < models.length; i++) undo.redo();
      expect(model(doc), `seed ${seed}`).toEqual(last);
    }
  });
});

describe('two users at once', () => {
  it('who put different children in one slot lose neither', () => {
    const a = rooms({ d: { part: 'e' } });
    const b = copyOf(a);
    setChild(a, 'a', 'x', 'c');
    setChild(b, 'a', 'x', 'd');
    sync(a, b);
    expect(model(a)).toEqual(model(b));
    expect(Object.keys(model(a))).toEqual(PATHS);
    expect(model(a).d).toEqual({ part: 'e' });
  });

  it('who move different children into one slot lose neither', () => {
    const a = rooms({ b: { x: 'c' }, d: { x: 'e' } });
    const b = copyOf(a);
    moveEntity(a, 'c', 'b', 'a', 'x');
    moveEntity(b, 'e', 'd', 'a', 'x');
    sync(a, b);
    expect(model(a)).toEqual(model(b));
    expect(Object.keys(model(a))).toEqual(PATHS);
    expect(Object.values(model(a).a)).toHaveLength(1);
  });

  it('of whom one removes a child and the other deletes its new parent keep the child', () => {
    const a = rooms({ a: { x: 'c' }, b: { y: 'c' } });
    const b = copyOf(a);
    removeChild(a, 'a', 'x');
    deleteEntity(b, 'b');
    sync(a, b);
    expect(model(a)).toEqual(model(b));
    expect(model(a)).toEqual({ a: {}, c: {}, d: {}, e: {} });
  });

  it('who change the type of one entity lose no child that only one of them had there', () => {
    // The peer with the higher id wins the new path, so try both ways round.
    for (const [first, second] of [[1, 2], [2, 1]]) {
      const a = rooms();
      const b = copyOf(a);
      a.clientID = first;
      b.clientID = second;
      setChild(a, 'a', 'x', 'd');
      for (const doc of [a, b]) promoteEntityType(doc, 'a', 'a2', 'IfcSite');
      sync(a, b);
      expect(model(a)).toEqual(model(b));
      expect(Object.keys(model(a))).toEqual(['a2', 'b', 'c', 'd', 'e']);
    }
  });

  it('of whom one has a client without notes: what that one removes is a root, as before', () => {
    const a = rooms({ a: { x: 'c', y: 'd' } });
    const old = copyOf(a);
    childrenOf(old, 'a').delete('x');
    removeChild(a, 'a', 'y');
    sync(a, old);
    expect(model(a)).toEqual({ a: {}, b: {}, c: {}, e: {} });
  });

  it('lose only children that one of them removed', () => {
    for (let seed = 0; seed < 200; seed++) {
      const next = random(seed);
      const a = rooms();
      make(a, randomEdit(next, ['set']));
      const b = copyOf(a);
      const edits = Array.from({ length: 6 }, () => randomEdit(next, seed % 2 ? ['set'] : ['set', 'remove']));
      edits.forEach((edit, i) => make(i % 2 ? a : b, edit));
      sync(a, b);
      expect(model(a), `seed ${seed}`).toEqual(model(b));
      if (edits.every(edit => edit.does === 'set')) expect(Object.keys(model(a)), `seed ${seed}`).toEqual(PATHS);
    }
  });
});

describe('edits with deletions', () => {
  it('keep a child that was moved to the parent which is deleted, also after a snapshot was read', () => {
    const doc = rooms({ a: { x: 'c' }, c: { y: 'd' } });
    moveEntity(doc, 'c', 'a', 'b', 'x');
    const read = createCollabDoc();
    seedFromIfcx(read, snapshotToIfcx(doc));
    for (const copy of [doc, read]) {
      deleteEntity(copy, 'b');
      expect(model(copy)).toEqual({ a: {}, c: { y: 'd' }, d: {}, e: {} });
    }
  });

  it('take a child away that is removed after its parent changed its type', () => {
    const doc = rooms();
    setChild(doc, 'a', 'x', 'c');
    promoteEntityType(doc, 'a', 'a2', 'IfcSite');
    expect(model(doc)).toEqual({ a2: { x: 'c' }, b: {}, c: {}, d: {}, e: {} });
    removeChild(doc, 'a2', 'x');
    expect(model(doc)).toEqual({ a2: {}, b: {}, d: {}, e: {} });
  });

  it('leave the path of a deleted parent free for a new entity, also after a snapshot was read', () => {
    const doc = rooms({ a: { x: 'c' } });
    removeChild(doc, 'a', 'x');
    deleteEntity(doc, 'a');
    const read = createCollabDoc();
    seedFromIfcx(read, snapshotToIfcx(doc));
    expect(entitiesMap(read).has('a')).toBe(false);
    expect(snapshotToIfcx(read).data).toEqual(snapshotToIfcx(doc).data);
    createEntity(read, 'a', { ifcClass: 'IfcSite', attributes: { Name: 'new' } });
    expect(getAttribute(read, 'a', 'Name')).toBe('new');
    expect(model(read)).toEqual({ a: {}, b: {}, d: {}, e: {} });
  });

  it('leave nothing of a parent in a snapshot that was deleted with its children', () => {
    const doc = createCollabDoc();
    for (const path of ['/storey', '/wall']) createEntity(doc, path, { ifcClass: 'IfcSpace' });
    setChild(doc, '/storey', 'wall', '/wall');
    for (const path of ['/wall', '/storey']) deleteEntity(doc, path);
    expect(snapshotToIfcx(doc).data).toEqual([]);
  });

  it('in a layer keep a child that a new parent had and that was removed before the baseline', () => {
    const doc = rooms({ a: { x: 'c' } });
    removeChild(doc, 'a', 'x');
    const base = snapshotToIfcx(doc).data;
    const baseline = Y.encodeStateAsUpdate(doc);
    createEntity(doc, 'new', { ifcClass: 'IfcSpace' });
    setChild(doc, 'new', 'x', 'c');
    deleteEntity(doc, 'new');
    expect(Object.keys(model(doc))).toEqual(PATHS);
    expect(compose(base, extractMinimalLayer(doc, baseline).data)).toEqual(model(doc));
  });

  it('in a layer still delete an entity with what it holds', () => {
    const doc = rooms({ a: { x: 'c' } });
    const base = snapshotToIfcx(doc).data;
    const baseline = Y.encodeStateAsUpdate(doc);
    deleteEntity(doc, 'a');
    const layer = extractMinimalLayer(doc, baseline).data;
    expect(layer).toEqual([{ path: 'a', attributes: { 'ifclite::deleted': true } }]);
    expect(compose(base, layer)).toEqual({ b: {}, d: {}, e: {} });
  });

  it('compose like the same edits as layers, wherever a snapshot is read in between', () => {
    for (let seed = 0; seed < 300; seed++) {
      const next = random(seed);
      let doc = rooms();
      let layers = [snapshotToIfcx(doc).data];
      const reread = next(8);
      for (let i = 0; i < 8; i++) {
        if (i === reread) {
          const snapshot = snapshotToIfcx(doc);
          expect(compose(snapshot.data), `seed ${seed}`).toEqual(compose(...layers));
          doc = createCollabDoc();
          seedFromIfcx(doc, snapshot);
          layers = [snapshot.data];
        }
        const edit = randomEdit(next, ALL);
        const layer = asLayer(doc, edit);
        if (make(doc, edit)) layers.push(layer);
      }
      expect(model(doc), `seed ${seed}: ${JSON.stringify(layers.slice(1))}`).toEqual(compose(...layers));
    }
  });

  it('compose like what changed since a baseline', () => {
    for (let seed = 0; seed < 300; seed++) {
      const next = random(seed);
      const doc = rooms();
      let base = snapshotToIfcx(doc).data;
      let baseline = Y.encodeStateAsUpdate(doc);
      const cut = next(6);
      for (let i = 0; i < 9; i++) {
        if (i === cut) {
          base = snapshotToIfcx(doc).data;
          baseline = Y.encodeStateAsUpdate(doc);
        }
        const edit = randomEdit(next, ALL);
        // A layer deletes an entity with what it holds, a document without.
        if (edit.does !== 'delete' || childrenOf(doc, edit.path)?.size === 0) make(doc, edit);
      }
      expect(compose(base, extractMinimalLayer(doc, baseline).data), `seed ${seed}`).toEqual(model(doc));
    }
  });

  it('are written for a large model as for a small one', () => {
    const doc = createCollabDoc();
    const count = 12_000;
    doc.transact(() => {
      createEntity(doc, 'top', { ifcClass: 'IfcSpace' });
      for (let i = 0; i < count; i++) createEntity(doc, `n${i}`, { ifcClass: 'IfcSpace' });
      for (let i = 1; i < count; i++) setChild(doc, `n${i - 1}`, 'x', `n${i}`);
      setChild(doc, 'top', 'x', 'n0');
      removeChild(doc, 'top', 'x');
      deleteEntity(doc, 'top');
    });
    const written = () => {
      const { data } = snapshotToIfcx(doc);
      return { top: data.filter(n => n.path === 'top').map(n => n.children), others: data.filter(n => n.path !== 'top').length };
    };
    expect(written()).toEqual({ top: [{ x: 'n0' }, { x: null }], others: count });
    // Once a root holds the chain, what `top` did to it no longer matters.
    createEntity(doc, 'house', { ifcClass: 'IfcSpace' });
    setChild(doc, 'house', 'x', 'n0');
    expect(written()).toEqual({ top: [], others: count + 1 });
  });
});

it('removing what is not there again and again does not grow the document', () => {
  const doc = rooms({ a: { x: 'c' } });
  removeChild(doc, 'a', 'x');
  const size = Y.encodeStateAsUpdate(doc).byteLength;
  for (let i = 0; i < 100; i++) removeChild(doc, 'a', 'x');
  expect(Y.encodeStateAsUpdate(doc).byteLength).toBe(size);
});

describe('the difference between two entries of the history', () => {
  for (const [name, sidecar] of [['memory', new MemoryHistorySidecar()], ['Automerge', new AutomergeHistorySidecar()]] as const) {
    it(`covers every node of a path (${name})`, async () => {
      const doc = rooms({ a: { x: 'c' }, b: { x: 'd' } });
      const record = async (): Promise<string> => (await sidecar.record({ snapshot: snapshotToIfcx(doc) })).entryId;
      const entries = [await record()];
      setChild(doc, 'a', 'x', 'e');
      entries.push(await record());
      removeChild(doc, 'a', 'x');
      entries.push(await record());
      setChild(doc, 'a', 'x', 'e');
      createEntity(doc, 'f', { ifcClass: 'IfcSpace' });
      entries.push(await record());
      removeChild(doc, 'b', 'x');
      deleteEntity(doc, 'b');
      entries.push(await record());
      removeChild(doc, 'a', 'x');
      entries.push(await record());
      setAttribute(doc, 'a', 'Name', 'only this changed');
      entries.push(await record());
      const diffs = [];
      for (let i = 1; i < entries.length; i++) {
        const { added, removed, changed } = await sidecar.diff(entries[i - 1], entries[i]);
        diffs.push({ added, removed, changed });
      }
      expect(diffs).toEqual([
        { added: [], removed: [], changed: ['a'] },
        { added: [], removed: [], changed: ['a'] },
        { added: ['f'], removed: [], changed: ['a'] },
        { added: [], removed: ['b'], changed: [] },
        { added: [], removed: [], changed: ['a'] },
        { added: [], removed: [], changed: ['a'] },
      ]);
    });

    it(`goes by the last word on whether a path is deleted (${name})`, async () => {
      const wall = (...opinions: Array<boolean | null>) => ({
        ...snapshotToIfcx(createCollabDoc()),
        data: opinions.map(deleted => ({ path: 'wall', attributes: { 'ifclite::deleted': deleted } })),
      });
      const added = async (...opinions: Array<boolean | null>): Promise<string[]> => {
        const [from, to] = [await sidecar.record({ snapshot: wall() }), await sidecar.record({ snapshot: wall(...opinions) })];
        return (await sidecar.diff(from.entryId, to.entryId)).added;
      };
      expect(await added(true, false)).toEqual(['wall']);
      expect(await added(true, null)).toEqual(['wall']);
      expect(await added(false, true)).toEqual([]);
    });
  }
});
