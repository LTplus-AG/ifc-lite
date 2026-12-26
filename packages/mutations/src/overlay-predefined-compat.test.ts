// SPDX-License-Identifier: MPL-2.0
import { expect, it } from 'vitest';
import { MutablePropertyView, restoreOverlay, snapshotOverlay, type OverlaySnapshotV1 } from './index.js';

const options = { sourceContentHash: 'a'.repeat(64), schema: 'IFC4' };
const fresh = () => new MutablePropertyView(null, 'm');
function save(view: MutablePropertyView): OverlaySnapshotV1 {
  const history = { undo: view.getMutations().map(row => row.id), redo: [], groups: [], parked: [] };
  return JSON.parse(snapshotOverlay(view, { ...options, history }));
}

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
    expect(next.predefinedBefore).toMatchObject({ type: { predefinedType: 'BASESLAB' }, named: null });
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
  expect(copy.setAttribute(20, 'PredefinedType', 'ROOF').predefinedBefore?.named).toBeNull();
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
    delete later.predefinedBefore;
    if (kind === 'class') retype.predefinedType = value;
    dto.state.attributes = [[20, 'PredefinedType', { attribute: 'PredefinedType',
      value: kind === 'class' ? 'BASESLAB' : value }]];
    dto.journal.push(later);
    dto.history!.undo.push(later.id);
    const copy = fresh();
    const { history } = restoreOverlay(copy, JSON.stringify(dto), options);
    expect(history?.undo).toEqual([initial.id, later.id]);
    expect(copy.getAttributeMutationsForEntity(20)).toEqual([{ name: 'PredefinedType', value }]);
    expect(copy.getEntityTypeMutation(20)?.predefinedType).toBe(kind === 'class' ? value : null);
    const again = save(copy);
    expect(again.state.attributes).toMatchObject([[20, 'PredefinedType', { value }]]);
    expect(again.journal.map(row => row.id)).toEqual([initial.id, later.id]);
    // A second older writer sees the refreshed projection, not the initial one.
    const last = copy.setEntityType(20, 'IfcSlab', 'LANDING', 'IfcWall');
    delete last.predefinedBefore;
    again.state.retypes[0][1].predefinedType = 'LANDING';
    again.journal.push(last);
    again.history!.undo.push(last.id);
    const final = fresh();
    restoreOverlay(final, JSON.stringify(again), options);
    expect(final.getAttributeMutationsForEntity(20)).toEqual([{ name: 'PredefinedType', value: 'LANDING' }]);
  });
}
