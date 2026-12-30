/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One place, in the tree and in the records, for an element that several people moved at once (#14789). */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  createCollabDoc, createEntity, getEntity, readableSnapshot,
  removeChild, seedFromIfcx, seedFromStep, setAttribute, setChild, snapshotToIfcx,
} from '../src/index.js';

const PROJECT = '/m0/0proj00000000000000000', RECORD = '/m0/ifc-lite-ref-41';
const S0 = '/m0/0storey000000000000000', S1 = '/m0/1storey000000000000000', S2 = '/m0/2storey000000000000000', S3 = '/m0/3storey000000000000000';
const WALL_A = '/m0/0wall00000000000000000', WALL_B = '/m0/1wall00000000000000000', SHARED_PART = '/m0/0part00000000000000000';
const ASM_1 = '/m0/1asm000000000000000000', ASM_2 = '/m0/2asm000000000000000000';
const PARENT = 'bsi::ifc::prop::RelatingStructure', LISTED = 'bsi::ifc::prop::RelatedElements', HISTORY = 'bsi::ifc::prop::OwnerHistory';
const ref = (path: string) => ({ 'ifc-lite::entityPath': path });

/** A file as its owner shares it: A on Level 0, and B in no storey. */
function seedRoom(): Y.Doc {
  const doc = createCollabDoc(), own = (...paths: string[]) => Object.fromEntries(paths.map((path) => [path, path]));
  const entity = (path: string, ifcClass: string, children: Record<string, string> = {}) => ({ guid: path.slice(4), ifcClass, attributes: { 'bsi::ifc::class': { code: ifcClass } }, children });
  seedFromStep(doc, { entities: [
    entity(PROJECT, 'IfcProject', own(S0, S1, S2, S3, ASM_1, ASM_2)), entity(S0, 'IfcBuildingStorey', own(WALL_A)),
    ...[S1, S2, S3].map((path) => entity(path, 'IfcBuildingStorey')), entity(WALL_A, 'IfcWall'), entity(WALL_B, 'IfcWall'),
    entity(SHARED_PART, 'IfcBuildingElementPart'), ...[ASM_1, ASM_2].map((path) => entity(path, 'IfcElementAssembly', own(SHARED_PART))),
  ] }, { slot: { slotId: 'm0', pathPrefix: '/m0' } });
  return doc;
}

/** What someone sends who has `base` and makes `edit`. */
function sent(base: Y.Doc, edit: (doc: Y.Doc) => void, clientID?: number): Uint8Array {
  const doc = createCollabDoc();
  if (clientID !== undefined) doc.clientID = clientID;
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
  doc.transact(() => { edit(doc); });
  return Y.encodeStateAsUpdate(doc);
}
function merged(...updates: Uint8Array[]): Y.Doc {
  const doc = createCollabDoc();
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc;
}

const read = (doc: Y.Doc) => readableSnapshot(snapshotToIfcx(doc, { timestamp: '0' }), doc).data;
function holdersInSnapshot(doc: Y.Doc, child: string): string[] {
  const edges = new Map<string, Record<string, string | null>>();
  for (const node of read(doc)) if (node.children) edges.set(node.path, { ...edges.get(node.path), ...node.children });
  return [...edges].filter(([, children]) => Object.values(children).includes(child)).map(([holder]) => holder).sort();
}

/** A containment record, by its name in the room; `history` of the file that it is from. */
const contain = (doc: Y.Doc, path: string, parent: string, children: string[], history?: string) => createEntity(doc, path, {
  ifcClass: 'IfcRelContainedInSpatialStructure',
  attributes: { [PARENT]: ref(parent), [LISTED]: children.map(ref), ...(history ? { [HISTORY]: ref(history) } : {}) },
  ...(path.includes('/ifc-lite-ref-') ? { meta: { 'ifc-lite::sourceExpressId': 41 } } : {}),
});
const recordsOf = (doc: Y.Doc, child: string) => read(doc).flatMap(({ path, attributes }) => (
  JSON.stringify(attributes?.[LISTED] ?? []).includes(child) ? [{ path, parent: attributes?.[PARENT], history: attributes?.[HISTORY] }] : []));
const move = (doc: Y.Doc, child: string, from: string, to: string) => { setChild(doc, to, child, child); removeChild(doc, from, child); };
const NEW_PATH = /^\/m0\/[0-3][0-9A-Za-z_$]{21}$/;

