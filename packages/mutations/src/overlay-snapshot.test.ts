/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { StoreEditor } from './store-editor.js';
import { snapshotOverlay, restoreOverlay, OverlaySourceMismatchError } from './overlay-snapshot.js';
import { overlayRestoreCount } from './overlay-restores.js';
import type { OverlaySnapshotV1, OverlayRestoreOptions } from './overlay-snapshot-types.js';

const HASH = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const options = { sourceContentHash: HASH };
const compatibility = readFileSync(new URL('./fixtures/overlay-snapshot-v1.json', import.meta.url), 'utf8');
function dto(view: MutablePropertyView): OverlaySnapshotV1 { return JSON.parse(snapshotOverlay(view, options)) as OverlaySnapshotV1; }
function fixture() {
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor({ entityIndex: { byId: new Map() } }, view);
  const entity = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]);
  return { view, editor, id: entity.expressId };
}

describe('versioned overlay persistence (#8453)', () => {
  it('#14717 counts the restores of a view, not refused or discarded ones', () => {
    const saved = snapshotOverlay(fixture().view, options), { view } = fixture();
    expect(overlayRestoreCount(view)).toBe(0);
    expect(() => restoreOverlay(view, saved, options)).toThrow(/replace/);
    expect(() => view.runAtomic(draft => { restoreOverlay(draft, saved, { ...options, replace: true }); throw new Error('discard'); })).toThrow('discard');
    view.runAtomic(draft => draft.setAttribute(42, 'Name', 'Wall'));
    expect(overlayRestoreCount(view)).toBe(0);
    const seen: number[] = [];
    view.subscribeOverlayChanges(() => seen.push(overlayRestoreCount(view)));
    restoreOverlay(view, saved, { ...options, replace: true });
    expect(new Set(seen)).toEqual(new Set([1]));
    seen.length = 0;
    view.runAtomic(draft => restoreOverlay(draft, saved, { ...options, replace: true }));
    expect(overlayRestoreCount(view)).toBe(2);
    expect(new Set(seen)).toEqual(new Set([2]));
  });

  it('#14806 counts a restore on a prepared draft from its commit on, and takes it back with a rollback', () => {
    const saved = snapshotOverlay(fixture().view, options), { view } = fixture(), replace = { ...options, replace: true };
    restoreOverlay(view, saved, replace);
    const prepare = () => view.prepareAtomic(draft => { restoreOverlay(draft, saved, replace); restoreOverlay(draft, saved, replace); });
    const seen: number[] = [];
    view.subscribeOverlayChanges(() => seen.push(overlayRestoreCount(view)));
    const pending = prepare();
    expect(overlayRestoreCount(view)).toBe(1);
    pending.commit();
    pending.commit();
    expect(overlayRestoreCount(view)).toBe(3);
    expect(new Set(seen)).toEqual(new Set([3]));
    seen.length = 0;
    pending.rollback();
    expect(overlayRestoreCount(view)).toBe(1); // the edits of the first restore are back
    expect(new Set(seen)).toEqual(new Set([1]));
    prepare().commit();
    expect(overlayRestoreCount(view)).toBe(5); // 3 stood for other edits
    view.prepareAtomic(draft => draft.setAttribute(42, 'Name', 'Wall')).commit();
    expect(overlayRestoreCount(view)).toBe(5);
  });

  it('#14806 rejects prepared commit or rollback across an intervening identical restore', () => {
    const saved = snapshotOverlay(fixture().view, options), { view } = fixture(), replace = { ...options, replace: true };
    restoreOverlay(view, saved, replace);
    const beforeCommit = view.prepareAtomic(draft => { restoreOverlay(draft, saved, replace); });
    restoreOverlay(view, saved, replace);
    expect(() => beforeCommit.commit()).toThrow(/changed during a prepared transaction/);

    expect(() => view.prepareAtomic(draft => {
      restoreOverlay(view, saved, replace);
      restoreOverlay(draft, saved, replace);
    })).toThrow(/changed during a prepared transaction/);

    const beforeRollback = view.prepareAtomic(draft => { restoreOverlay(draft, saved, replace); });
    beforeRollback.commit();
    const afterCommit = overlayRestoreCount(view);
    restoreOverlay(view, saved, replace);
    const afterIntervening = overlayRestoreCount(view);
    expect(afterIntervening).toBeGreaterThan(afterCommit);
    expect(() => beforeRollback.rollback()).toThrow(/changed after the prepared transaction committed/);
    expect(overlayRestoreCount(view)).toBe(afterIntervening);
  });

  it('#12464 atomically restores entity collections without cloning live map metadata', () => {
    const { view, id } = fixture();
    view.setAttribute(42, 'Name', 'Edited wall', 'Old wall');
    const saved = snapshotOverlay(view, options);
    const target = new MutablePropertyView(null, 'm');
    const clone = globalThis.structuredClone;
    const spy = vi.spyOn(globalThis, 'structuredClone').mockImplementation((value, options) => {
      if (value instanceof Map) expect(Object.keys(value)).toEqual([]);
      return clone(value, options);
    });

    const draft = (() => {
      try {
        return target.runAtomic(draft => {
          restoreOverlay(draft, saved, options);
          return draft;
        });
      } finally { spy.mockRestore(); }
    })();
    draft.getNewEntity(id)!.attributes[1] = 0;
    expect(Array.from(target.getNewEntitiesOfType('IFCCOLOURRGB'), row => row.attributes)).toEqual([[null, 1, 0, 0]]);
    expect(target.getAttributeMutationsForEntity(42)).toEqual([{ name: 'Name', value: 'Edited wall' }]);
  });

  it('restores the committed v1 format and rebuilds class lookup/allocator', () => {
    const view = new MutablePropertyView(null, 'm');
    restoreOverlay(view, compatibility, options);
    expect(Array.from(view.getNewEntitiesOfType('IFCWALL'), row => row.expressId)).toEqual([42]);
    expect(view.getPropertyValue(42, 'Pset:Persistence', 'Fire:Rating')).toBe('REI60');
    expect(view.createEntity('IFCWALL', []).expressId).toBe(43);
  });

  it('preserves skip-history logical targets and nonfinite nested attribute/quantity values', () => {
    const { view, id } = fixture();
    view.setProperty(id, 'Pset:A', 'Name:B', 'persisted', PropertyValueType.String, undefined, true);
    view.setQuantity(id, 'Qto:A', 'Length:B', Infinity, QuantityType.Length, undefined, true);
    view.setPositionalAttribute(id, 1, [{ real: NaN }, { typed: { type: 'IfcReal', value: -Infinity } }, -0], true);
    const json = snapshotOverlay(view, options), copy = new MutablePropertyView(null, 'm');
    restoreOverlay(copy, json, options);
    expect(dto(copy).state.properties[0].slice(0, 3)).toEqual([id, 'Pset:A', 'Name:B']);
    expect(copy.getPropertyValue(id, 'Pset:A', 'Name:B')).toBe('persisted');
    expect(copy.getQuantityMutation(id, 'Qto:A', 'Length:B')?.value).toBe(Infinity);
    const values = copy.getPositionalMutationsForEntity(id)?.get(1);
    expect(values).toEqual([{ real: NaN }, { typed: { type: 'IfcReal', value: -Infinity } }, -0]);
    expect(copy.getMutations()).toEqual(view.getMutations());
  });

  it('preserves forgotten rows through restore and undo-of-delete, including colon names', () => {
    const { view, id } = fixture();
    view.setProperty(id, 'Custom:A', 'Fire:B', 'yes');
    const parked = structuredClone(view.getNewEntity(id)!);
    view.deleteEntity(id);
    const copy = new MutablePropertyView(null, 'm');
    restoreOverlay(copy, snapshotOverlay(view, options), options);
    expect(copy.getEffectiveChanges()).toHaveLength(0);
    copy.restoreNewEntity(parked);
    expect(copy.getPropertyValue(id, 'Custom:A', 'Fire:B')).toBe('yes');
    expect(dto(copy).state.properties[0].slice(0, 3)).toEqual([id, 'Custom:A', 'Fire:B']);
    expect(copy.peekNextExpressId()).toBeGreaterThan(id);
  });

  it('retains redo IDs, groups and parked creations after undoing a creation (#8453)', () => {
    const { view, id } = fixture();
    view.setProperty(id, 'Custom:A', 'Fire:B', 'yes');
    const ids = view.getMutations().map(row => row.id);
    const parked = structuredClone(view.getNewEntity(id)!);
    view.deleteEntity(id);
    const history = { undo: [], redo: ids, groups: ids.map(id => [id, 'creation'] as [string, string]), parked: [parked] };
    const copy = new MutablePropertyView(null, 'm');
    const result = restoreOverlay(copy, snapshotOverlay(view, { ...options, history }), options);
    expect(result.historyDroppedReason).toBeUndefined();
    expect(result.history).toEqual(history);
    copy.restoreNewEntity(result.history!.parked[0]);
    expect(copy.isDeleted(id)).toBe(false);
    expect(copy.getNewEntity(id)).toEqual(parked);
    expect(copy.getPropertyValue(id, 'Custom:A', 'Fire:B')).toBe('yes');
    expect(copy.getMutations().some(row => row.id === ids[0] && row.type === 'CREATE_ENTITY')).toBe(true);
  });

  it.each(['mutation-id', 'creation-entity'])('drops ambiguous %s history across active and forgotten journals (#8453)', kind => {
    const { view, id } = fixture(), creation = structuredClone(view.getMutations()[0]);
    const parked = structuredClone(view.getNewEntity(id)!);
    view.deleteEntity(id);
    const history = { undo: [], redo: [creation.id], groups: [], parked: [parked] };
    const snapshot = JSON.parse(snapshotOverlay(view, { ...options, history })) as OverlaySnapshotV1;
    snapshot.journal.push({ ...creation, id: kind === 'mutation-id' ? creation.id : creation.id + '-second' });
    const copy = new MutablePropertyView(null, 'm');
    const result = restoreOverlay(copy, JSON.stringify(snapshot), options);
    expect(result.history).toBeUndefined();
    expect(result.historyDroppedReason).toMatch(/duplicate mutation ID|unique create record/);
    expect(copy.isDeleted(id)).toBe(true);
    expect(copy.getNewEntity(id)).toBeNull();
  });

  it('keeps whole-set undo/redo usable after JSON restore', () => {
    const { view, id } = fixture();
    view.setProperty(id, 'Pset:A', 'First:B', 'before');
    const edit = view.createPropertySet(id, 'Pset:A', [{ name: 'Second:C', value: 'after' }]);
    const copy = new MutablePropertyView(null, 'm');
    restoreOverlay(copy, snapshotOverlay(view, options), options);
    const restored = copy.getMutations().find(row => row.id === edit.id)!;
    copy.restoreSetOverlay(restored.setOverlay!.before);
    expect(copy.getPropertyValue(id, 'Pset:A', 'First:B')).toBe('before');
    copy.restoreSetOverlay(restored.setOverlay!.after);
    expect(copy.getPropertyValue(id, 'Pset:A', 'Second:C')).toBe('after');
    expect(() => snapshotOverlay(copy, options)).not.toThrow();
  });

  it('rejects mismatched sources atomically and leaves pending transactions valid', () => {
    const { view } = fixture(), before = dto(view);
    const pending = view.prepareAtomic(draft => draft.createEntity('IFCWALL', []));
    const revision = view.getMutationRevision();
    expect(() => restoreOverlay(view, compatibility, { sourceContentHash: 'sha256:' + 'a'.repeat(64), replace: true })).toThrow(OverlaySourceMismatchError);
    expect(dto(view).state).toEqual(before.state);
    expect(view.getMutationRevision()).toBe(revision);
    expect(() => pending.validate()).not.toThrow();
  });

  it('requires explicit replacement, retains the high watermark, and invalidates old drafts', () => {
    const { view } = fixture(); view.setExpressIdWatermark(500);
    const pending = view.prepareAtomic(draft => draft.createEntity('IFCWALL', []));
    expect(() => restoreOverlay(view, compatibility, options)).toThrow(/replace/);
    expect(() => restoreOverlay(view, compatibility, { ...options, replace: 'true' } as unknown as OverlayRestoreOptions)).toThrow(/replace/);
    restoreOverlay(view, compatibility, { ...options, replace: true });
    expect(view.peekNextExpressId()).toBe(501);
    expect(() => pending.validate()).toThrow(/changed/);
    expect(Array.from(view.getNewEntitiesOfType('IFCWALL'), row => row.expressId)).toEqual([42]);
  });

  it.each(['version', 'oversize', 'malformed', 'duplicate', 'unit', 'set-member'])('refuses %s before any publication', kind => {
    const { view } = fixture(), before = dto(view), revision = view.getMutationRevision();
    const bad = JSON.parse(compatibility) as OverlaySnapshotV1;
    let json = compatibility, maxBytes = 64 * 1024 * 1024;
    if (kind === 'version') { json = compatibility.replace('"version": 1', '"version": 2'); }
    if (kind === 'oversize') maxBytes = 2;
    if (kind === 'malformed') { bad.state.properties[0][0] = -1; json = JSON.stringify(bad); }
    if (kind === 'unit') { Object.assign(bad.state.properties[0][3], { unit: [] }); json = JSON.stringify(bad); }
    if (kind === 'set-member') { Object.assign(bad.state.createdSets.property[0][1].properties[0], { value: {} }); json = JSON.stringify(bad); }
    if (kind === 'duplicate') { bad.state.createdEntities.push(bad.state.createdEntities[0]); json = JSON.stringify(bad); }
    expect(() => restoreOverlay(view, json, { ...options, maxBytes, replace: true })).toThrow();
    expect(dto(view).state).toEqual(before.state);
    expect(view.getMutationRevision()).toBe(revision);
  });

  it('drops the entire invalid host history but keeps the valid edits', () => {
    const { view } = fixture();
    const history = { undo: ['missing'], redo: [], groups: [], parked: [] };
    const copy = new MutablePropertyView(null, 'm');
    const result = restoreOverlay(copy, snapshotOverlay(view, { ...options, history }), options);
    expect(result.history).toBeUndefined();
    expect(result.historyDroppedReason).toMatch(/missing/);
    expect(copy.getNewEntities().length).toBe(1);
  });

  it('returns valid host history detached from the live journal and source options', () => {
    const { view } = fixture(), ids = view.getMutations().map(row => row.id);
    const history = { undo: ids, redo: [], groups: ids.map(id => [id, 'batch'] as [string, string]), parked: [] };
    const copy = new MutablePropertyView(null, 'm');
    const result = restoreOverlay(copy, snapshotOverlay(view, { ...options, history }), options);
    expect(result.history).toEqual(history);
    history.undo.length = 0;
    expect(result.history?.undo).toHaveLength(1);
  });

  it('supports asynchronous work on an escaped detached draft without a new fork API', async () => {
    const { view, id } = fixture();
    const fork = view.prepareAtomic(draft => draft).result;
    await Promise.resolve();
    fork.setPositionalAttribute(id, 1, 0.25);
    const copy = new MutablePropertyView(null, 'm');
    restoreOverlay(copy, snapshotOverlay(fork, options), options);
    expect(copy.getPositionalMutationsForEntity(id)?.get(1)).toBe(0.25);
    expect(view.getPositionalMutationsForEntity(id)).toBeNull();
  });
});

