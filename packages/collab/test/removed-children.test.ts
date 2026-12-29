/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A child removed with a `null` edge stays removed in the document and in its
 * snapshots (#14465). The oracle is `composeIfcx` over the opinions as written
 * (#14459): however they reach a document, its snapshot composes to the same
 * nodes under the same parents.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { composeIfcx, parseFederatedIfcx, parseIfcx, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import { createCollabDoc, LOCAL_ORIGIN } from '../src/doc/schema.js';
import { createEntity, deleteEntity, getAttribute, moveEntity, removeChild, setAttribute, setChild } from '../src/doc/entity.js';
import { forkSession, mergeBranch } from '../src/branch/branch.js';
import { createCollabSession } from '../src/session.js';
import { createUndoManager } from '../src/undo.js';
import { applyIfcxOverlay, seedFromIfcx } from '../src/snapshot/from-ifcx.js';
import { extractMinimalLayer } from '../src/snapshot/minimal-layer.js';
import { snapshotToIfcx } from '../src/snapshot/to-ifcx.js';

const CLASS = 'bsi::ifc::class';

function file(data: IfcxNode[]): IfcxFile {
  return {
    header: { id: 'removed', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test', timestamp: '2026-01-01T00:00:00Z' },
    imports: [],
    schemas: {},
    data,
  };
}

const node = (path: string, code: string, children?: Record<string, string>): IfcxNode =>
  ({ path, attributes: { [CLASS]: { code } }, ...(children ? { children } : {}) });

/** A storey with a wall, which holds an opening. */
const BASE: IfcxNode[] = [
  node('project', 'IfcProject', { storey: 'storey' }),
  node('storey', 'IfcBuildingStorey', { wall: 'wall' }),
  node('wall', 'IfcWall', { opening: 'opening' }),
  node('opening', 'IfcOpeningElement'),
];
const REMOVAL: IfcxNode = { path: 'storey', children: { wall: null } };

/** Every node with its children, by path. */
function model(...files: IfcxFile[]): Record<string, Record<string, string>> {
  const composed = composeIfcx(file(files.flatMap(f => f.data)));
  return Object.fromEntries([...composed].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, n]) => [path, Object.fromEntries([...n.children].map(([name, c]) => [name, c.path] as const).sort())]));
}

const seeded = (...files: IfcxFile[]): Y.Doc => {
  const [first, ...rest] = files;
  const doc = createCollabDoc();
  seedFromIfcx(doc, first);
  for (const layer of rest) applyIfcxOverlay(doc, layer);
  return doc;
};

/** The doc, its snapshot read by a new doc, and that snapshot applied as an overlay all hold `expected`. */
function expectModel(doc: Y.Doc, expected: Record<string, Record<string, string>>): void {
  const snapshot = snapshotToIfcx(doc);
  expect(model(snapshot)).toEqual(expected);
  const again = snapshotToIfcx(seeded(snapshot)).data;
  expect(model(file(again))).toEqual(expected);
  expect(again).toEqual(snapshot.data);
  expect(model(snapshotToIfcx(seeded(file([]), snapshot)))).toEqual(expected);
}

const ids = (parsed: { pathToId: Map<string, number> }): string[] => [...parsed.pathToId.keys()].sort();
const bytes = (f: IfcxFile): ArrayBuffer => new TextEncoder().encode(JSON.stringify(f)).buffer as ArrayBuffer;

describe('a child removed with a null edge', () => {
  it('stays out of the model when the file seeds a document', async () => {
    const source = file([...BASE, REMOVAL]);
    const doc = seeded(source);
    expectModel(doc, { project: { storey: 'storey' }, storey: {} });
    expect(ids(await parseIfcx(bytes(snapshotToIfcx(doc))))).toEqual(ids(await parseIfcx(bytes(source))));
  });

  it('stays out of the model when the removal is an overlay', async () => {
    const doc = seeded(file(BASE), file([REMOVAL]));
    expectModel(doc, { project: { storey: 'storey' }, storey: {} });
    const federated = await parseFederatedIfcx([
      { buffer: bytes(file(BASE)), name: 'base' }, { buffer: bytes(file([REMOVAL])), name: 'removal' },
    ]);
    expect(ids(await parseIfcx(bytes(snapshotToIfcx(doc))))).toEqual(ids(federated));
  });

  it('is written as a null edge, after everything else about the parent', () => {
    const written = snapshotToIfcx(seeded(file(BASE), file([REMOVAL]))).data.filter(n => n.path === 'storey');
    expect(written).toEqual([
      { path: 'storey', attributes: { [CLASS]: { code: 'IfcBuildingStorey' } }, children: { wall: 'wall' } },
      { path: 'storey', children: { wall: null } },
    ]);
  });

  it('keeps its data in the document, so a later edge brings it back whole', () => {
    const doc = seeded(seedOf(seeded(file(BASE), file([REMOVAL]))), file([{ path: 'storey', children: { other: 'wall' } }]));
    expectModel(doc, { opening: {}, project: { storey: 'storey' }, storey: { other: 'wall' }, wall: { opening: 'opening' } });
    expect(getAttribute(doc, 'opening', CLASS)).toEqual({ code: 'IfcOpeningElement' });
  });

  it('stays out when its former parent is deleted afterwards', () => {
    const doc = seeded(file(BASE), file([REMOVAL]), file([{ path: 'storey', attributes: { 'ifclite::deleted': true } }]));
    for (const snapshot of [snapshotToIfcx(doc), snapshotToIfcx(seeded(snapshotToIfcx(doc)))]) {
      expect(Object.keys(model(snapshot))).not.toContain('wall');
      expect(Object.keys(model(snapshot))).not.toContain('opening');
    }
  });

  it('does not take a child along that another one displaced, even once that one is gone', () => {
    const doc = seeded(file([node('a', 'IfcSpace', { x: 'c' }), node('b', 'IfcSpace', { x: 'c' }), node('c', 'IfcDoor'), node('d', 'IfcDoor')]));
    setChild(doc, 'a', 'x', 'd');
    const baseline = Y.encodeStateAsUpdate(doc);
    const base = snapshotToIfcx(doc);
    removeChild(doc, 'a', 'x');
    deleteEntity(doc, 'd');
    removeChild(doc, 'b', 'x');
    expectModel(doc, { a: {}, b: {}, c: {} });
    expect(model(base, extractMinimalLayer(doc, baseline))).toEqual({ a: {}, b: {}, c: {} });
  });

  describe('named by an alias', () => {
    const base = [node('p', 'IfcSpace', { x: 'q/c' }), node('q', 'IfcSpace', { c: 'c' }), node('c', 'IfcDoor'), node('d', 'IfcDoor')];
    const elsewhere: IfcxNode = { path: 'p', children: { x: 'd' } };
    const removal: IfcxNode = { path: 'q', children: { c: null } };

    it('stays when the alias points at another child now', () => {
      const expected = model(file([...base, elsewhere, removal]));
      expect(Object.keys(expected)).toContain('c');
      for (const layers of [[elsewhere, removal], [removal, elsewhere]]) {
        expectModel(seeded(file([...base, ...layers])), expected);
        expectModel(seeded(file(base), ...layers.map(layer => file([layer]))), expected);
      }
      // The lost path is written as it was, not as the child it named.
      expect(snapshotToIfcx(seeded(file([...base, elsewhere]))).data.filter(n => n.path === 'p').map(n => n.children))
        .toEqual([{ x: 'q/c' }, { x: 'd' }]);
    });

    it('stays also when the entity that named it is deleted', () => {
      const doc = seeded(file([...base, elsewhere, removal]));
      deleteEntity(doc, 'p');
      expectModel(doc, { c: {}, d: {}, q: {} });
    });

    it('goes when the alias was removed too', () => {
      expectModel(seeded(file([...base, { path: 'p', children: { x: null } }, removal])), { d: {}, p: {}, q: {} });
    });
  });

  it('masks a child the parent would inherit', () => {
    const source = file([node('type', 'IfcWallType', { part: 'part' }), node('part', 'IfcBuildingElementPart'),
      { path: 'wall', attributes: { [CLASS]: { code: 'IfcWall' } }, inherits: { type: 'type' }, children: { part: null } }]);
    expect(model(source).wall).toEqual({});
    expectModel(seeded(source), model(source));
    expectModel(seeded(file(source.data.slice(0, 2)), file(source.data.slice(2))), model(source));
  });

  it('does not touch what the document already has when it is seeded again', () => {
    const doc = seeded(file(BASE));
    seedFromIfcx(doc, file([...BASE, REMOVAL]));
    expect(model(snapshotToIfcx(doc))).toEqual(model(file(BASE)));
  });

  it('is forgotten when the document is reset', () => {
    const doc = seeded(file(BASE), file([REMOVAL]));
    seedFromIfcx(doc, file([node('storey', 'IfcBuildingStorey'), node('wall', 'IfcWall')]), { reset: true });
    expectModel(doc, { storey: {}, wall: {} });
  });
});

/** A snapshot, as the seed of another document. */
function seedOf(doc: Y.Doc): IfcxFile {
  return JSON.parse(JSON.stringify(snapshotToIfcx(doc))) as IfcxFile;
}

describe('later nodes for one path in a seed', () => {
  it('count, as in composition', () => {
    const doc = seeded(file([
      { path: 'wall', attributes: { [CLASS]: { code: 'IfcWall' }, Name: 'A', Tag: 't' } },
      { path: 'wall', attributes: { Name: 'B', Tag: null } },
    ]));
    expect(getAttribute(doc, 'wall', 'Name')).toBe('B');
    expect(getAttribute(doc, 'wall', 'Tag')).toBeUndefined();
  });

  it('keep the order of templates, the last of which wins', () => {
    const doc = seeded(file([
      { path: 'wall', inherits: { a: 't1', b: 't2' } }, { path: 'wall', inherits: { a: null } }, { path: 'wall', inherits: { a: 't3' } },
    ]));
    expect(Object.entries(snapshotToIfcx(doc).data[0].inherits ?? {})).toEqual([['b', 't2'], ['a', 't3']]);
  });
});

describe('any order of child opinions', () => {
  /** A small seeded generator: the failing case is the seed in the message. */
  function random(seed: number): (below: number) => number {
    let state = seed + 1;
    return below => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
  }

  it('composes from a document as it does from the file', () => {
    const paths = ['a', 'b', 'c', 'd', 'e'];
    for (let seed = 0; seed < 300; seed++) {
      const next = random(seed);
      const opinions: IfcxNode[] = Array.from({ length: 2 + next(9) }, () => {
        // A child sorts after its parent, so there are no cycles.
        const parent = next(paths.length - 1);
        const child = parent + 1 + next(paths.length - parent - 1);
        return { path: paths[parent], children: { [`edge${next(2)}`]: next(5) < 2 ? null : paths[child] } };
      });
      // Some paths are only ever named by an edge.
      const nodes = paths.filter(() => next(4) > 0).map(path => node(path, 'IfcBuildingElementProxy'));
      const data = [...nodes, ...opinions];
      const cut = nodes.length + next(opinions.length + 1);
      const expected = model(file(data));
      const why = `seed ${seed}: ${JSON.stringify(opinions)}`;
      const whole = snapshotToIfcx(seeded(file(data)));
      expect(model(whole), why).toEqual(expected);
      const layered = seeded(file(data.slice(0, cut)), file(data.slice(cut)));
      expect(model(snapshotToIfcx(layered)), why).toEqual(expected);
      expect(model(snapshotToIfcx(seeded(whole))), why).toEqual(expected);

      // What changed since a baseline, over what the baseline was.
      const doc = seeded(file(data.slice(0, cut)));
      const baseline = Y.encodeStateAsUpdate(doc);
      const base = snapshotToIfcx(doc);
      applyIfcxOverlay(doc, file(data.slice(cut)));
      expect(model(base, extractMinimalLayer(doc, baseline)), why).toEqual(expected);
    }
  });
});

describe('two users at once', () => {
  function peers(): [Y.Doc, Y.Doc, () => void] {
    const a = seeded(file(BASE));
    const b = createCollabDoc();
    const sync = (): void => {
      Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
      Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    };
    sync();
    return [a, b, sync];
  }

  it('one removes a child, the other edits it: it is removed, and the edit is kept', () => {
    const [a, b, sync] = peers();
    removeChild(a, 'storey', 'wall');
    setAttribute(b, 'wall', 'Name', 'edited');
    sync();
    for (const doc of [a, b]) {
      expectModel(doc, { project: { storey: 'storey' }, storey: {} });
      expect(getAttribute(doc, 'wall', 'Name')).toBe('edited');
    }
    setChild(b, 'storey', 'wall', 'wall');
    sync();
    expect(model(snapshotToIfcx(a))).toEqual(model(file(BASE)));
    expect(getAttribute(a, 'wall', 'Name')).toBe('edited');
  });

  it('one removes a child, the other moves it: it stays where it was moved to', () => {
    const [a, b, sync] = peers();
    removeChild(a, 'storey', 'wall');
    moveEntity(b, 'wall', 'storey', 'project', 'wall');
    sync();
    for (const doc of [a, b]) {
      expectModel(doc, { opening: {}, project: { storey: 'storey', wall: 'wall' }, storey: {}, wall: { opening: 'opening' } });
    }
  });

  it('two remove different children: both are removed', () => {
    const [a, b, sync] = peers();
    removeChild(a, 'project', 'storey');
    removeChild(b, 'wall', 'opening');
    sync();
    for (const doc of [a, b]) expectModel(doc, { project: {} });
    setChild(a, 'project', 'storey', 'storey');
    expectModel(a, { project: { storey: 'storey' }, storey: { wall: 'wall' }, wall: {} });
  });
});

describe('a removal in a session', () => {
  it('can be undone and redone', () => {
    const doc = seeded(file(BASE));
    const undo = createUndoManager(doc, { captureTimeout: 0 });
    doc.transact(() => removeChild(doc, 'storey', 'wall'), LOCAL_ORIGIN);
    expectModel(doc, { project: { storey: 'storey' }, storey: {} });
    undo.undo();
    expectModel(doc, model(file(BASE)));
    undo.redo();
    expectModel(doc, { project: { storey: 'storey' }, storey: {} });
  });

  it('reaches the parent when a branch is merged as a layer, unless it is older than the fork', async () => {
    const parent = await createCollabSession({
      roomId: 'removed-children', user: { id: 'a', name: 'A' }, provider: 'memory',
    });
    try {
      seedFromIfcx(parent.doc, file(BASE));
      removeChild(parent.doc, 'wall', 'opening');
      const branch = await forkSession(parent, { name: 'b' });
      removeChild(branch.session.doc, 'storey', 'wall');
      setChild(parent.doc, 'wall', 'opening', 'opening');
      mergeBranch(parent, branch, 'layer');
      expect(model(snapshotToIfcx(parent.doc))).toEqual({ project: { storey: 'storey' }, storey: {} });
      setChild(parent.doc, 'storey', 'wall', 'wall');
      expect(model(snapshotToIfcx(parent.doc))).toEqual(model(file(BASE)));
      branch.session.dispose();
    } finally {
      parent.dispose();
    }
  });

  it('leaves a new document alone with a key it can not read', () => {
    const doc = createCollabDoc();
    createEntity(doc, 'wall', { ifcClass: 'IfcWall' });
    for (const key of ['x', '[]', '["wall","a",1]', '{"a":1}']) doc.getMap('children.history').set(key, true);
    expect(snapshotToIfcx(doc).data).toHaveLength(1);
    deleteEntity(doc, 'wall');
    expect(snapshotToIfcx(doc).data).toEqual([]);
  });
});
