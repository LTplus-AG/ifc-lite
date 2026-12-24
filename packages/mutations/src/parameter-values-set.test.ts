/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The stored inputs of a parametric object are read-only until a change re-evaluates it (LTplus-AG/ifcx-param#34). */

import { describe, expect, it } from 'vitest';
import { PropertyTableBuilder, PropertyValueType, QuantityType, StringTable } from '@ifc-lite/data';
import { MutablePropertyView, PARAMETER_VALUES_SET } from './index.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';

const REFUSED = /IfcxParam_Values.*read-only/;

function view(): MutablePropertyView {
  const table = new PropertyTableBuilder(new StringTable());
  for (const [psetName, propName] of [[PARAMETER_VALUES_SET, 'length'], ['Pset_Own', 'Width']]) {
    table.add({ entityId: 1, psetName, psetGlobalId: psetName === PARAMETER_VALUES_SET ? PARAMETER_VALUES_SET : '', propName, propType: PropertyValueType.Real, value: 2 });
  }
  return new MutablePropertyView(table.build(), 'm');
}

describe('the IfcxParam_Values set', () => {
  const writes: Record<string, (v: MutablePropertyView) => unknown> = {
    'editing a value': v => v.setProperty(1, PARAMETER_VALUES_SET, 'length', 3, PropertyValueType.Real),
    'adding a value': v => v.setProperty(1, PARAMETER_VALUES_SET, 'extra', 3, PropertyValueType.Real),
    'deleting a value': v => v.deleteProperty(1, PARAMETER_VALUES_SET, 'length'),
    'replacing the set': v => v.createPropertySet(1, PARAMETER_VALUES_SET, [{ name: 'length', value: 3 }]),
    'deleting the set': v => v.deletePropertySet(1, PARAMETER_VALUES_SET),
    'replacing the set as a copy does': v => v.createPropertySet(1, PARAMETER_VALUES_SET, [{ name: 'length', value: 3 }], true),
    'deleting the set beside a predefined one': v => v.deletePropertySet(1, PARAMETER_VALUES_SET, { besidePredefined: true }),
    'detaching the set by GlobalId': v => v.deletePropertySet(1, PARAMETER_VALUES_SET, { globalId: PARAMETER_VALUES_SET }),
    'renaming a value': v => v.renameProperty([1], { psetName: PARAMETER_VALUES_SET, propName: 'length' }, { psetName: PARAMETER_VALUES_SET, propName: 'size' }),
    'renaming the set': v => v.renameProperty([1], { psetName: PARAMETER_VALUES_SET }, { psetName: 'Pset_Other' }),
    'moving a property into the set': v => v.renameProperty([1], { psetName: 'Pset_Own', propName: 'Width' }, { psetName: PARAMETER_VALUES_SET, propName: 'Width' }),
    'setting a quantity': v => v.setQuantity(1, PARAMETER_VALUES_SET, 'length', 3),
    'creating it as a quantity set': v => v.createQuantitySet(1, PARAMETER_VALUES_SET, [{ name: 'length', value: 3, quantityType: QuantityType.Length }]),
    'deleting a quantity': v => v.deleteQuantity(1, PARAMETER_VALUES_SET, 'length'),
    'deleting it as a quantity set': v => v.deleteQuantitySet(1, PARAMETER_VALUES_SET),
  };
  for (const [name, write] of Object.entries(writes)) {
    it(`refuses ${name} and changes nothing`, () => {
      const v = view();
      expect(() => write(v)).toThrow(REFUSED);
      expect(v.getMutationCount()).toBe(0);
      expect(v.hasPendingChanges()).toBe(false);
      expect(v.getPropertyValue(1, PARAMETER_VALUES_SET, 'length')).toBe(2);
    });
  }

  it('#14924 refuses to replay a deletion that was recorded beside a predefined set, and changes nothing', () => {
    const recorded = new MutablePropertyView(null, 'm'); // Without a reader, nothing tells that the set is read-only.
    recorded.deletePropertySet(1, PARAMETER_VALUES_SET, { besidePredefined: true });
    expect(recorded.getMutations().map(row => row.besidePredefined)).toEqual([true]);
    for (const replay of [(v: MutablePropertyView) => v.importMutations(recorded.exportMutations()), (v: MutablePropertyView) => v.applyMutations(recorded.getMutations())]) {
      const v = view();
      expect(() => replay(v)).toThrow(REFUSED);
      expect([v.getMutationCount(), v.hasPendingChanges()]).toEqual([0, false]);
      expect(v.getPropertyValue(1, PARAMETER_VALUES_SET, 'length')).toBe(2);
    }
  });

  it('#14287 allows an ordinary same-named set on a different object', () => {
    const v = view();
    v.setProperty(2, PARAMETER_VALUES_SET, 'length', 3, PropertyValueType.Real);
    expect(v.getPropertyValue(2, PARAMETER_VALUES_SET, 'length')).toBe(3);
  });

  it('#13829 still detaches an ordinary namesake on the same object by its GlobalId', () => {
    const table = new PropertyTableBuilder(new StringTable());
    for (const psetGlobalId of [PARAMETER_VALUES_SET, 'own-gid']) {
      table.add({ entityId: 1, psetName: PARAMETER_VALUES_SET, psetGlobalId, propName: 'length', propType: PropertyValueType.Real, value: 2 });
    }
    const v = new MutablePropertyView(table.build(), 'm');
    v.deletePropertySet(1, PARAMETER_VALUES_SET, { globalId: 'own-gid' });
    expect(v.getBasePropertiesForEntity(1).map(set => set.globalId)).toEqual([PARAMETER_VALUES_SET]);
  });

  it('#13829 refuses to detach the derived set before the extractor is installed', () => {
    const v = new MutablePropertyView(null, 'm');
    expect(() => v.deletePropertySet(1, PARAMETER_VALUES_SET, { globalId: PARAMETER_VALUES_SET })).toThrow(REFUSED);
    expect(v.hasPendingChanges()).toBe(false);
  });

  describe('#13829 with a stored detach of the derived set', () => {
    const derived = { name: PARAMETER_VALUES_SET, globalId: PARAMETER_VALUES_SET };
    const install = (v: MutablePropertyView, native: object) => v.setOnDemandExtractor(() => [
      { ...derived, ...native }, { ...derived, globalId: 'own-gid' }, { ...derived, globalId: 'other-gid' },
    ].map(set => ({ ...set, properties: [{ name: 'length', type: PropertyValueType.Real, value: 2 }] })));
    /** A journal from before the refusal: detach the derived set, detach a namesake, edit another set. */
    const journal = (): string => {
      const v = new MutablePropertyView(null, 'm');
      v.deletePropertySet(1, PARAMETER_VALUES_SET, { globalId: 'old-gid' });
      v.deletePropertySet(1, PARAMETER_VALUES_SET, { globalId: 'own-gid' });
      v.setProperty(1, 'Pset_Own', 'Width', 3, PropertyValueType.Real);
      return v.exportMutations().replaceAll('old-gid', PARAMETER_VALUES_SET);
    };
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const loads: Record<string, (native: object) => MutablePropertyView> = {
      'replayed before the extractor is installed': native => {
        const v = new MutablePropertyView(null, 'm');
        v.importMutations(journal());
        install(v, native);
        return v;
      },
      'replayed after the extractor is installed': native => {
        const v = new MutablePropertyView(null, 'm');
        install(v, native);
        v.importMutations(journal());
        return v;
      },
      'restored from a snapshot': native => {
        const early = new MutablePropertyView(null, 'm');
        early.importMutations(journal());
        const v = new MutablePropertyView(null, 'm');
        restoreOverlay(v, snapshotOverlay(early, options), options);
        install(v, native);
        return v;
      },
    };
    // A native record id selects a set on its own, so cover sets with and without one.
    for (const [how, load] of Object.entries(loads)) for (const native of [{}, { expressId: 7 }]) {
      it(`keeps the set visible and read-only when ${how} (${'expressId' in native ? 'with' : 'without'} a record id)`, () => {
        const v = load(native);
        expect(v.getForEntity(1).map(set => set.globalId).slice(0, 2)).toEqual([PARAMETER_VALUES_SET, 'other-gid']);
        expect(v.getPropertyValue(1, 'Pset_Own', 'Width')).toBe(3);
        const rows = v.getMutationCount();
        expect(() => v.setProperty(1, PARAMETER_VALUES_SET, 'length', 3, PropertyValueType.Real)).toThrow(REFUSED);
        expect(v.getMutationCount()).toBe(rows);
        v.deletePropertySet(1, PARAMETER_VALUES_SET, { globalId: 'other-gid' });
        expect(v.getForEntity(1).filter(set => set.name === PARAMETER_VALUES_SET).map(set => set.globalId)).toEqual([PARAMETER_VALUES_SET]);
      });
    }
  });

  describe('#14963 with a stored deletion of an ordinary set of the name', () => {
    const install = (v: MutablePropertyView, ...globalIds: string[]) => v.setOnDemandExtractor(() => globalIds.map(globalId =>
      ({ name: PARAMETER_VALUES_SET, globalId, properties: [{ name: 'length', type: PropertyValueType.Real, value: globalId === PARAMETER_VALUES_SET ? 2 : 7 }] })));
    const recorded = () => {
      const v = new MutablePropertyView(null, 'm');
      install(v, 'own-gid');
      v.deletePropertySet(1, PARAMETER_VALUES_SET);
      return v;
    };
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const loads: Record<string, (v: MutablePropertyView) => void> = {
      'replayed before the extractor is installed': v => { v.importMutations(recorded().exportMutations()); },
      'restored from a snapshot': v => { restoreOverlay(v, snapshotOverlay(recorded(), options), options); },
    };
    for (const [how, load] of Object.entries(loads)) {
      it(`keeps the derived set and hides the ordinary one when ${how}`, () => {
        const v = new MutablePropertyView(null, 'm');
        load(v);
        install(v, 'own-gid');
        expect([v.getForEntity(1), v.getPropertyValue(1, PARAMETER_VALUES_SET, 'length')]).toEqual([[], null]);
        install(v, PARAMETER_VALUES_SET, 'own-gid');
        expect(v.getForEntity(1).map(set => set.globalId)).toEqual([PARAMETER_VALUES_SET]);
        expect(v.getPropertyValue(1, PARAMETER_VALUES_SET, 'length')).toBe(2);
        expect(() => v.setProperty(1, PARAMETER_VALUES_SET, 'length', 3, PropertyValueType.Real)).toThrow(REFUSED);
      });
    }
  });

  it('leaves the other sets of the object editable', () => {
    const v = view();
    v.setProperty(1, 'Pset_Own', 'Width', 3, PropertyValueType.Real);
    expect(v.getPropertyValue(1, 'Pset_Own', 'Width')).toBe(3);
  });
});
