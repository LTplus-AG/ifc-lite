/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType, type PropertySet } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { OverlaySnapshotV1 } from './overlay-snapshot-types.js';

const hash = { sourceContentHash: 'a'.repeat(64) };
function reopen(view: MutablePropertyView) {
  const restored = new MutablePropertyView(null, 'm');
  restoreOverlay(restored, snapshotOverlay(view, hash), hash);
  return restored;
}

// Enumerate the cross product so every collision occurs with and without a reader,
// including when the only way to find the predefined set is the name lookup.
describe('mixed edits before properties and quantities load (#14977)', () => {
  it.each(['source', 'target'])('can import a quantity deletion again after undo before the reader arrives (source model %s)', modelId => {
    const source = new MutablePropertyView(null, modelId);
    const read = () => [{ name: 'Q', globalId: 'q', quantities: [
      { name: 'A', value: 1, type: QuantityType.Count },
      { name: 'B', value: 2, type: QuantityType.Count },
    ] }];
    source.setQuantityExtractor(read);
    const original = source.deleteQuantity(1, 'Q', 'B')!;
    const journal = source.exportMutations();
    const view = new MutablePropertyView(null, 'target');
    view.importMutations(journal);
    const first = view.getMutations().at(-1)!;
    view.restoreSetOverlay(first.setOverlay!.before);
    expect(view.getEffectiveChanges()).toEqual([]);

    view.importMutations(journal);
    const second = view.getMutations().at(-1)!;
    expect(first.modelId).toBe('target');
    expect(first.id === original.id).toBe(modelId === 'target');
    expect([original.id, first.id]).not.toContain(second.id);
    expect(second.modelId).toBe('target');
    view.setQuantityExtractor(read);
    expect(view.getQuantitiesForEntity(1)[0]!.quantities.map(q => q.name)).toEqual(['A']);
  });

  it('counts an added set once when one of its members was deleted', () => {
    const view = new MutablePropertyView(null, 'm');
    view.createPropertySet(1, 'Pset_X', [{ name: 'A', value: 'a' }, { name: 'B', value: 'b' }]);
    view.createQuantitySet(1, 'Q', [
      { name: 'A', value: 1, quantityType: QuantityType.Count },
      { name: 'B', value: 2, quantityType: QuantityType.Count },
    ]);
    view.deleteProperty(1, 'Pset_X', 'B');
    view.deleteQuantity(1, 'Q', 'B');
    const expected = [
      { entityId: 1, kind: 'pset-added', setName: 'Pset_X' },
      { entityId: 1, kind: 'qset-added', setName: 'Q' },
    ];
    for (const current of [view, reopen(view)]) {
      expect(current.getEffectiveChanges()).toEqual(expected);
      expect(current.getEffectiveChanges(1)).toEqual(expected);
    }
  });

  it('rejects a besidePredefined mark on a member edit during restore', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(30, 'Lining', 'LiningDepth', 60);
    const snapshot = JSON.parse(snapshotOverlay(view, hash)) as OverlaySnapshotV1;
    snapshot.journal[0]!.besidePredefined = true;
    expect(() => restoreOverlay(new MutablePropertyView(null, 'm'), JSON.stringify(snapshot), hash))
      .toThrow(/Invalid snapshot predefined set mark/);
  });

  for (const id of [30, 40]) {
    for (const setName of ['Q', 'Q:Other', 'Lining']) {
      for (const restore of [false, true]) {
        it(`reports a retained deletion of #${id} ${setName}.Width (restore=${restore})`, () => {
          let view = new MutablePropertyView(null, 'm');
          view.setOnDemandExtractor(() => []);
          view.setQuantity(id, setName, 'Width', 9);
          if (restore) view = reopen(view);
          view.deleteQuantity(id, setName, 'Width');
          const deletion = [{ entityId: id, kind: 'quantity', setName, name: 'Width', deleted: true }];
          expect(view.getEffectiveChanges()).toEqual(deletion);
          expect(view.getEffectiveChanges(id)).toEqual(deletion);
          expect(view.getModifiedEntityCount()).toBe(1);
          view.setQuantityExtractor(() => [{ name: setName, quantities: [
            { name: 'Width', value: 3, type: QuantityType.Count },
            { name: 'Height', value: 5, type: QuantityType.Count },
          ] }]);
          expect(view.getEffectiveChanges(id)).toEqual([{ ...deletion[0], previousValue: '3', newValue: undefined }]);
          expect(view.getQuantitiesForEntity(id)[0].quantities.map(q => q.name)).toEqual(['Height']);
        });
      }
    }

    for (const visible of [false, true]) {
      const base = (): PropertySet[] => visible ? [{
        name: 'Lining', globalId: 'g', predefined: true,
        properties: [{ name: 'LiningDepth', value: 50, type: PropertyValueType.Real }],
      }] : [];
      const attach = (v: MutablePropertyView) => {
        v.setOnDemandExtractor(base);
        v.setPredefinedSetNames(() => ['Lining']);
      };
      it.each(['add', 're-add', 'empty'] as const)(`#${id} visible=${visible} reader allowed %s before restore`, action => {
        const original = new MutablePropertyView(null, 'm');
        attach(original);
        const initial = action === 'empty' ? [] : [{ name: 'B', value: 'b' }];
        original.createPropertySet(id, 'Lining', initial, true);
        original.setProperty(id, 'Lining', 'C', 'c');
        if (action === 're-add') {
          original.deleteProperty(id, 'Lining', 'C');
          original.setProperty(id, 'Lining', 'C', 'new');
        }
        const view = reopen(original);
        expect(() => view.refuseBlindEdits(id, base(), ['Lining'])).not.toThrow();
        const sets = view.getForEntity(id, base);
        expect(sets.filter(s => s.predefined)).toEqual(base());
        expect(sets.find(s => !s.predefined)?.properties).toMatchObject([...initial, { name: 'C', value: action === 're-add' ? 'new' : 'c' }]);
      });
      for (const change of ['keep', 'delete set', 'replace set', 'delete member'] as const) {
        for (const late of [false, true]) {
          it(`#${id} visible=${visible} ${change} before an unrecorded LiningDepth write (late=${late})`, () => {
            const original = new MutablePropertyView(null, 'm');
            attach(original);
            original.createPropertySet(id, 'Lining', [{ name: 'LiningDepth', value: 20 }], true);
            if (change === 'delete set') original.deletePropertySet(id, 'Lining', { besidePredefined: true });
            if (change === 'replace set') original.createPropertySet(id, 'Lining', [{ name: 'B', value: 'b' }], true);
            if (change === 'delete member') original.deleteProperty(id, 'Lining', 'LiningDepth');
            const view = reopen(original);
            view.setProperty(id, 'Lining', 'LiningDepth', 60, PropertyValueType.Real, undefined, true);
            if (late) attach(view);
            const check = () => view.refuseBlindEdits(id, late ? base : base(), ['Lining']);
            if (change !== 'keep') {
              expect(check).toThrow(/predefined property set/);
              return;
            }
            expect(check).not.toThrow();
            const sets = view.getForEntity(id, base);
            expect(sets.filter(s => s.predefined)).toEqual(base());
            expect(sets.find(s => !s.predefined)?.properties).toMatchObject([{ name: 'LiningDepth', value: 60 }]);
          });
        }
      }
      for (const when of ['before restore', 'after restore', 'before attach'] as const) {
        for (const edit of ['update', 'delete', 'move', 'rename set'] as const) {
          it(`#${id} visible=${visible} ${edit} ordinary Lining.B ${when}`, () => {
            const original = new MutablePropertyView(null, 'm');
            attach(original);
            original.createPropertySet(id, 'Lining', [{ name: 'B', value: 'b' }], true);
            const view = when === 'before restore' ? original : reopen(original);
            if (edit === 'update') view.setProperty(id, 'Lining', 'B', 'b2');
            if (edit === 'delete') view.deleteProperty(id, 'Lining', 'B');
            if (edit === 'move' || edit === 'rename set') {
              const rename = () => edit === 'move'
                ? view.renameProperty([id], { psetName: 'Lining', propName: 'B' }, { psetName: 'Other', propName: 'C' })
                : view.renameProperty([id], { psetName: 'Lining' }, { psetName: 'Other' });
              // A connected reader already rejects an ambiguous source or a whole-set delete by name.
              if (when === 'before restore' && (visible || edit === 'rename set')) {
                expect(rename).toThrow(visible ? /Ambiguous property set/ : /predefined property set/);
                return;
              }
              rename();
            }
            const current = when === 'before restore' ? reopen(view) : view;
            if (when === 'before attach') attach(current);
            expect(() => current.refuseBlindEdits(id, when === 'before attach' ? base : base(), ['Lining'])).not.toThrow();
            const sets = current.getForEntity(id, base);
            expect(sets.filter(s => s.predefined)).toEqual(base());
            const members = sets.filter(s => !s.predefined).flatMap(s => s.properties.map(p => [s.name, p.name, p.value]));
            expect(members).toEqual({
              delete: [], update: [['Lining', 'B', 'b2']], move: [['Other', 'C', 'b']], 'rename set': [['Other', 'B', 'b']],
            }[edit]);
          });
        }
      }
      for (const beside of ['none', 'create', 'delete'] as const) {
        for (const late of [false, true]) {
          for (const edit of ['quantity', 'delete quantity', 'other property', 'both', 'predefined', 'unrecorded'] as const) {
            it(`#${id} visible=${visible} beside=${beside} late=${late} edit=${edit}`, () => {
              const original = new MutablePropertyView(null, 'm');
              attach(original);
              if (beside !== 'none') original.createPropertySet(id, 'Lining', [{ name: 'B', value: 'b' }], true);
              if (beside === 'delete') original.deletePropertySet(id, 'Lining', { besidePredefined: true });
              const view = reopen(original);
              if (edit === 'quantity' || edit === 'delete quantity' || edit === 'both') {
                view.setQuantity(id, 'Lining', 'Width', 1);
                if (edit === 'delete quantity') view.deleteQuantity(id, 'Lining', 'Width');
              }
              if (edit === 'other property' || edit === 'both') view.setProperty(id, 'Other', 'C', 'c');
              if (edit === 'predefined') view.setProperty(id, 'Lining', 'LiningDepth', 60);
              if (edit === 'unrecorded') view.setProperty(id, 'Lining', 'LiningDepth', 60, PropertyValueType.Real, undefined, true);
              if (late) attach(view);
              const check = () => view.refuseBlindEdits(id, late ? base : base(), ['Lining']);
              if (edit === 'predefined' || edit === 'unrecorded') {
                expect(check).toThrow(/predefined property set/);
              } else {
                expect(check).not.toThrow();
                const sets = view.getForEntity(id, base);
                expect(sets.filter(s => s.predefined)).toEqual(base());
                expect(sets.filter(s => !s.predefined && s.name === 'Lining').map(s => s.properties[0].value))
                  .toEqual(beside === 'create' ? ['b'] : []);
              }
            });
          }
        }
      }
    }
  }
});