describe('readableSnapshot tree conflict resolution (#14789)', () => {
  it('converges 2 and 3 concurrent movers to one deterministic storey without mutating the doc', () => {
    const base = seedRoom(), [m1, m2, m3] = [S1, S2, S3].map((to, i) => sent(base, (doc) => {
      move(doc, WALL_A, S0, to);
      contain(doc, `/m0/rel${i}000000000000000000`, to, [WALL_A]);
    }));
    for (const order of [[m1, m2], [m1, m2, m3], [m1, m3, m2], [m2, m1, m3], [m2, m3, m1], [m3, m1, m2], [m3, m2, m1]]) {
      const doc = merged(...order), before = Y.encodeStateAsUpdate(doc);
      expect(holdersInSnapshot(doc, WALL_A)).toEqual([S1]);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    }
  });

  it('drops only the moved child from the losing relationship on the same storey', () => {
    const base = seedRoom(), first = '/m0/1relcon000000000000000', other = '/m0/2relcon000000000000000';
    const a = sent(base, (doc) => { move(doc, WALL_A, S0, S1); contain(doc, first, S1, [WALL_A]); }, 100);
    const both = sent(base, (doc) => {
      move(doc, WALL_A, S0, S1);
      setChild(doc, S1, WALL_B, WALL_B);
      contain(doc, other, S1, [WALL_A, WALL_B]);
    }, 200);
    for (const doc of [merged(a, both), merged(both, a)]) {
      const before = Y.encodeStateAsUpdate(doc);
      expect(recordsOf(doc, WALL_A).map(({ path }) => path)).toEqual([first]);
      expect(read(doc).find(({ path }) => path === other)?.attributes?.[LISTED]).toEqual([ref(WALL_B)]);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    }
  });

  it('preserves two original memberships at the same holder without evidence of a move', () => {
    const doc = seedRoom();
    contain(doc, RECORD, S0, [WALL_A]);
    createEntity(doc, '/m0/ifc-lite-ref-42', {
      ifcClass: 'IfcRelContainedInSpatialStructure', meta: { 'ifc-lite::sourceExpressId': 42 },
      attributes: { [PARENT]: ref(S0), [LISTED]: [ref(WALL_A)] },
    });
    expect(recordsOf(doc, WALL_A).map(({ path }) => path).sort()).toEqual([RECORD, '/m0/ifc-lite-ref-42']);
  });

  it('prefers the unique holder named by a reused relationship record over path order', () => {
    const base = seedRoom();
    contain(base, RECORD, S0, [WALL_A]);
    const [u1, u2] = ([[10, S1], [20, S2]] as const).map(([client, to]) => sent(base, (doc) => {
      setAttribute(doc, RECORD, PARENT, ref(to));
      move(doc, WALL_A, S0, to);
    }, client));
    for (const order of [[u1, u2], [u2, u1]]) expect(holdersInSnapshot(merged(...order), WALL_A)).toEqual([S2]);
  });

  it('never alters elements that intentionally had multiple parents in the original file', () => {
    expect(holdersInSnapshot(seedRoom(), SHARED_PART)).toEqual([ASM_1, ASM_2]);
  });

  it('keeps both places of an element when a neighbour leaves the relationship it is in, whatever its path', () => {
    // In an IFCX file the relationship has a GlobalId for a path, as one that is added in the session does.
    const relation = '/m0/7relcon000000000000000', doc = seedRoom(), at = (path: string, ...children: string[]) => ({
      path, children: Object.fromEntries(children.map((child) => [child, child])), attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey' } } });
    const [G0, G2] = ['/m0/4storey000000000000000', '/m0/5storey000000000000000'], [C, D] = ['/m0/4wall00000000000000000', '/m0/5wall00000000000000000'];
    seedFromIfcx(doc, { ...snapshotToIfcx(doc), data: [at(G0, C, D), at(G2, D),
      ...[C, D].map((path) => ({ path, attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } })),
      { path: relation, attributes: { 'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' }, [PARENT]: ref(G0), [LISTED]: [ref(C), ref(D)] } }] });
    move(doc, C, G0, S1);
    setAttribute(doc, relation, LISTED, [ref(D)]);
    contain(doc, '/m0/rel1000000000000000000', S1, [C]);
    expect(holdersInSnapshot(doc, D)).toEqual([G0, G2]);
    expect(recordsOf(doc, D)).toEqual([{ path: relation, parent: ref(G0), history: undefined }]);
    expect(holdersInSnapshot(doc, C)).toEqual([S1]);
    // Someone moves it after all, and someone else to another storey at the same time.
    move(doc, D, G0, S1);
    expect(holdersInSnapshot(doc, D)).toHaveLength(1);
  });

  it('gives an element whose record lost against another one a record like those of the editors', () => {
    for (const history of ['/m0/ifc-lite-ref-2', undefined]) {
      const base = seedRoom();
      const moved = sent(base, (doc) => { move(doc, WALL_A, S0, S1); contain(doc, RECORD, S1, [WALL_A], history); }, 200);
      const scripted = sent(base, (doc) => { setChild(doc, S0, WALL_B, WALL_B); contain(doc, RECORD, S0, [WALL_A, WALL_B], history); }, 100);
      const doc = merged(moved, scripted);
      expect(recordsOf(doc, WALL_A)).toEqual([{ path: RECORD, parent: ref(S1), history: history && ref(history) }]);
      expect(recordsOf(doc, WALL_B)).toEqual([{ path: expect.stringMatching(NEW_PATH), parent: ref(S0), history: history && ref(history) }]);
      expect(holdersInSnapshot(doc, WALL_B)).toEqual([S0]);
    }
  });

  it('follows a record that someone changed after the move, and not one that was changed at the same time', () => {
    const base = seedRoom();
    contain(base, RECORD, S0, [WALL_A]);
    const moved = sent(base, (doc) => { setAttribute(doc, RECORD, PARENT, ref(S1)); move(doc, WALL_A, S0, S1); }, 100);
    const alone = (doc: Y.Doc) => { setAttribute(doc, RECORD, PARENT, ref(S2)); };
    const later = merged(moved, sent(merged(moved), alone, 200)), race = merged(moved, sent(base, alone, 200));
    expect([holdersInSnapshot(later, WALL_A), recordsOf(later, WALL_A).map(({ path, parent }) => [path, parent])]).toEqual([[S2], [[RECORD, ref(S2)]]]);
    expect([holdersInSnapshot(race, WALL_A), recordsOf(race, WALL_A).map(({ parent }) => parent)]).toEqual([[S1], [ref(S1)]]);
  });

  it('gives an element that a record lets go of a record where the tree has it, with a history of its own model', () => {
    const PART = '/m0/0facpart00000000000000', OTHER = '/m1/0storey000000000000000', own2 = '/m0/ifc-lite-ref-2', other2 = '/m1/ifc-lite-ref-2';
    for (const [history, own, expected] of [[own2, undefined, own2], [undefined, own2, own2], [other2, own2, own2], [other2, undefined, undefined]]) {
      const doc = seedRoom();
      createEntity(doc, PART, { ifcClass: 'IfcFacilityPartCommon' });
      createEntity(doc, OTHER, { ifcClass: 'IfcBuildingStorey' });
      contain(doc, '/m1/ifc-lite-ref-41', OTHER, [], other2);
      if (own) setAttribute(doc, WALL_A, HISTORY, ref(own));
      setChild(doc, PROJECT, PART, PART);
      setChild(doc, S0, WALL_B, WALL_B);
      move(doc, WALL_A, S0, PART);
      contain(doc, RECORD, S0, [WALL_A, WALL_B], history);
      expect(holdersInSnapshot(doc, WALL_A)).toEqual([PART]);
      expect(recordsOf(doc, WALL_A)).toEqual([{ path: expect.stringMatching(NEW_PATH), parent: ref(PART), history: expected && ref(expected) }]);
      expect(recordsOf(doc, WALL_B)).toEqual([{ path: RECORD, parent: ref(S0), history: history && ref(history) }]);
    }
  });

  it('preserves both original placements for an IFCX record-only element in two containment records', () => {
    const doc = seedRoom();
    const wall = '/m0/6wall00000000000000000';
    const rel0 = '/m0/8relcon000000000000000', rel2 = '/m0/9relcon000000000000000';
    seedFromIfcx(doc, {
      ...snapshotToIfcx(doc),
      data: [
        { path: wall, attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } },
        { path: rel0, attributes: { 'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' }, [PARENT]: ref(S0), [LISTED]: [ref(wall)] } },
        { path: rel2, attributes: { 'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' }, [PARENT]: ref(S2), [LISTED]: [ref(wall)] } },
      ],
    });
    expect(recordsOf(doc, wall).map(({ path, parent }) => [path, parent])).toEqual([[rel0, ref(S0)], [rel2, ref(S2)]]);
  });

  it('checks a multi-child record-only move once per record rather than once per child', () => {
    const base = seedRoom();
    const walls = Array.from({ length: 50 }, (_, i) => `/m0/bulk${String(i).padStart(18, '0')}`);
    base.transact(() => {
      for (const wall of walls) {
        createEntity(base, wall, { ifcClass: 'IfcWall', stampCreatedAt: false });
        setChild(base, S0, wall, wall);
      }
      setChild(base, S2, WALL_B, WALL_B);
      contain(base, RECORD, S0, walls);
    });
    const moved = sent(base, (doc) => {
      setAttribute(doc, RECORD, PARENT, ref(S1));
      for (const wall of walls) move(doc, wall, S0, S1);
    }, 100);
    const later = merged(moved, sent(merged(moved), (doc) => {
      setAttribute(doc, RECORD, PARENT, ref(S2));
    }, 200));
    const s2Children = getEntity(later, S2)?.get('children');
    if (!(s2Children instanceof Y.Map)) throw new Error('expected S2 children map');
    const origValues = s2Children._map.values.bind(s2Children._map);
    let parentScans = 0;
    s2Children._map.values = () => { parentScans += 1; return origValues(); };
    try {
      expect(holdersInSnapshot(later, walls[0])).toEqual([S2]);
      expect(parentScans).toBe(1);
    } finally {
      s2Children._map.values = origValues;
    }
  });
});