it('#8453 refuses a sampled 64-bit cache fingerprint as source identity', () => {
  const view = new MutablePropertyView(null, 'm');
  expect(() => snapshotOverlay(view, { sourceContentHash: '0123456789abcdef' })).toThrow(/full source/);
});

it.each([
  { __nonFiniteNumber: 'NaN' },
  { __nonFiniteNumber: 'Infinity', label: 'literal extension data' },
  { __overlayLiteral: ['a', 'b'] },
])('#8453 preserves marker-shaped JSON in additive journal metadata', portableNote => {
  const { view } = fixture();
  const annotated = Object.assign(view.getMutations()[0], { portableNote });
  const copy = new MutablePropertyView(null, 'm');
  restoreOverlay(copy, snapshotOverlay(view, options), options);
  expect((copy.getMutations()[0] as typeof annotated).portableNote).toEqual(portableNote);
  expect(dto(copy).journal).toEqual(dto(view).journal);
});

it('checks a detached redo inverse in the class restored by the earlier redo (#15337)', () => {
  const view = new MutablePropertyView(null, 'm');
  const model = { schemaVersion: 'IFC4', entityIndex: { byId: new Map() } };
  const editor = new StoreEditor(model, view);
  const wall = editor.addEntity('IfcWall', []);
  const retype = view.setEntityType(wall.expressId, 'IfcDoor');
  const prior = view.setPositionalAttribute(wall.expressId, 10, '.DOOR.');
  const named = view.setAttribute(wall.expressId, 'PredefinedType', 'USERDEFINED');
  const snapshot = dto(view);
  snapshot.state.retypes = [];
  snapshot.state.attributes = [];
  const steps = [named.id, prior.id, retype.id];
  for (const row of snapshot.journal) if (steps.includes(row.id)) row.undone = true;
  snapshot.history = { undo: [], redo: steps, groups: [], parked: [] };

  const restored = new MutablePropertyView(null, 'm');
  new StoreEditor(model, restored);
  expect(restoreOverlay(restored, JSON.stringify(snapshot), options).history, 'redo restores Door before replaying its attribute edits')
    .toEqual(snapshot.history);
  expect(restored.getAttributeSlotNames(wall.expressId)?.[8]).toBe('PredefinedType');
});

