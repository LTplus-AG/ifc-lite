// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { MutablePropertyView, recordsInEffect, restoreOverlay, snapshotOverlay, type OverlaySnapshotV1 } from './index.js';

const options = { sourceContentHash: 'a'.repeat(64), schema: 'IFC4' };
const fresh = () => new MutablePropertyView(null, 'm');
/** The choice in effect: that of the class change, or else the named edit. */
const sessionChoice = (view: MutablePropertyView): string | undefined => view.getEntityTypeMutation(20)?.predefinedType
  ?? view.getAttributeMutationsForEntity(20).find(row => row.name === 'PredefinedType')?.value;
function save(view: MutablePropertyView): OverlaySnapshotV1 {
  const history = { undo: view.getMutations().map(row => row.id), redo: [], groups: [], parked: [] };
  return JSON.parse(snapshotOverlay(view, { ...options, history }));
}

function mutateField(target: unknown, key: string, value: unknown): void {
  if (target && typeof target === 'object') Reflect.set(target, key, value);
}

it('changing returned edits cannot rewrite the saved class or its undo choices (#15380, #15403)', () => {
  const view = fresh();
  view.setAttribute(20, 'PredefinedType', 'PARAPET');
  const retype = view.setEntityType(20, 'IfcSlab', 'FLOOR', 'IfcWall');
  const named = view.setAttribute(20, 'PredefinedType', 'ROOF');

  retype.entityType = 'IfcColumn';
  const retypeBefore = Reflect.get(retype, 'predefinedBefore');
  const namedBefore = Reflect.get(named, 'predefinedBefore');
  if (retypeBefore && typeof retypeBefore === 'object') mutateField(Reflect.get(retypeBefore, 'named'), 'value', 'STANDARD');
  if (namedBefore && typeof namedBefore === 'object') mutateField(Reflect.get(namedBefore, 'type'), 'predefinedType', 'BASESLAB');

  expect(save(view).journal.slice(1)).toMatchObject([
    { entityType: 'IfcSlab', predefinedBefore: { named: { value: 'PARAPET' } } },
    { attributeName: 'PredefinedType', predefinedBefore: { type: { predefinedType: 'FLOOR' } } },
  ]);
});

it('replays a redone class choice after undo restored a named choice and the file class (#15380)', () => {
  const view = fresh();
  view.setAttribute(20, 'PredefinedType', 'STANDARD');
  view.setEntityType(20, 'IfcSlab', 'FLOOR', 'IfcWall');
  // A host without replayRecord writes back only the old class on undo.
  view.setEntityType(20, 'IfcWall', undefined, undefined, true);
  expect(view.getEntityTypeMutation(20)).toBeNull();
  expect(view.getAttributeMutationsForEntity(20)).toEqual([{ name: 'PredefinedType', value: 'STANDARD' }]);

  view.setEntityType(20, 'IfcSlab', 'FLOOR', undefined, true);
  const copy = fresh();
  copy.importMutations(view.exportMutations());
  expect(copy.getEntityTypeMutation(20)?.newType).toBe('IfcSlab');
  expect(sessionChoice(copy)).toBe('FLOOR');
});

it('removeTypeMutation clears carried choices and restores earlier or later named edits (#15380)', () => {
  // Slab ROOF -> Column -> removeTypeMutation must leave no carried ROOF behind.
  const carried = fresh();
  carried.setEntityType(20, 'IfcSlab', 'ROOF', 'IfcWall');
  carried.setEntityType(20, 'IfcColumn');
  carried.removeTypeMutation(20);
  expect(recordsInEffect(carried.getMutations())).toEqual([]);
  expect(carried.getEntityTypeMutation(20)).toBeNull();
  expect(carried.getAttributeMutationsForEntity(20)).toEqual([]);

  // PARAPET -> Slab ROOF -> Column -> removeTypeMutation must restore PARAPET, not keep ROOF.
  const earlier = fresh();
  const parapet = earlier.setAttribute(20, 'PredefinedType', 'PARAPET');
  earlier.setEntityType(20, 'IfcSlab', 'ROOF', 'IfcWall');
  earlier.setEntityType(20, 'IfcColumn');
  earlier.removeTypeMutation(20);
  expect(recordsInEffect(earlier.getMutations()).map(row => row.id)).toEqual([parapet.id]);
  expect(earlier.getEntityTypeMutation(20)).toBeNull();
  expect(earlier.getAttributeMutationsForEntity(20)).toEqual([{ name: 'PredefinedType', value: 'PARAPET' }]);

  // Slab ROOF -> PARAPET -> removeTypeMutation must keep the later live named edit PARAPET.
  const later = fresh();
  later.setEntityType(20, 'IfcSlab', 'ROOF', 'IfcWall');
  const named = later.setAttribute(20, 'PredefinedType', 'PARAPET');
  later.removeTypeMutation(20);
  expect(recordsInEffect(later.getMutations()).map(row => row.id)).toEqual([named.id]);
  expect(later.getEntityTypeMutation(20)).toBeNull();
  expect(later.getAttributeMutationsForEntity(20)).toEqual([{ name: 'PredefinedType', value: 'PARAPET' }]);
});

