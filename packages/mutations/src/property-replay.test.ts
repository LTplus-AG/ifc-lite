/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undo and redo of a single property edit from its record (#14668). */
import { expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayPropertyMutation } from './property-replay.js';
import type { Mutation } from './types.js';

const { Integer, Label, Real } = PropertyValueType;

function open(late = { twin: false }): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(() => [
    { name: 'A', globalId: 'a', properties: [
      { expressId: 11, name: 'Count', type: Integer, value: 5, dataType: 'IFCINTEGER' },
      { expressId: 12, name: 'Gap', type: Real, value: 20, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' },
      { expressId: 13, name: 'Twin', type: Label, value: 'first' },
      ...(late.twin ? [{ expressId: 14, name: 'Twin', type: Label, value: 'second' }] : [])] },
  ]);
  return view;
}
const rows = (view: MutablePropertyView) => view.getForEntity(1)[0].properties;

it('leaves no row behind when the first edit or the deletion of a property is undone', () => {
  const view = open(), before = structuredClone(rows(view));
  for (const edit of [view.setProperty(1, 'A', 'Count', 'many', Label), view.setProperty(1, 'A', 'Gap', 1, Real, 'm'), view.deleteProperty(1, 'A', 'Gap')!].reverse()) {
    replayPropertyMutation(view, edit, 'undo', true);
  }
  expect(rows(view)).toEqual(before);
  expect(view.getPropertyMutation(1, 'A', 'Count')).toBeUndefined();
  expect(view.getPropertyMutation(1, 'A', 'Gap')).toBeUndefined();
});

it('keeps a moved namesake out of its old set when an edit of the other one is undone', () => {
  const late = { twin: false }, view = open(late);
  view.renameProperty([1], { psetName: 'A', propName: 'Twin' }, { psetName: 'B', propName: 'Twin' });
  late.twin = true; // The file's second member of that name shows only now.
  const read = () => view.getForEntity(1).map(set => [set.name, set.properties.map(p => [p.name, p.value, p.type])]);
  const before = read();
  expect(before).toEqual([['A', [['Count', 5, Integer], ['Gap', 20, Real], ['Twin', 'second', Label]]], ['B', [['Twin', 'first', Label]]]]);
  const edit = view.setProperty(1, 'A', 'Twin', 2, Integer);
  replayPropertyMutation(view, edit, 'undo', true);
  expect(read()).toEqual(before);
});

it('brings back the file\'s unit of a renamed property', () => {
  const view = open();
  view.renameProperty([1], { psetName: 'A', propName: 'Gap' }, { psetName: 'A', propName: 'Space' });
  const before = structuredClone(rows(view)), row = structuredClone(view.getPropertyMutation(1, 'A', 'Space'));
  const edit = view.setProperty(1, 'A', 'Space', 1, Real, 'm');
  expect(rows(view).find(p => p.name === 'Space')).toMatchObject({ value: 1, unit: 'm' });
  replayPropertyMutation(view, edit, 'undo', true);
  expect(rows(view)).toEqual(before);
  expect(view.getPropertyMutation(1, 'A', 'Space')).toEqual(row);
  expect(row?.renamedFrom?.unitChanged).not.toBe(true);
});

it('gives a renamed property the unit of the file again after its source set was detached', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(() => [{ name: 'A', globalId: 'a', properties: [
    { name: 'Gap', type: Real, value: 20, unit: 'mm', unitSiScale: 1e-3 }, { name: 'Note', type: Label, value: 'n' }] }]);
  view.renameProperty([1], { psetName: 'A', propName: 'Gap' }, { psetName: 'B', propName: 'Space' });
  view.setProperty(1, 'B', 'Space', 1, Real, 'm');
  view.deletePropertySet(1, 'A', { globalId: 'a' });
  view.setProperty(1, 'B', 'Space', 20, Real, null);
  const space = view.getForEntity(1).flatMap(set => set.properties).find(p => p.name === 'Space');
  expect(space).toMatchObject({ value: 20, unit: 'mm', unitSiScale: 1e-3 });
});

it('does not give a renamed property the unit of a predefined set with the name of its source', () => {
  const view = new MutablePropertyView(null, 'm'), late = { predefined: false };
  view.setOnDemandExtractor(() => {
    const source = { name: 'A', globalId: 'a', properties: [{ name: 'Gap', type: Real, value: 20, unit: 'ft', unitSiScale: 0.3048 }] };
    // A rename refuses two sets of one name, so the file's predefined one shows only after it.
    if (!late.predefined) return [source];
    return [{ name: 'A', predefined: true, properties: [{ name: 'Gap', type: Real, value: 7, unit: 'mm', unitSiScale: 1e-3 }] }, source];
  });
  view.renameProperty([1], { psetName: 'A', propName: 'Gap' }, { psetName: 'B', propName: 'Space' });
  late.predefined = true;
  view.setProperty(1, 'B', 'Space', 1, Real, 'm');
  view.setProperty(1, 'B', 'Space', 20, Real, null);
  const space = view.getForEntity(1).flatMap(set => set.properties).find(p => p.name === 'Space');
  expect(space).toMatchObject({ value: 20, unit: 'ft', unitSiScale: 0.3048 });
});

it('undoes a record of an earlier version with the type of the edit, also on a target without the new method', () => {
  const view = open(), { oldFromFile, oldValueType, oldUnit, ...record }: Mutation = view.setProperty(1, 'A', 'Count', 6, Integer);
  expect({ oldFromFile, oldValueType, oldUnit }).toEqual({ oldFromFile: true, oldValueType: Integer, oldUnit: null });
  replayPropertyMutation(view, record, 'undo', true);
  expect(rows(view)[0]).toMatchObject({ value: 5, type: Integer });
  const target = open(), edit = target.setProperty(1, 'A', 'Gap', 'wide', Label);
  replayPropertyMutation({ setProperty: target.setProperty.bind(target), deleteProperty: target.deleteProperty.bind(target) }, edit, 'undo', true);
  expect(rows(target)[1]).toMatchObject({ value: 20, type: Real, unit: 'mm', unitSiScale: 0.001 });
});