it.each(['IfcWall', 'IfcPrivateAuthoringTest'])('restores deleted %s edits using the forgotten creation record (#15337)', type => {
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor({ schemaVersion: 'IFC4', entityIndex: { byId: new Map() } }, view);
  const created = editor.addEntity(type, []);
  view.setAttribute(created.expressId, 'Name', 'Deleted wall');
  view.setPositionalAttribute(created.expressId, 5, null);
  view.deleteEntity(created.expressId);

  const snapshot = snapshotOverlay(view, options), restored = new MutablePropertyView(null, 'm');
  expect(() => restoreOverlay(restored, snapshot, options), 'recover a forgotten product without host history').not.toThrow();
  const forgotten = dto(restored).state.forgotten.find(row => row.expressId === created.expressId);
  expect(forgotten?.rows?.attributes[0]?.[2].value).toBe('Deleted wall');
  expect(forgotten?.rows?.positional).toEqual([[5, null]]);
});

it('keeps both attributes when a retype follows edits with an unknown layout (#15337)', () => {
  const model = { schemaVersion: 'IFC4', entityIndex: { byId: new Map() } };
  const from = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(model, from);
  const id = editor.addEntity('IfcPrivateAuthoringTest', []).expressId;
  const positional = from.setPositionalAttribute(id, 8, '.MOVABLE.');
  const named = from.setAttribute(id, 'PredefinedType', 'STANDARD');
  const retype = from.setEntityType(id, 'IfcWall');
  const history = { undo: [positional.id, named.id, retype.id], redo: [], groups: [], parked: [] };
  const json = snapshotOverlay(from, { ...options, history });
  for (const legacy of [false, true]) {
    const snapshot = JSON.parse(json) as OverlaySnapshotV1;
    if (legacy) delete snapshot.state.attributeRows;
    const restored = new MutablePropertyView(null, 'm');
    new StoreEditor(model, restored);
    expect(restoreOverlay(restored, JSON.stringify(snapshot), options).history).toEqual(history);
    expect(restored.getPositionalMutationsForEntity(id)?.get(8)).toBe('.MOVABLE.');
    expect(restored.getAttributeMutationsForEntity(id)[0]?.value).toBe('STANDARD');
  }
});

