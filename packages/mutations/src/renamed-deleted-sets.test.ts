/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15076: a whole-set deletion stays with the records it hid when a set is renamed. */

import { describe, expect, it, vi } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';

const guid = (id: number) => String(id).padStart(22, '0');

/** Element 1 and 2 have `A` (record 11) and `B` (record 12); every other element has a set of its own. */
function fixture(withGuid = true) {
  const names = new Map([[11, 'A'], [12, 'B']]);
  const read = vi.fn((id: number, view: MutablePropertyView) => (id <= 2 ? [11, 12] : [id + 1000]).map(record => {
    const name = view.getAttributeMutationsForEntity(record).find(row => row.name === 'Name')?.value ?? names.get(record) ?? 'Own';
    const set = { name, globalId: withGuid ? guid(record) : '', properties: [{ name: 'N', type: 0, value: record }] };
    return Object.defineProperty(set, 'expressId', { value: record });
  }));
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view) => read(id, live));
  const shown = (id: number) => view.getForEntity(id).map(set => `${set.name}${String(set.properties[0].value)}`);
  /** What a reader of the file alone still finds. */
  const file = () => [11, 12].map(record => Object.defineProperty({ name: names.get(record)!, globalId: withGuid ? guid(record) : '' }, 'expressId', { value: record }));
  return { view, read, shown, file };
}

describe('#15076 a deleted set and a rename', () => {
  it('names the deleted record, whatever its name is now, for this element only', () => {
    const { view, shown, file } = fixture();
    view.deletePropertySet(1, 'A');
    expect(view.isSetRecordDeleted(1, 11)).toBe(false);
    expect(view.withoutDeletedSets(1, 'property', file()).map(set => set.name)).toEqual(['B']);
    view.setAttribute(11, 'Name', 'R');
    expect(view.isSetRecordDeleted(1, 11)).toBe(true);
    expect([view.isSetRecordDeleted(1, 12), view.isSetRecordDeleted(2, 11)]).toEqual([false, false]);
    expect(view.withoutDeletedSets(1, 'property', file()).map(set => set.name)).toEqual(['B']);
    expect(view.withoutDeletedSets(1, 'quantity', file()).map(set => set.name)).toEqual(['A', 'B']);
    expect([shown(1), shown(2)]).toEqual([['B12'], ['R11', 'B12']]);
  });

  it('leaves the deletion with the name where a record has no GlobalId', () => {
    const { view } = fixture(false);
    view.deletePropertySet(1, 'A');
    view.setAttribute(11, 'Name', 'R');
    expect([view.isPropertySetDeleted(1, 'A'), view.isSetRecordDeleted(1, 11)]).toEqual([true, false]);
  });

  it('keeps the deletion of the exact record in a snapshot of the edits', () => {
    const { view, shown } = fixture();
    view.deletePropertySet(1, 'A');
    view.setAttribute(12, 'Name', 'A');
    expect(shown(1)).toEqual(['A12']);
    const other = fixture();
    other.view.importMutations(view.exportMutations());
    expect(other.shown(1)).toEqual(['A12']);
  });

  it('many renames do not read the sets of every element with a deletion each time', () => {
    const { view, read } = fixture();
    const elements = Array.from({ length: 100 }, (_, i) => i + 10);
    for (const id of elements) view.deletePropertySet(id, 'Own');
    read.mockClear();
    for (const id of elements) view.setAttribute(id + 5000, 'Name', 'x');
    // Once for each element with a deletion, not 100 times.
    expect(read.mock.calls.length).toBeLessThan(300);
  });
});
