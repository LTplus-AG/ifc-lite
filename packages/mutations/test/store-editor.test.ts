/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import vm from 'node:vm';
import { cooperativeOverlay } from '../src/cooperative-overlay-access.js';
import { describe, expect, it } from 'vitest';
import {
  MutablePropertyView,
  StoreEditor,
  OVERLAY_BYTE_OFFSET,
  type IfcAttributeValue,
  type MutationEntityRef,
  type MutationStoreShape,
} from '../src/index.js';

function makeStore(maxId: number, deferredIds?: number[]): MutationStoreShape {
  const byId = new Map<number, MutationEntityRef>();
  for (let id = 1; id <= maxId; id++) {
    byId.set(id, { expressId: id, type: 'IFCWALL', byteOffset: 0, byteLength: 1, lineNumber: id });
  }
  if (deferredIds && deferredIds.length > 0) {
    const deferred = new Map<number, MutationEntityRef>();
    for (const id of deferredIds) {
      deferred.set(id, { expressId: id, type: 'IFCPROPERTYSINGLEVALUE', byteOffset: 0, byteLength: 1, lineNumber: id });
    }
    return { entityIndex: { byId }, deferredEntityIndex: deferred };
  }
  return { entityIndex: { byId } };
}

describe('StoreEditor', () => {
  it('#8452 class-only reads inside an atomic draft borrow the original row without staging its payload', () => {
    const store = makeStore(10), view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);
    const id = editor.addEntity('IfcColumn', ['column', null, null, null, null, '#1', '#2']).expressId;
    view.runAtomic(draft => {
      const rows = cooperativeOverlay(draft).capture().newEntities;
      const before = rows.peek(id);
      expect(new StoreEditor(store, draft).getEntityType(id)).toBe('IfcColumn');
      expect(rows.peek(id)).toBe(before);
    });
  });

  it('exposes the loaded model schema without guessing one', () => {
    const store = { ...makeStore(1), schemaVersion: 'IFC4X3' };
    const editor = new StoreEditor(store, new MutablePropertyView(null, 'm1'));
    expect(editor.getSchemaVersion()).toBe('IFC4X3');
    expect(new StoreEditor(makeStore(1), new MutablePropertyView(null, 'm2')).getSchemaVersion())
      .toBeUndefined();
  });

  it('addEntity allocates an expressId above the existing watermark', () => {
    const store = makeStore(10);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    const ref = editor.addEntity('IFCRECTANGLEPROFILEDEF', ['.AREA.', null, '#34', 0.6, 0.4]);

    expect(ref.expressId).toBe(11);
    expect(ref.type).toBe('IFCRECTANGLEPROFILEDEF');
    expect(ref.byteOffset).toBe(OVERLAY_BYTE_OFFSET);
    expect(ref.byteLength).toBe(0);

    expect(editor.getNewEntities()).toHaveLength(1);
    expect(editor.getNewEntity(11)?.attributes).toEqual(['.AREA.', null, '#34', 0.6, 0.4]);
  });

  // Regression: #5008 — a reconstructed collab-room (IFCX) store keeps
  // `entityIndex.byId` empty; its entities exist only in the entity table.
  it('addEntity allocates above entity-table ids when byId is empty', () => {
    const store: MutationStoreShape = {
      entityIndex: { byId: new Map() },
      entities: { expressId: new Uint32Array([1, 2, 3, 0, 7]) },
    };
    const view = new MutablePropertyView(null, 'room');
    const editor = new StoreEditor(store, view);

    expect(editor.addEntity('IFCWALL', ['0000000000000000000009']).expressId).toBe(8);
  });

  // Regression: github.com/LTplus-AG/ifc-lite/issues/1110 (PR review)
  // On huge files the parser defers property atoms out of byId; a deferred atom
  // can sit ABOVE max(byId). The overlay id watermark must clear it, or a new
  // entity reuses that id and the exporter emits two #ID= definitions for it.
  it('addEntity allocates above deferred property atoms sitting beyond max(byId)', () => {
    // byId max = 10, but a deferred atom occupies #25.
    const store = makeStore(10, [25]);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    const ref = editor.addEntity('IFCDIRECTION', [[0, 0, 1]]);

    // Must clear the deferred atom at #25, not collide at #11.
    expect(ref.expressId).toBe(26);
  });

  // #5222: hasEntity and removeEntity must agree about existence. Both used to
  // spell out the source-index union by hand, and removeEntity left out the
  // deferred half, so it returned a silent `false` for a deferred property atom
  // that hasEntity reported present, and deleted nothing.
  it('removeEntity deletes a deferred-index entity that hasEntity reports (#5222)', () => {
    const store = makeStore(10, [25]);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    expect(editor.hasEntity(25)).toBe(true);
    expect(editor.removeEntity(25)).toBe(true);
    expect(view.isDeleted(25)).toBe(true);
    expect(editor.hasEntity(25)).toBe(false);
    // Existence is still bounded by the two indexes: an id in neither is refused.
    expect(editor.hasEntity(26)).toBe(false);
    expect(editor.removeEntity(26)).toBe(false);
  });

  it('setEntityType accepts a deferred-index entity that hasEntity reports, recording its source type (#5222)', () => {
    const store = makeStore(10, [25]);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    expect(editor.setEntityType(25, 'IfcPropertyEnumeratedValue')).toBe(true);
    expect(view.getEntityTypeMutation(25)?.oldType).toBe('IFCPROPERTYSINGLEVALUE');
    expect(editor.setEntityType(26, 'IfcPropertyEnumeratedValue')).toBe(false);
  });

  it('addEntity continues allocating monotonically across calls', () => {
    const store = makeStore(5);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    const a = editor.addEntity('IFCCARTESIANPOINT', [[0, 0, 0]]);
    const b = editor.addEntity('IFCCARTESIANPOINT', [[1, 0, 0]]);
    const c = editor.addEntity('IFCDIRECTION', [[0, 0, 1]]);

    expect([a.expressId, b.expressId, c.expressId]).toEqual([6, 7, 8]);
  });

  it('removeEntity tombstones existing AND overlay-created entities (#2012)', () => {
    const store = makeStore(3);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    expect(editor.removeEntity(2)).toBe(true);
    expect(view.isDeleted(2)).toBe(true);

    // A created entity is dropped from the new-entity list, so it is emitted
    // nowhere — and tombstoned, so `isDeleted` tells the truth about it. It
    // used to be only forgotten, which made every downstream "was this
    // deleted" guard answer false for an entity that no longer exists.
    const created = editor.addEntity('IFCDIRECTION', [[1, 0, 0]]);
    expect(editor.removeEntity(created.expressId)).toBe(true);
    expect(editor.getNewEntity(created.expressId)).toBeNull();
    expect(view.isDeleted(created.expressId)).toBe(true);
  });

  it('restoreNewEntity lifts the tombstone as well (#2012)', () => {
    const store = makeStore(3);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    const created = editor.addEntity('IFCDIRECTION', [[1, 0, 0]]);
    const stashed = view.getNewEntity(created.expressId)!;
    editor.removeEntity(created.expressId);
    view.restoreNewEntity(stashed);

    expect(view.isDeleted(created.expressId)).toBe(false);
    expect(view.getNewEntity(created.expressId)).not.toBeNull();
  });

  it('removeEntity returns false for unknown ids', () => {
    const store = makeStore(2);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    expect(editor.removeEntity(999)).toBe(false);
  });

  it('setPositionalAttribute records the override under the entity id', () => {
    const store = makeStore(50);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    editor.setPositionalAttribute(35, 3, 0.6);
    editor.setPositionalAttribute(35, 4, 0.4);

    const positional = view.getPositionalMutationsForEntity(35);
    expect(positional?.get(3)).toBe(0.6);
    expect(positional?.get(4)).toBe(0.4);
  });

  it('setPositionalAttribute rejects negative or non-integer indices', () => {
    const view = new MutablePropertyView(null, 'm1');
    expect(() => view.setPositionalAttribute(1, -1, 0)).toThrow();
    expect(() => view.setPositionalAttribute(1, 1.5, 0)).toThrow();
  });

  it('clear() resets the entity overlay and preserves the source allocator floor', () => {
    const store = makeStore(4);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    editor.addEntity('IFCCARTESIANPOINT', [[0, 0, 0]]);
    editor.removeEntity(1);
    view.clear();

    expect(view.getNewEntities()).toEqual([]);
    expect(view.isDeleted(1)).toBe(false);
    expect(view.peekNextExpressId()).toBe(5);
  });

  // Regression: previously the editor latched `seeded=true` once, so after
  // `view.clear()` the next addEntity would allocate from 1 and collide with
  // existing source ids. Re-seeding on every add prevents this.
  it('addEntity after view.clear() re-seeds and avoids id collisions', () => {
    const store = makeStore(10);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    view.clear();
    const ref = editor.addEntity('IFCCARTESIANPOINT', [[0, 0, 0]]);

    expect(ref.expressId).toBe(11);
    expect(ref.expressId).toBeGreaterThan(10);
  });

  it('addEntity rejects empty / non-string / non-IFC type names', () => {
    const store = makeStore(5);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    // empty string
    expect(() => editor.addEntity('', [])).toThrow(/empty/);
    // whitespace-only string also counts as empty
    expect(() => editor.addEntity('   ', [])).toThrow(/empty/);
    // non-string
    expect(() => editor.addEntity(undefined as unknown as string, [])).toThrow(/string/);
    // not an IFC name
    expect(() => editor.addEntity('Wall', [])).toThrow(/IFC entity name/);
    expect(() => editor.addEntity('SomeRandomThing', [])).toThrow(/IFC entity name/);
  });

  it('addEntity accepts both PascalCase and UPPERCASE IFC names', () => {
    const store = makeStore(5);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);
    expect(() => editor.addEntity('IfcWall', [])).not.toThrow();
    expect(() => editor.addEntity('IFCRECTANGLEPROFILEDEF', [])).not.toThrow();
  });

  // Regression: github.com/LTplus-AG/ifc-lite/issues/4239
  // The watermark is seeded once at construction from a scan of
  // store.entityIndex.byId. If the store grows afterward (lazy index
  // hydration finishing late, or a federated merge adding entities) without
  // StoreEditor being reconstructed, the next addEntity() must notice the
  // collision and refresh the watermark — or it hands out an id that's
  // already taken, producing two records with the same STEP id on export.
  it('addEntity refreshes a stale watermark when the store grows after construction (#4239)', () => {
    const store = makeStore(10);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    // Grow the store's byId AFTER construction — this is what a late
    // hydration or federated merge looks like. StoreEditor's watermark
    // (seeded at 10, the max at construction time) doesn't know id 11
    // now exists.
    // `makeStore` builds a real Map; `MutationEntityByIdIndex` deliberately
    // exposes only the read methods, so reach the concrete map to grow it.
    (store.entityIndex.byId as Map<number, MutationEntityRef>).set(11, {
      expressId: 11,
      type: 'IFCWALL',
      byteOffset: 0,
      byteLength: 1,
      lineNumber: 11,
    });

    const ref = editor.addEntity('IFCDIRECTION', [[0, 0, 1]]);

    // Without the guard, addEntity would silently hand back id 11 again —
    // a duplicate STEP entity number. The guard must notice the collision
    // against the now-grown byId and reallocate above it.
    expect(ref.expressId).not.toBe(11);
    expect(ref.expressId).toBeGreaterThan(11);

    // The new entity must not be recorded under the id that the
    // pre-existing (post-hydration) store entity #11 already owns.
    expect(editor.getNewEntity(11)).toBeNull();
  });

  // Companion ordinary-path check: when the store does NOT grow after
  // construction, the guard's `if` is false and the watermark from
  // construction stands untouched — addEntity must still return 11. This
  // proves the test above discriminates the guard's specific collision
  // condition rather than failing for any unrelated reason.
  it('addEntity returns the expected next id when the store does not grow after construction', () => {
    const store = makeStore(10);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    const ref = editor.addEntity('IFCDIRECTION', [[0, 0, 1]]);

    expect(ref.expressId).toBe(11);
  });

  it('addEntity routes through a registered normalizer (canonical name + registry check)', async () => {
    const { setEntityTypeNormalizer } = await import('../src/store-editor.js');
    const store = makeStore(5);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);
    // Normalizer that accepts only IFCWALL / IfcWall and reports
    // canonical PascalCase. Returning "" signals "not in registry".
    setEntityTypeNormalizer((t) => {
      const upper = t.toUpperCase();
      if (upper === 'IFCWALL') return 'IfcWall';
      return '';
    });
    try {
      const ref = editor.addEntity('IFCWALL', []);
      expect(ref.type).toBe('IfcWall');
      expect(() => editor.addEntity('IfcWal', [])).toThrow(/registry/);
    } finally {
      setEntityTypeNormalizer(null);
    }
  });

  it('getEntityType ignores orphan retypes and normalizes source/deferred types (#4857)', () => {
    const store = makeStore(2, [8]);
    const view = new MutablePropertyView(null, 'm1');
    view.setEntityType(999, 'IfcColumn');
    const editor = new StoreEditor(store, view);
    expect(editor.getEntityType(999)).toBeUndefined();
    expect(editor.getEntityType(1)).toBe('IfcWall');
    expect(editor.getEntityType(8)).toBe('IfcPropertySingleValue');
  });

  it('snapshots nested arrays and plain-object markers on write in addEntity and setPositionalAttribute (#13360 review 4906226989, code review round 15 finding 3)', () => {
    const store = makeStore(5);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    const innerStyles = ['#27'];
    const styles = [innerStyles];
    const marker = { literal: '#9' };
    const created = editor.addEntity('IfcStyledItem', [null, styles, marker]);

    innerStyles.push('#28');
    styles.push(['#29']);
    marker.literal = '#99';

    const readAttrs = view.readNewEntity(created.expressId)?.attributes;
    expect(readAttrs).toEqual([null, [['#27']], { literal: '#9' }]);
    expect(readAttrs?.[2]).toEqual({ literal: '#9' });
    const getAttrs = view.getNewEntity(created.expressId)?.attributes;
    expect(getAttrs).toEqual([null, [['#27']], { literal: '#9' }]);
    expect(getAttrs?.[2]).not.toBe(marker);
    expect(Array.from(view.getNewEntitiesReferencing(28))).toEqual([]);
    expect(Array.from(view.getNewEntitiesReferencing(29))).toEqual([]);
    expect(Array.from(view.getNewEntitiesReferencing(27)).map(e => e.expressId)).toEqual([created.expressId]);

    const posInner = ['#27'];
    const posMarker = { literal: '#9' };
    const typedValues = [0.5];
    const typedMarker = { typed: { type: 'IfcNormalisedRatioMeasure', value: typedValues } };
    const posOuter: IfcAttributeValue[] = [posInner, posMarker, typedMarker];
    editor.setPositionalAttribute(1, 1, posOuter);

    posInner.push('#28');
    posOuter.push(['#29']);
    posMarker.literal = '#99';
    typedValues.push(0.9);
    typedMarker.typed.type = 'IfcLengthMeasure';

    const storedPos = view.getPositionalMutationsForEntity(1)?.get(1) as unknown[];
    expect(storedPos).toEqual([['#27'], { literal: '#9' }, { typed: { type: 'IfcNormalisedRatioMeasure', value: [0.5] } }]);
    expect(storedPos[1]).not.toBe(posMarker);
    expect(storedPos[2]).not.toBe(typedMarker);
    expect((storedPos[2] as { typed: { value: number[] } }).typed.value).not.toBe(typedValues);
    expect(view.getAttributeOverrideReferenceCandidates(28)).not.toContain(1);
    expect(view.getAttributeOverrideReferenceCandidates(29)).not.toContain(1);
    expect(view.getAttributeOverrideReferenceCandidates(27)).toContain(1);

    const mutationInner = ['#30'];
    const mutationMarker = { literal: '#32' };
    const mutation = view.setPositionalAttribute(2, 1, [mutationInner, mutationMarker]);
    const newValue = mutation.newValue as [string[], { literal: string }];
    newValue[0].push('#31');
    newValue[1].literal = '#33';
    expect(view.getPositionalMutationsForEntity(2)?.get(1)).toEqual([['#30'], { literal: '#32' }]);
    expect(view.getAttributeOverrideReferenceCandidates(31)).not.toContain(2);
  });

  it('snapshots null-prototype, aliased and cyclic plain objects while leaving non-plain objects untouched (#13360 code review round 15 finding 3)', () => {
    const view = new MutablePropertyView(null, 'm1');

    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { literal: '#9' });
    const shared = { literal: '#12' };
    const cyclicObj: Record<string, unknown> = { items: [] as unknown[] };
    cyclicObj.self = cyclicObj;
    (cyclicObj.items as unknown[]).push(cyclicObj);
    const date = new Date(0);

    view.setPositionalAttribute(1, 0, [
      nullProto as unknown as IfcAttributeValue,
      [shared, shared],
      cyclicObj as unknown as IfcAttributeValue,
      date as unknown as IfcAttributeValue,
    ]);
    nullProto.literal = '#99';
    shared.literal = '#88';

    const stored = view.getPositionalMutationsForEntity(1)?.get(0) as unknown[];
    const storedNullProto = stored[0] as Record<string, unknown>;
    expect(Object.getPrototypeOf(storedNullProto)).toBeNull();
    expect(storedNullProto).not.toBe(nullProto);
    expect(storedNullProto.literal).toBe('#9');

    const storedPair = stored[1] as Array<{ literal: string }>;
    expect(storedPair[0]).toEqual({ literal: '#12' });
    expect(storedPair[0]).not.toBe(shared);
    expect(storedPair[0]).toBe(storedPair[1]);

    const storedCyclic = stored[2] as Record<string, unknown>;
    expect(storedCyclic).not.toBe(cyclicObj);
    expect(storedCyclic.self).toBe(storedCyclic);
    expect((storedCyclic.items as unknown[])[0]).toBe(storedCyclic);

    expect(stored[3]).toBe(date);
  });

  it('keeps mutation history isolated when caller mutates returned setPositionalAttribute mutation (#13360 review 4906664673)', () => {
    const view = new MutablePropertyView(null, 'm1');

    const first = view.setPositionalAttribute(2, 1, [['#30'], { literal: '#32' }]);
    const firstNew = first.newValue as [string[], { literal: string }];
    firstNew[0].push('#31');
    firstNew[1].literal = '#33';
    first.attributeName = '@99';

    expect(view.getPositionalMutationsForEntity(2)?.get(1)).toEqual([['#30'], { literal: '#32' }]);
    expect(view.getAttributeOverrideReferenceCandidates(31)).not.toContain(2);

    const historyAfterFirst = view.getMutations();
    expect(historyAfterFirst).toHaveLength(1);
    expect(historyAfterFirst[0]).not.toBe(first);
    expect(historyAfterFirst[0].id).toBe(first.id);
    expect(historyAfterFirst[0].attributeName).toBe('@1');
    expect(historyAfterFirst[0].newValue).toEqual([['#30'], { literal: '#32' }]);
    expect(view.getMutationsForEntity(2)[0].newValue).toEqual([['#30'], { literal: '#32' }]);

    const second = view.setPositionalAttribute(2, 1, [['#40'], { literal: '#42' }]);
    const secondOld = second.oldValue as [string[], { literal: string }];
    const secondNew = second.newValue as [string[], { literal: string }];
    secondOld[0].push('#39');
    secondOld[1].literal = '#38';
    secondNew[0].push('#41');
    secondNew[1].literal = '#43';

    const historyAfterSecond = view.getMutations();
    expect(historyAfterSecond).toHaveLength(2);
    expect(historyAfterSecond[1]).not.toBe(second);
    expect(historyAfterSecond[1].id).toBe(second.id);
    expect(historyAfterSecond[1].oldValue).toEqual([['#30'], { literal: '#32' }]);
    expect(historyAfterSecond[1].newValue).toEqual([['#40'], { literal: '#42' }]);
    expect(view.getPositionalMutationsForEntity(2)?.get(1)).toEqual([['#40'], { literal: '#42' }]);

    const skipped = view.setPositionalAttribute(3, 0, [['#50']], true);
    (skipped.newValue as string[][])[0].push('#51');
    expect(view.getMutations()).toHaveLength(2);
    expect(view.getPositionalMutationsForEntity(3)?.get(0)).toEqual([['#50']]);
  });

  it('createEntity and addEntity throw TypeError on non-array attributes without mutating state (#13360 code review round 15 finding 4)', () => {
    const store = makeStore(5);
    const view = new MutablePropertyView(null, 'm1');
    const editor = new StoreEditor(store, view);

    const state = () => [
      view.getNewEntityCount(),
      view.getMutationCount(),
      view.getMutationRevision(),
      view.peekNextExpressId(),
    ];
    const before = state();

    for (const bad of [null, undefined, '#1', 42, { literal: '#9' }]) {
      expect(() => view.createEntity('IfcWall', bad as unknown as IfcAttributeValue[])).toThrow(TypeError);
      expect(() => view.createEntity('IfcWall', bad as unknown as IfcAttributeValue[])).toThrow(/attributes must be an array/);
      expect(() => editor.addEntity('IfcWall', bad as unknown as IfcAttributeValue[])).toThrow(TypeError);
      expect(() => editor.addEntity('IfcWall', bad as unknown as IfcAttributeValue[])).toThrow(/StoreEditor\.addEntity: attributes must be an array/);
    }
    expect(state()).toEqual(before);
  });

  it('keeps setAttribute returned mutation, oldValue, and journal isolated (#13360 Neon r6 item 2, PRRT_kwDOQ3UF-87DjzhI)', () => {
    const view = new MutablePropertyView(null, 'm1');
    const returned = view.setAttribute(42, 'Name', 'Edited', 'Original');
    returned.attributeName = 'Description';
    returned.newValue = 'TamperedNew';
    returned.oldValue = 'TamperedOld';

    const history = view.getMutations();
    expect(history).toHaveLength(1);
    expect(history[0]).not.toBe(returned);
    expect(history[0].id).toBe(returned.id);
    expect(history[0].attributeName).toBe('Name');
    expect(history[0].newValue).toBe('Edited');
    expect(history[0].oldValue).toBe('Original');
    expect(view.getMutationsForEntity(42)[0].newValue).toBe('Edited');

    // Runtime-non-primitive value/oldValue passed to setAttribute are also snapshotted cleanly.
    const runtimeNew = { literal: '#10' } as unknown as string;
    const runtimeOld = { literal: '#9' } as unknown as string;
    const second = view.setAttribute(43, 'Name', runtimeNew, runtimeOld);
    (runtimeNew as unknown as { literal: string }).literal = '#99';
    (runtimeOld as unknown as { literal: string }).literal = '#88';
    (second.newValue as unknown as { literal: string }).literal = '#77';
    (second.oldValue as unknown as { literal: string }).literal = '#66';

    const attrStored = view.getAttributeMutationsForEntity(43);
    expect(attrStored).toEqual([{ name: 'Name', value: { literal: '#10' } }]);
    const secondHistory = view.getMutations()[1];
    expect(secondHistory).not.toBe(second);
    expect(secondHistory.newValue).toEqual({ literal: '#10' });
    expect(secondHistory.oldValue).toEqual({ literal: '#9' });

    const skipped = view.setAttribute(44, 'Name', 'Skipped', 'Prior', true);
    skipped.newValue = 'Mutated';
    expect(view.getMutations()).toHaveLength(2);
    expect(view.getAttributeMutationsForEntity(44)).toEqual([{ name: 'Name', value: 'Skipped' }]);
  });

  it('isolates later positional mutation oldValue from earlier getPositionalMutationsForEntity results (#13360 Neon r6 item 2)', () => {
    const view = new MutablePropertyView(null, 'm1');
    view.setPositionalAttribute(2, 1, [['#30'], { literal: '#32' }]);
    const earlier = view.getPositionalMutationsForEntity(2)!.get(1) as [string[], { literal: string }];

    const second = view.setPositionalAttribute(2, 1, [['#40'], { literal: '#42' }]);
    earlier[0].push('#999');
    earlier[1].literal = '#888';

    expect(second.oldValue).toEqual([['#30'], { literal: '#32' }]);
    expect(second.oldValue).not.toBe(earlier);
    const history = view.getMutations();
    expect(history[1].oldValue).toEqual([['#30'], { literal: '#32' }]);
    expect(history[1].oldValue).not.toBe(earlier);
    expect(history[1].oldValue).not.toBe(second.oldValue);
  });

  it('snapshots cross-realm plain objects and class-instance markers while keeping Date and Uint8Array untouched (#13360 Neon r6 item 2)', () => {
    const view = new MutablePropertyView(null, 'm1');

    const crossLiteral = vm.runInNewContext('({ literal: "#9" })') as { literal: string };
    const crossReal = vm.runInNewContext('({ real: 0.5 })') as { real: number };
    const crossTyped = vm.runInNewContext('({ typed: { type: "IfcNormalisedRatioMeasure", value: [0.5] } })') as {
      typed: { type: string; value: number[] };
    };
    const crossPlain = vm.runInNewContext('({ nested: ["#10"] })') as { nested: string[] };

    class LiteralMarker {
      constructor(public literal: string) {}
    }
    class RealGetterMarker {
      #inner = 0.25;
      get real(): number { return this.#inner; }
      set real(next: number) { this.#inner = next; }
    }
    class TypedPayload {
      constructor(public type: string, public value: number[]) {}
    }
    class TypedMarker {
      constructor(public typed: TypedPayload) {}
    }

    const literalInst = new LiteralMarker('#11');
    const realInst = new RealGetterMarker();
    const typedPayload = new TypedPayload('IfcLineIndex', [1, 2]);
    const typedInst = new TypedMarker(typedPayload);
    const date = new Date(0);
    const crossDate = vm.runInNewContext('new Date(0)') as Date;
    const bytes = new Uint8Array([1, 2, 3]);

    const first = view.setPositionalAttribute(5, 0, [
      crossLiteral,
      crossReal,
      crossTyped,
      crossPlain as unknown as IfcAttributeValue,
      literalInst,
      realInst,
      typedInst,
      date as unknown as IfcAttributeValue,
      crossDate as unknown as IfcAttributeValue,
      bytes as unknown as IfcAttributeValue,
    ]);

    crossLiteral.literal = '#99';
    crossReal.real = 0.99;
    crossTyped.typed.type = 'IfcLengthMeasure';
    crossTyped.typed.value.push(0.99);
    crossPlain.nested.push('#99');
    literalInst.literal = '#88';
    realInst.real = 0.88;
    typedPayload.type = 'IfcArcIndex';
    typedPayload.value.push(3);

    const stored = view.getPositionalMutationsForEntity(5)!.get(0) as unknown[];
    expect(stored[0]).toEqual({ literal: '#9' });
    expect(stored[0]).not.toBe(crossLiteral);
    expect(stored[1]).toEqual({ real: 0.5 });
    expect(stored[1]).not.toBe(crossReal);
    expect(stored[2]).toEqual({ typed: { type: 'IfcNormalisedRatioMeasure', value: [0.5] } });
    expect(stored[2]).not.toBe(crossTyped);
    expect(stored[3]).toEqual({ nested: ['#10'] });
    expect(stored[3]).not.toBe(crossPlain);
    expect(stored[4]).toEqual({ literal: '#11' });
    expect(stored[4]).not.toBe(literalInst);
    expect(stored[5]).toEqual({ real: 0.25 });
    expect(stored[5]).not.toBe(realInst);
    expect(stored[6]).toEqual({ typed: { type: 'IfcLineIndex', value: [1, 2] } });
    expect(stored[6]).not.toBe(typedInst);
    expect(stored[7]).toBe(date);
    expect(stored[8]).toBe(crossDate);
    expect(stored[9]).toBe(bytes);

    // Earlier getPositionalMutationsForEntity markers must not alias later mutation oldValue either.
    const second = view.setPositionalAttribute(5, 0, [null]);
    (stored[0] as { literal: string }).literal = '#77';
    (stored[4] as { literal: string }).literal = '#66';
    (stored[6] as { typed: { value: number[] } }).typed.value.push(99);
    expect((first.newValue as unknown[])[0]).toEqual({ literal: '#9' });
    expect((second.oldValue as unknown[])[0]).toEqual({ literal: '#9' });
    expect((second.oldValue as unknown[])[4]).toEqual({ literal: '#11' });
    expect((second.oldValue as unknown[])[6]).toEqual({ typed: { type: 'IfcLineIndex', value: [1, 2] } });
    expect((view.getMutations()[1].oldValue as unknown[])[6]).toEqual({ typed: { type: 'IfcLineIndex', value: [1, 2] } });

    // Also verify createEntity snapshots cross-realm and class-instance markers.
    const crossCreated = vm.runInNewContext('({ literal: "#12" })') as { literal: string };
    const instCreated = new LiteralMarker('#13');
    const created = view.createEntity('IfcStyledItem', [null, [crossCreated, instCreated], null]);
    crossCreated.literal = '#91';
    instCreated.literal = '#92';
    expect(view.readNewEntity(created.expressId)?.attributes[1]).toEqual([{ literal: '#12' }, { literal: '#13' }]);
  });

  it('keeps non-plain built-in typed payloads (Map, Set, RegExp) by reference (#13360 code review round 19 nit 3)', () => {
    const view = new MutablePropertyView(null, 'm1');
    const map = new Map([['a', 1]]);
    const set = new Set([1, 2]);
    const regex = /abc/g;
    const crossMap = vm.runInNewContext('new Map([["k", 2]])') as Map<string, number>;
    const crossSet = vm.runInNewContext('new Set([3, 4])') as Set<number>;
    class TypedWrapper {
      constructor(public typed: unknown) {}
    }
    const wrappedMap = new TypedWrapper(map);
    const expandoMap = Object.assign(new Map([['x', 9]]), { real: 1 });

    view.setPositionalAttribute(
      7,
      0,
      [{ typed: map }, { typed: set }, { typed: regex }, { typed: crossMap }, { typed: crossSet }, wrappedMap, expandoMap] as unknown as IfcAttributeValue,
    );

    const stored = view.getPositionalMutationsForEntity(7)!.get(0) as unknown[];
    expect((stored[0] as { typed: unknown }).typed).toBe(map);
    expect((stored[1] as { typed: unknown }).typed).toBe(set);
    expect((stored[2] as { typed: unknown }).typed).toBe(regex);
    expect((stored[3] as { typed: unknown }).typed).toBe(crossMap);
    expect((stored[4] as { typed: unknown }).typed).toBe(crossSet);
    expect(stored[5]).not.toBe(wrappedMap);
    expect((stored[5] as { typed: unknown }).typed).toBe(map);
    expect(stored[6]).toBe(expandoMap);
  });

  it('keeps Object.create(base) by reference while copying cross-realm plain objects (#13360 code review round 19 nit 4)', () => {
    const view = new MutablePropertyView(null, 'm1');
    const nullProtoBase = Object.assign(Object.create(null), { inherited: 'keep' }) as { inherited: string };
    const derivedFromNullProto = Object.assign(Object.create(nullProtoBase), { own: [1] }) as { inherited: string; own: number[] };
    const plainBase = { inherited: 'plain' };
    const derivedFromPlain = Object.assign(Object.create(plainBase), { own: [2] }) as { inherited: string; own: number[] };
    const crossPlain = vm.runInNewContext('({ nested: ["#10"] })') as { nested: string[] };
    const crossNullProto = vm.runInNewContext('Object.assign(Object.create(null), { nested: ["#20"] })') as { nested: string[] };

    view.setPositionalAttribute(
      8,
      0,
      [derivedFromNullProto, derivedFromPlain, crossPlain, crossNullProto] as unknown as IfcAttributeValue,
    );

    crossPlain.nested.push('#99');
    crossNullProto.nested.push('#88');

    const stored = view.getPositionalMutationsForEntity(8)!.get(0) as unknown[];
    expect(stored[0]).toBe(derivedFromNullProto);
    expect((stored[0] as { inherited: string }).inherited).toBe('keep');
    expect(stored[1]).toBe(derivedFromPlain);
    expect((stored[1] as { inherited: string }).inherited).toBe('plain');
    expect(stored[2]).toEqual({ nested: ['#10'] });
    expect(stored[2]).not.toBe(crossPlain);
    expect(stored[3]).toEqual({ nested: ['#20'] });
    expect(stored[3]).not.toBe(crossNullProto);
    expect(Object.getPrototypeOf(stored[3])).toBeNull();
  });
});