it('clears no positional slot on a created entity when no schema source is bound, and clears the schema-exact slot when bound (#15337)', () => {
  // Without setAttributeSource, schema version is unknown (e.g. IFC2X3 vs IFC4 have different IfcApproval slot orders):
  // editing Name must not guess IFC4 and drop an unrelated slot.
  const unbound = new MutablePropertyView(null, 'm');
  const created = unbound.createEntity('IfcApproval', []).expressId;
  unbound.setPositionalAttribute(created, 0, 'slot0');
  unbound.setPositionalAttribute(created, 1, 'slot1');
  unbound.setPositionalAttribute(created, 5, 'slot5');
  unbound.setAttribute(created, 'Name', 'Approved');
  expect(unbound.getPositionalMutationsForEntity(created)?.get(0)).toBe('slot0');
  expect(unbound.getPositionalMutationsForEntity(created)?.get(1)).toBe('slot1');
  expect(unbound.getPositionalMutationsForEntity(created)?.get(5)).toBe('slot5');

  // With an IFC2X3 store bound, IfcApproval.Name is slot 5, so slot 5 is cleared while slot 1 stays intact.
  const ifc2x3 = new MutablePropertyView(null, 'm');
  new StoreEditor({ schemaVersion: 'IFC2X3', entityIndex: { byId: new Map() } }, ifc2x3);
  const created2x3 = ifc2x3.createEntity('IfcApproval', []).expressId;
  ifc2x3.setPositionalAttribute(created2x3, 0, 'slot0');
  ifc2x3.setPositionalAttribute(created2x3, 1, 'slot1');
  ifc2x3.setPositionalAttribute(created2x3, 5, 'slot5');
  ifc2x3.setAttribute(created2x3, 'Name', 'Approved');
  expect(ifc2x3.getPositionalMutationsForEntity(created2x3)?.get(0)).toBe('slot0');
  expect(ifc2x3.getPositionalMutationsForEntity(created2x3)?.get(1)).toBe('slot1');
  expect(ifc2x3.getPositionalMutationsForEntity(created2x3)?.has(5)).toBe(false);
});
