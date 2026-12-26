// SPDX-License-Identifier: MPL-2.0
/* This Source Code Form is subject to the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { addColumnToStore } from './column.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { cloneElementMetadata } from './edit/metadata-clone.js';
import { duplicateSourceStoreyId, resolveDuplicateSource, type DuplicateSourceScope } from './resolve-source.js';
import { sourceSpatialContext } from './source-relationships.js';
import { copyBatchInStore } from './copy-batch.js';
import { createRoomsInStore } from './room-store.js';

async function session() {
  const bytes = readFileSync(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const column = addColumnToStore(editor, resolveSpatialAnchor(store, 42, view), { Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
  return { store, view, editor, column };
}

describe('source relationship lookup #8452', () => {
  it('resolves authored containment without reading unrelated session payloads', async () => {
    const { store, view, editor, column } = await session();
    let visits = 0;
    for (let i = 0; i < 2000; i++) {
      const entity = view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
      view.setPositionalAttribute(entity.expressId, 0, [i + 1, 0, 0], true);
      Object.defineProperty(entity, 'type', { enumerable: true, get() { visits++; return 'IfcCartesianPoint'; } });
    }
    visits = 0;
    expect(resolveDuplicateSource(store, column.columnId, editor).storeyId).toBe(42);
    expect(visits).toBe(0);
  });

  it('honours positional and named endpoint edits, retypes and deletion', async () => {
    const { store, view, editor, column } = await session();
    const other = editor.addEntity('IfcBuildingStorey', ['guid', null, 'Other', null, null, null, null, null, null, 3]).expressId;
    // Building #36 of the file; a storey nothing attaches to the project does not count (#14643).
    editor.addEntity('IfcRelAggregates', ['guid', null, null, null, '#36', [`#${other}`]]);
    const material = editor.addEntity('IfcMaterial', ['Concrete']).expressId;
    const rel = editor.addEntity('IfcRelAssociatesMaterial', ['guid', null, null, null, ['#1222'], `#${material}`]).expressId;
    editor.setPositionalAttribute(rel, 4, [`#${column.columnId}`]);
    expect((resolveDuplicateSource(store, column.columnId, editor).associations ?? []).some(a => a.relatingExpressId === material)).toBe(true);
    editor.setAttribute(rel, 'RelatedObjects', '#1222');
    // Newest edit wins across spellings (#15337), matching STEP export: named RelatedObjects supersedes earlier slot 4.
    expect((resolveDuplicateSource(store, column.columnId, editor).associations ?? []).some(a => a.relatingExpressId === material)).toBe(false);
    // And a later positional edit supersedes the named edit again.
    editor.setPositionalAttribute(rel, 4, [`#${column.columnId}`]);
    expect((resolveDuplicateSource(store, column.columnId, editor).associations ?? []).some(a => a.relatingExpressId === material)).toBe(true);
    editor.setPositionalAttribute(column.relContainedId, 5, `#${other}`);
    expect(resolveDuplicateSource(store, column.columnId, editor).storeyId).toBe(other);
    view.setEntityType(rel, 'IfcRelAssociatesDocument', null);
    expect((resolveDuplicateSource(store, column.columnId, editor).associations ?? []).some(a => a.relType.toUpperCase() === 'IFCRELASSOCIATESMATERIAL')).toBe(false);
    editor.removeEntity(column.relContainedId);
    expect(resolveDuplicateSource(store, column.columnId, editor).storeyId).toBeNull();
  });
});

it('deleted file-backed containment is filtered by the source graph edge guard #8452', async () => {
  const { store, editor } = await session();
  expect(resolveDuplicateSource(store, 1222, editor).storeyId).toBe(42);
  editor.removeEntity(1223); // Bonsai's actual IfcRelContainedInSpatialStructure.
  expect(resolveDuplicateSource(store, 1222, editor).storeyId).toBeNull();
});


it('metadata cloning visits only candidate authored associations #8452', async () => {
  const { store, view, editor, column } = await session();
  const material = editor.addEntity('IfcMaterial', ['Concrete']).expressId;
  const rel = editor.addEntity('IfcRelAssociatesMaterial', ['guid', null, null, null, [`#${column.columnId}`], `#${material}`]).expressId;
  let visits = 0;
  for (let i = 0; i < 2000; i++) {
    const id = editor.addEntity('IfcRelAssociatesMaterial', ['guid', null, null, null, ['#1222'], `#${material}`]).expressId;
    Object.defineProperty(view.getNewEntity(id)!, 'type', { enumerable: true, get() { visits++; return 'IfcRelAssociatesMaterial'; } });
  }
  const target = addColumnToStore(editor, resolveSpatialAnchor(store, 42, view), { Position: [1, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
  visits = 0;
  cloneElementMetadata(store, view, editor, column.columnId, [target.columnId]);
  expect(view.getPositionalMutationsForEntity(rel)?.get(4)).toEqual([`#${column.columnId}`, `#${target.columnId}`]);
  expect(visits).toBe(0);
});

describe('storey of a new room among many (#14643)', () => {
  const rooms = async (count: number) => {
    const s = await session();
    const ids = createRoomsInStore(s.store, s.editor, 42, Array.from({ length: count }, (_, i) => (
      { outline: [[i * 5, 20], [i * 5 + 4, 20], [i * 5 + 4, 23], [i * 5, 23]] as [number, number][], height: 3, z: 0, Name: `Room ${i}`, grossArea: 12, netArea: 12, derived: false })));
    return { ...s, ids };
  };

  it('collects the relationship of the room, not those of its neighbours', async () => {
    const { store, view, ids } = await rooms(50);
    const { relationships } = sourceSpatialContext(store, view, ids[7]).relationships;
    expect(relationships.map(({ relating, related }) => [relating, related])).toEqual([[[42], [ids[7]]]]);
  });

  it('gives the same storey for a scope that has only `storeys`, as callers built it before', async () => {
    const { store, editor, ids } = await rooms(3);
    const scope: DuplicateSourceScope = { storeys: new Map() }; // must compile: `placing` is optional
    expect(ids.map(id => duplicateSourceStoreyId(store, id, editor, scope))).toEqual([42, 42, 42]);
    expect([...scope.storeys]).toEqual(ids.map(id => [id, 42]));
    expect(Object.keys(scope)).toEqual(['storeys']);
  });

  it('looks through them once when many elements of the storey are copied', async () => {
    const { store, view, editor } = await rooms(50);
    const columns = Array.from({ length: 12 }, (_, i) => addColumnToStore(editor, resolveSpatialAnchor(store, 42, view), { Position: [i, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 }).columnId);
    const lookups = vi.spyOn(MutablePropertyView.prototype, 'getNewEntitiesReferencing');
    const during = (sources: number[]) => {
      lookups.mockClear();
      const copies = copyBatchInStore(store, editor, sources, [{ offset: [0, 10, 0] }]);
      expect(copies).toHaveLength(sources.length);
      return lookups.mock.calls.filter(([id]) => id === 42).length;
    };
    try {
      const few = during(columns.slice(0, 2));
      expect(few).toBeGreaterThan(0);
      expect(during(columns)).toBe(few);
    } finally { lookups.mockRestore(); }
  });
});