it('removeAttributeMutation restores a preceding live class choice without reviving superseded ones (#15380)', () => {
  const view = fresh();
  const base = view.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcSlab');
  view.setAttribute(20, 'PredefinedType', 'ROOF');
  view.removeAttributeMutation(20, 'PredefinedType');
  expect(recordsInEffect(view.getMutations()).map(row => row.id)).toEqual([base.id]);
  expect(view.getEntityTypeMutation(20)?.predefinedType).toBe('BASESLAB');
  expect(sessionChoice(view)).toBe('BASESLAB');

  // A later class choice (FLOOR) must not be overwritten by the superseded BASESLAB.
  const superseded = fresh();
  superseded.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcSlab');
  superseded.setAttribute(20, 'PredefinedType', 'ROOF');
  superseded.setEntityType(20, 'IfcSlab', 'FLOOR', 'IfcSlab');
  superseded.removeAttributeMutation(20, 'PredefinedType');
  expect(superseded.getEntityTypeMutation(20)?.predefinedType).toBe('FLOOR');
  expect(sessionChoice(superseded)).toBe('FLOOR');
});

it('v1 readers see a class choice without a second edit after repeated saves (#15380)', () => {
  const original = fresh();
  const edit = original.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall');
  const first = save(original);
  let dto = first;
  for (let cycle = 0; cycle < 3; cycle++) {
    // Earlier readers use only named rows for displayed attribute values.
    expect(dto.state.attributes).toMatchObject([[20, 'PredefinedType', { attribute: 'PredefinedType', value: 'BASESLAB' }]]);
    expect(dto.journal.map(row => row.id)).toEqual([edit.id]);
    const copy = fresh();
    const { history } = restoreOverlay(copy, JSON.stringify(dto), options);
    expect(history).toEqual({ undo: [edit.id], redo: [], groups: [], parked: [] });
    expect(copy.getMutations().map(row => row.id)).toEqual([edit.id]);
    dto = save(copy);
    expect(dto.state).toEqual(first.state);
    expect(dto.journal).toEqual(first.journal);
    // The next real edit must undo to the class choice alone.
    const next = copy.setAttribute(20, 'PredefinedType', 'ROOF');
    expect(Reflect.get(next, 'predefinedBefore')).toMatchObject({ type: { predefinedType: 'BASESLAB' }, named: null });
  }
});

it('a class choice without history survives v1 restore without inventing an edit (#15380)', () => {
  const writer = fresh();
  writer.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall', true);
  const dto = save(writer);
  expect(dto.state.attributes).toMatchObject([[20, 'PredefinedType', { value: 'BASESLAB' }]]);
  const copy = fresh();
  restoreOverlay(copy, JSON.stringify(dto), options);
  expect(copy.getMutations()).toEqual([]);
  expect(copy.getEntityTypeMutation(20)?.predefinedType).toBe('BASESLAB');
  const after = copy.setAttribute(20, 'PredefinedType', 'ROOF');
  expect(Reflect.get(after, 'predefinedBefore')).toMatchObject({ named: null });
});

for (const kind of ['named', 'same named', 'class']) {
  it(`preserves the later ${kind} edit from an older v1 writer (#15380)`, () => {
    const view = fresh();
    const initial = view.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcWall');
    const dto = save(view);
    // 41f6c3d4 updated one row and kept the other, even when superseded.
    // Recreate the old wire format independently of this writer's projection.
    const retype = dto.state.retypes[0][1];
    const value = kind === 'class' ? 'FLOOR' : kind === 'named' ? 'ROOF' : 'BASESLAB';
    const later = kind === 'class'
      ? view.setEntityType(20, 'IfcSlab', value, 'IfcWall')
      : view.setAttribute(20, 'PredefinedType', value, 'BASESLAB');
    Reflect.deleteProperty(later, 'predefinedBefore');
    if (kind === 'class') retype.predefinedType = value;
    dto.state.attributes = [[20, 'PredefinedType', { attribute: 'PredefinedType',
      value: kind === 'class' ? 'BASESLAB' : value }]];
    dto.journal.push(later);
    dto.history!.undo.push(later.id);
    const copy = fresh();
    const { history } = restoreOverlay(copy, JSON.stringify(dto), options);
    expect(history?.undo).toEqual([initial.id, later.id]);
    expect(sessionChoice(copy)).toBe(value);
    expect(copy.getEntityTypeMutation(20)?.predefinedType).toBe(kind === 'class' ? value : null);
    const again = save(copy);
    expect(again.state.attributes).toMatchObject([[20, 'PredefinedType', { value }]]);
    expect(again.journal.map(row => row.id)).toEqual([initial.id, later.id]);
    // A second older writer sees the refreshed projection, not the initial one.
    const last = copy.setEntityType(20, 'IfcSlab', 'LANDING', 'IfcWall');
    Reflect.deleteProperty(last, 'predefinedBefore');
    again.state.retypes[0][1].predefinedType = 'LANDING';
    again.journal.push(last);
    again.history!.undo.push(last.id);
    const final = fresh();
    restoreOverlay(final, JSON.stringify(again), options);
    expect(sessionChoice(final)).toBe('LANDING');
  });
}

it('the class\'s own choice is no named edit, for readers of one element and of all (#15380)', () => {
  const view = fresh();
  view.setAttribute(20, 'Name', 'Renamed');
  view.setEntityType(20, 'IfcRoof', 'Mansard', 'IfcSlab');
  view.setEntityType(21, 'IfcSlab', 'ROOF', 'IfcWall');
  expect(view.getAttributeMutationsForEntity(20)).toEqual([{ name: 'Name', value: 'Renamed' }]);
  expect([...view.getAttributeMutationsByEntity()].map(([id, edits]) => [id, [...edits]])).toEqual([[20, [['Name', 'Renamed']]]]);
  expect(view.getEntityTypeMutation(20)?.predefinedType).toBe('Mansard');
});
