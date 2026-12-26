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

  it('keeps earlier edits when no file reader is connected yet (direct and journal without setOverlay)', () => {
    const expectedValue = _kind === 'properties' ? 'new' : 2;
    const attach = (view: MutablePropertyView) => {
      view.setOnDemandExtractor(() => [{ name: 'File', globalId: 'p', properties: [{ name: 'A', type: Label, value: 'file' }] }]);
      view.setQuantityExtractor(() => [{ name: 'File', quantities: [{ name: 'A', type: Length, value: 12 }] }]);
    };

    // Direct calls before connecting the reader: edit A, then create set File with C, then connect reader.
    const direct = new MutablePropertyView(null, 'm');
    write(direct, 'File', 'A');
    create(direct, 'File', ['C']);
    attach(direct);
    expect(row(direct, 'File', 'A')).toMatchObject({ operation: 'SET', value: expectedValue });
    const directCheck = fileView();
    directCheck.importMutations(direct.exportMutations());
    expect(read(direct, 'File')).toEqual(read(directCheck, 'File'));
    expect(row(directCheck, 'File', 'A')).toMatchObject({ operation: 'SET', value: expectedValue });

    // Journal without setOverlay imported before connecting the reader.
    const plainMutations: Mutation[] = direct.getMutations().map(({ setOverlay: _ignored, ...rest }) => rest);
    const imported = new MutablePropertyView(null, 'm');
    imported.applyMutations(plainMutations);
    attach(imported);
    expect(row(imported, 'File', 'A')).toMatchObject({ operation: 'SET', value: expectedValue });
    expect(read(imported, 'File')).toEqual(read(direct, 'File'));
  });

  it('does not drop a colliding colon-containing set row (Q:X/A vs Q/X:A)', () => {
    const view = fileView();
    create(view, 'Q', ['X:A']);
    write(view, 'Q:X', 'A');
    const kept = row(view, 'Q:X', 'A');
    create(view, 'Q', ['B']);
    expect(row(view, 'Q:X', 'A')).toEqual(kept);
  });

  it('drops replaced target members when importing a change file over a target-added set, with undo/redo and deleted-file-member parity', () => {
    const readValue = (view: MutablePropertyView, set: string, name: string) => _kind === 'properties'
      ? view.getPropertyValue(WALL, set, name)
      : view.getQuantitiesForEntity(WALL).find(s => s.name === set)?.quantities.find(q => q.name === name)?.value ?? null;

    // 1. Target adds session set New = [A]; source exports New = [C].
    const source = fileView();
    create(source, 'New', ['C']);
    const target = fileView();
    create(target, 'New', ['A']);
    const beforeImport = read(target, 'New');
    target.importMutations(source.exportMutations());
    const afterImport = read(target, 'New');
    expect(row(target, 'New', 'A')).toBeUndefined();
    expect(readValue(target, 'New', 'A')).toBeNull();
    expect(afterImport).toEqual(read(source, 'New'));
    // Writing A later and undoing must not resurrect target's replaced A.
    const added = write(target, 'New', 'A');
    expect(added).toMatchObject({ oldValue: null });
    undo(target, added);
    expect(read(target, 'New')).toEqual(afterImport);
    // Undoing the import brings back target's own earlier set New = [A]; redoing returns New = [C].
    const importedRecord = target.getMutations().find(m => m.psetName === 'New' && m.setOverlay && m.id !== target.getMutations()[0]!.id)!;
    target.restoreSetOverlay(importedRecord.setOverlay!.before);
    expect(read(target, 'New')).toEqual(beforeImport);
    expect(row(target, 'New', 'A')).toMatchObject({ operation: 'SET' });
    target.restoreSetOverlay(importedRecord.setOverlay!.after);
    expect(read(target, 'New')).toEqual(afterImport);
    expect(row(target, 'New', 'A')).toBeUndefined();

    // 2. Members named by the import itself stay as imported.
    const sourceNamed = fileView();
    create(sourceNamed, 'Named', ['A', 'C']);
    write(sourceNamed, 'Named', 'A');
    const targetNamed = fileView();
    create(targetNamed, 'Named', ['A', 'B']);
    targetNamed.importMutations(sourceNamed.exportMutations());
    expect(row(targetNamed, 'Named', 'B')).toBeUndefined();
    expect(row(targetNamed, 'Named', 'A')).toMatchObject({ operation: 'SET', value: _kind === 'properties' ? 'new' : 2 });

    // 3. Deleted file set: target deletes File (which has A in file), adds session File = [A], then imports File = [C].
    // A must remain tombstoned (DELETE), not resurrected as SET and not exposing the file value.
    const sourceFile = fileView();
    create(sourceFile, 'File', ['C']);
    const targetFile = fileView();
    remove(targetFile, 'File');
    create(targetFile, 'File', ['A']);
    const beforeFileImport = read(targetFile, 'File');
    targetFile.importMutations(sourceFile.exportMutations());
    const afterFileImport = read(targetFile, 'File');
    expect(row(targetFile, 'File', 'A')).toEqual({ operation: 'DELETE' });
    expect(readValue(targetFile, 'File', 'A')).toBeNull();
    expect(afterFileImport).toEqual([[['C', _kind === 'properties' ? 'old' : 1]]]);
    const fileImported = targetFile.getMutations().at(-1)!;
    targetFile.restoreSetOverlay(fileImported.setOverlay!.before);
    expect(read(targetFile, 'File')).toEqual(beforeFileImport);
    targetFile.restoreSetOverlay(fileImported.setOverlay!.after);
    expect(read(targetFile, 'File')).toEqual(afterFileImport);
    expect(row(targetFile, 'File', 'A')).toEqual({ operation: 'DELETE' });
  });
});

describe('replacing a session property set edge cases (#14667)', () => {
  it('drops old members even when a read-only predefined set shares the same name', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Shared', globalId: 'ro', predefined: true as const, properties: [{ name: 'A', type: Label, value: 'ro' }] },
    ]);
    view.createPropertySet(WALL, 'Shared', [{ name: 'A', value: 'old', type: Label }], true);
    view.createPropertySet(WALL, 'Shared', [{ name: 'C', value: 'new', type: Label }], true);
    expect(view.getPropertyMutation(WALL, 'Shared', 'A')).toBeUndefined();
  });

  it('preserves rename-hiding flags when replacing a session set over a detached renamed member', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [{
      name: 'File',
      globalId: 'p',
      properties: [
        Object.assign({ name: 'A', type: Label, value: 'file' }, { expressId: 42 }),
        { name: 'B', type: Label, value: 'b' },
      ],
    }]);
    // Renaming File.A -> File.A2 writes { operation: 'DELETE', renameRemoval: 'member', removedId: 42 } on File.A;
    // detaching File by GlobalId hides the file set without clearing that row.
    view.renameProperty([WALL], { psetName: 'File', propName: 'A' }, { psetName: 'File', propName: 'A2' });
    view.deletePropertySet(WALL, 'File', { globalId: 'p' });
    view.createPropertySet(WALL, 'File', [{ name: 'A', value: 'old', type: Label }]);
    view.createPropertySet(WALL, 'File', [{ name: 'C', value: 'new', type: Label }]);
    const hidden = view.getPropertyMutation(WALL, 'File', 'A');
    expect(hidden).toEqual({ operation: 'DELETE', renameRemoval: 'member', removedId: 42 });
  });
});
