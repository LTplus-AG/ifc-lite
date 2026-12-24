/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A set that replaces one added in the session starts without the old members (#14667). */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayPropertyMutation } from './property-replay.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation } from './types.js';

const WALL = 7, { Label } = PropertyValueType, { Length } = QuantityType;

/** A file with a property set and a quantity set `File`, each with the member `A`. */
function fileView(): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(() => [{ name: 'File', globalId: 'p', properties: [{ name: 'A', type: Label, value: 'file' }] }]);
  view.setQuantityExtractor(() => [{ name: 'File', quantities: [{ name: 'A', type: Length, value: 9 }] }]);
  return view;
}

interface Kind {
  create(view: MutablePropertyView, set: string, names: string[]): Mutation;
  write(view: MutablePropertyView, set: string, name: string): Mutation;
  remove(view: MutablePropertyView, set: string): Mutation;
  undo(view: MutablePropertyView, mutation: Mutation): void;
  row(view: MutablePropertyView, set: string, name: string): { operation: string } | undefined;
  read(view: MutablePropertyView, set: string): unknown;
}
const KINDS: Record<string, Kind> = {
  properties: {
    create: (view, set, names) => view.createPropertySet(WALL, set, names.map(name => ({ name, value: 'old', type: Label }))),
    write: (view, set, name) => view.setProperty(WALL, set, name, 'new', Label),
    remove: (view, set) => view.deletePropertySet(WALL, set),
    undo: (view, mutation) => replayPropertyMutation(view, mutation, 'undo', true),
    row: (view, set, name) => view.getPropertyMutation(WALL, set, name),
    read: (view, set) => view.getForEntity(WALL).filter(pset => pset.name === set).map(pset => pset.properties.map(p => [p.name, p.value])),
  },
  quantities: {
    create: (view, set, names) => view.createQuantitySet(WALL, set, names.map(name => ({ name, value: 1, quantityType: Length }))),
    write: (view, set, name) => view.setQuantity(WALL, set, name, 2, Length),
    remove: (view, set) => view.deleteQuantitySet(WALL, set),
    undo: (view, mutation) => replayQuantityMutation(view, mutation, 'undo', true),
    row: (view, set, name) => view.getQuantityMutation(WALL, set, name),
    read: (view, set) => view.getQuantitiesForEntity(WALL).filter(qset => qset.name === set).map(qset => qset.quantities.map(q => [q.name, q.value])),
  },
};

it('forgets a renamed member of the replaced set, and undoing the replacement brings it back', () => {
  const view = fileView(), { create, read, row } = KINDS.properties;
  create(view, 'New', ['A']);
  view.renameProperty([WALL], { psetName: 'New', propName: 'A' }, { psetName: 'New', propName: 'B' });
  const renamed = read(view, 'New');
  const replacement = create(view, 'New', ['C']);
  expect(row(view, 'New', 'B')).toBeUndefined();
  expect(view.getPropertyValue(WALL, 'New', 'B')).toBeNull();
  expect(read(view, 'New')).toEqual([[['C', 'old']]]);
  view.restoreSetOverlay(replacement.setOverlay!.before);
  expect(read(view, 'New')).toEqual(renamed);
  expect(view.getPropertyValue(WALL, 'New', 'B')).toBe('old');
});

describe.each(Object.entries(KINDS))('replacing a set added in the session: %s', (_kind, { create, write, remove, undo, row, read }) => {
  it('forgets the old members, and undoing the replacement brings them back', () => {
    const view = fileView();
    create(view, 'New', ['A', 'B']);
    const old = read(view, 'New');
    const replacement = create(view, 'New', ['C']);
    const replaced = read(view, 'New');
    expect(row(view, 'New', 'A')).toBeUndefined();

    const added = write(view, 'New', 'A');
    expect(added).toMatchObject({ oldValue: null });
    undo(view, added);
    expect(read(view, 'New')).toEqual(replaced);

    view.restoreSetOverlay(replacement.setOverlay!.before);
    expect(read(view, 'New')).toEqual(old);
    expect(row(view, 'New', 'A')).toMatchObject({ operation: 'SET' });
  });

  it('keeps a member of the deleted set of the file deleted', () => {
    const view = fileView();
    remove(view, 'File');
    create(view, 'File', ['A']);
    create(view, 'File', ['C']);
    const replaced = read(view, 'File');
    expect(row(view, 'File', 'A')).toEqual({ operation: 'DELETE' });
    undo(view, write(view, 'File', 'A'));
    expect(read(view, 'File')).toEqual(replaced);
  });

  it('keeps the edits of a set the file shows', () => {
    const view = fileView();
    create(view, 'File', ['A']);
    const edited = row(view, 'File', 'A');
    create(view, 'File', ['C']);
    expect(row(view, 'File', 'A')).toEqual(edited);
  });
});
