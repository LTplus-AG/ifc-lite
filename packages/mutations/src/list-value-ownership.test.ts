/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A `List` value belongs to the view once it is written, and to the caller once
 * it is read. With a shared array, a change by the caller altered the session
 * without a revision or a journal row, and was gone after a reopen (#15628).
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, type PropertySet } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import type { PropertyValue } from './types.js';

const ID = 7;
const shown = (view: MutablePropertyView, set = 'P', name = 'Tags'): PropertyValue | undefined =>
  view.getForEntity(ID).find(each => each.name === set)?.properties.find(property => property.name === name)?.value;

const change = (value: unknown): void => { (value as unknown[])[0] = 'changed'; };

function edited(how: 'setProperty' | 'setProperty, unrecorded' | 'createPropertySet', value: PropertyValue): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  if (how === 'createPropertySet') view.createPropertySet(ID, 'P', [{ name: 'Tags', value, type: PropertyValueType.List }]);
  else view.setProperty(ID, 'P', 'Tags', value, PropertyValueType.List, undefined, how !== 'setProperty');
  return view;
}

describe.each(['setProperty', 'setProperty, unrecorded', 'createPropertySet'] as const)('a List value written with %s (#15628)', how => {
  it('does not follow the array of the caller', () => {
    const inner = ['A'], value: PropertyValue[] = ['A', inner];
    const view = edited(how, value);
    const revision = view.getMutationRevision();
    change(value);
    change(inner);
    expect(view.getPropertyValue(ID, 'P', 'Tags')).toEqual(['A', ['A']]);
    expect(shown(view)).toEqual(['A', ['A']]);
    expect(view.getMutationRevision()).toBe(revision);
  });

  it('is given out as a copy by every reader', () => {
    const view = edited(how, ['A']);
    const saved = JSON.stringify(view.getMutations());
    change(view.getPropertyValue(ID, 'P', 'Tags'));
    change(shown(view));
    change(view.getPropertyMutation(ID, 'P', 'Tags')?.value);
    change(view.getPropertyMutationsForSet(ID, 'P')[0][1].value);
    expect(view.getPropertyValue(ID, 'P', 'Tags')).toEqual(['A']);
    expect(shown(view)).toEqual(['A']);
    expect(view.getPropertyMutation(ID, 'P', 'Tags')?.value).toEqual(['A']);
    expect(JSON.stringify(view.getMutations())).toBe(saved);
  });
});

it('keeps the list of an unrecorded edit apart from the row that edit returns (#15628)', () => {
  const view = new MutablePropertyView(null, 'm');
  change(view.setProperty(ID, 'P', 'Tags', ['A'], PropertyValueType.List, undefined, true).newValue);
  expect(view.getPropertyValue(ID, 'P', 'Tags')).toEqual(['A']);
});

it('keeps the lists of a renamed property (#15628)', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((): PropertySet[] => [{
    name: 'P', globalId: 'g', properties: [{ name: 'Tags', type: PropertyValueType.List, value: ['A'], values: ['A'] }],
  }]);
  view.renameProperty([ID], { psetName: 'P', propName: 'Tags' }, { psetName: 'P', propName: 'Marks' });
  const read = () => view.getForEntity(ID)[0].properties.find(property => property.name === 'Marks');
  change(read()?.value);
  change(read()?.values);
  expect(read()).toMatchObject({ value: ['A'], values: ['A'] });
});

it('keeps the record number of a file property whose list it copies (#15628)', () => {
  const property = { name: 'Tags', type: PropertyValueType.List, value: ['A'] };
  Object.defineProperty(property, 'expressId', { value: 42 });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((): PropertySet[] => [{ name: 'P', globalId: 'g', properties: [property] }]);
  const [read] = view.getForEntity(ID)[0].properties;
  change(read.value);
  expect(property.value).toEqual(['A']);
  expect((read as { expressId?: number }).expressId).toBe(42);
});
