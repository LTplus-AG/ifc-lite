/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView, replayPropertyMutation, restoreOverlay, snapshotOverlay, type OverlaySnapshotV1 } from './index.js';

const source = { sourceContentHash: 'a'.repeat(64) };
const set = 'Pset_Custom';
const { Real } = PropertyValueType;
const width = {
  name: 'Width', expressId: 21, type: Real, value: 42, dataType: 'IFCLENGTHMEASURE',
  unit: 'mm', unitSiScale: 0.001, unitSiOffset: 0,
};
const mass = 'IFCMASSMEASURE';

function open(members = [width]) {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => id === 10 ? [{ name: set, properties: members }] : []);
  return view;
}

function save(unit?: string | null) {
  const view = open();
  view.renameProperty([10], { psetName: set, propName: 'Width' }, { psetName: set, propName: 'R' });
  const id = view.setProperty(10, set, 'R', 7, Real, unit, false, mass).id;
  const dto: OverlaySnapshotV1 = JSON.parse(snapshotOverlay(view, source));
  const edit = dto.journal.find(row => row.id === id)!;
  const active = dto.state.properties.find(([, , name]) => name === 'R')![3];
  return { dto, edit, active };
}

// The two old snapshot writers stored the inherited unit on both copies of the renamed row.
// The later one also named it on the edit. The source has a zero offset to catch stale metadata.
function legacy(marked: boolean) {
  const saved = save();
  const { edit, active } = saved;
  delete edit.unitDropped;
  if (marked) {
    edit.unitFromFile = true;
    edit.unit = width.unit;
  }
  for (const row of [active, edit.rows!.after!]) {
    const origin = row.renamedFrom!;
    origin.unitChanged = false;
    Object.assign(origin.property, { unit: width.unit, unitSiScale: 0.001, unitSiOffset: 0 });
  }
  return saved;
}

function shown(view: MutablePropertyView) {
  const p = view.getForEntity(10).find(s => s.name === set)!.properties.find(p => p.name === 'R')!;
  return [p.value, p.type, p.dataType, p.unit, p.unitSiScale, p.unitSiOffset];
}

for (const marked of [false, true]) {
  it('reads a legacy length changed to mass without rewriting saved rows, marked=' + marked + ' (#14996)', () => {
    const { dto, edit } = legacy(marked);
    const view = open();
    restoreOverlay(view, JSON.stringify(dto), source);
    const expected = [7, Real, mass, undefined, undefined, undefined];
    expect(shown(view)).toEqual(expected);
    const stored: OverlaySnapshotV1 = JSON.parse(snapshotOverlay(view, source));
    expect(stored.state.properties).toEqual(dto.state.properties);
    expect(stored.journal).toEqual(dto.journal);
    const record = view.getMutations().find(row => row.id === edit.id)!;
    replayPropertyMutation(view, record, 'undo', true);
    expect(shown(view)).toEqual([42, Real, width.dataType, 'mm', 0.001, 0]);
    replayPropertyMutation(view, record, 'redo', true);
    expect(shown(view)).toEqual(expected);
    const imported = open();
    imported.importMutations(view.exportMutations());
    expect(shown(imported)).toEqual(expected);
  });
}

it('requires the same unique file member and inherited metadata (#14996)', () => {
  const { dto } = legacy(false);
  for (const members of [
    [], [width, width], [{ ...width, expressId: 22 }], [{ ...width, name: 'Other' }],
    [{ ...width, dataType: mass }], [{ ...width, unit: 'm' }],
    [{ ...width, unitSiScale: 1 }], [{ ...width, unitSiOffset: 1 }],
  ]) {
    const view = open(members);
    restoreOverlay(view, JSON.stringify(dto), source);
    expect(shown(view)).toEqual([7, Real, mass, 'mm', 0.001, 0]);
  }
});

it('leaves explicit reset, uncertain origin, and incomplete journal evidence alone (#14996)', () => {
  const reset = legacy(true);
  reset.edit.unitRemoved = true;
  const uncertain = legacy(false);
  for (const row of [uncertain.active, uncertain.edit.rows!.after!]) delete row.renamedFrom!.unitChanged;
  const missing = legacy(false);
  delete missing.edit.rows;
  const mismatch = legacy(false);
  mismatch.edit.rows!.after!.renamedFrom!.property.unitSiScale = 1;
  for (const { dto } of [reset, uncertain, missing, mismatch]) {
    const view = open();
    restoreOverlay(view, JSON.stringify(dto), source);
    expect(shown(view)).toEqual([7, Real, mass, 'mm', 0.001, 0]);
  }
  const view = open();
  restoreOverlay(view, JSON.stringify(save('').dto), source);
  expect(shown(view)).toEqual([7, Real, mass, '', undefined, undefined]);
});
