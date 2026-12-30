/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Unit retention and dropping when an edited property changes measure kind or value family (#14996). */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, type Property } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import { validatePropertyUnitMarks } from './property-unit-validation.js';
import type { PropertyValue } from './types.js';

const { Real, Integer, Label, Boolean: Bool, String: Str } = PropertyValueType;
const WALL = 10;
const PSET = 'Pset_Custom';

function makeView(extra: Array<Property & { expressId?: number }> = []): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => id !== WALL ? [] : [{
    name: PSET,
    globalId: 'pset-guid-1',
    properties: [
      { expressId: 101, name: 'Width', type: Real, value: 42, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' },
      { expressId: 102, name: 'Angle', type: Real, value: 45, unit: 'deg', unitSiScale: Math.PI / 180, dataType: 'IFCPLANEANGLEMEASURE' },
      { expressId: 103, name: 'Ratio', type: Real, value: 0.5, unit: '%', dataType: 'IFCRATIOMEASURE' },
      { expressId: 104, name: 'Cost', type: Real, value: 100, unit: 'EUR', dataType: 'IFCMONETARYMEASURE' },
      { expressId: 105, name: 'BlankLength', type: Str, value: null, unit: 'mm', unitSiScale: 0.001 },
      ...extra,
    ],
  }]);
  return view;
}

const readProp = (view: MutablePropertyView, name: string) =>
  view.getForEntity(WALL).flatMap(set => set.properties).find(p => p.name === name);

describe('property unit handling on measure-kind and value-family changes (#14996)', () => {
  it('drops inherited unit and SI scale when measure kind changes, and keeps an explicit new unit without old scale', () => {
    for (const nextType of ['IFCMASSMEASURE', 'IFCAREAMEASURE', 'IFCRATIOMEASURE', 'IFCREAL', 'IFCINTEGER']) {
      const view = makeView();
      const valueType = nextType === 'IFCINTEGER' ? Integer : Real;
      view.setProperty(WALL, PSET, 'Width', 5, valueType, undefined, false, nextType);
      const prop = readProp(view, 'Width');
      expect(prop, nextType).toMatchObject({ value: 5, type: valueType, dataType: nextType });
      expect(prop?.unit, `${nextType} unit`).toBeUndefined();
      expect(prop?.unitSiScale, `${nextType} unitSiScale`).toBeUndefined();
    }

    const withUnit = makeView();
    withUnit.setProperty(WALL, PSET, 'Width', 5, Real, 'kg', false, 'IFCMASSMEASURE');
    const mass = readProp(withUnit, 'Width');
    expect(mass).toMatchObject({ value: 5, type: Real, unit: 'kg', dataType: 'IFCMASSMEASURE' });
    expect(mass?.unitSiScale).toBeUndefined();
  });

  it('keeps inherited unit and SI scale when measure kind stays the same, and drops across distinct dimensionless kinds', () => {
    const view = makeView();
    view.setProperty(WALL, PSET, 'Width', 50, Real);
    expect(readProp(view, 'Width')).toMatchObject({ value: 50, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    view.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCPOSITIVELENGTHMEASURE');
    expect(readProp(view, 'Width')).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCPOSITIVELENGTHMEASURE' });

    view.setProperty(WALL, PSET, 'Width', 0, Real, undefined, false, 'IFCNONNEGATIVELENGTHMEASURE');
    expect(readProp(view, 'Width')).toMatchObject({ value: 0, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCNONNEGATIVELENGTHMEASURE' });

    view.setProperty(WALL, PSET, 'Angle', 30, Real, undefined, false, 'IFCPOSITIVEPLANEANGLEMEASURE');
    expect(readProp(view, 'Angle')).toMatchObject({ value: 30, unit: 'deg', unitSiScale: Math.PI / 180, dataType: 'IFCPOSITIVEPLANEANGLEMEASURE' });

    view.setProperty(WALL, PSET, 'Ratio', 0.25, Real, undefined, false, 'IFCNORMALISEDRATIOMEASURE');
    expect(readProp(view, 'Ratio')).toMatchObject({ value: 0.25, unit: '%', dataType: 'IFCNORMALISEDRATIOMEASURE' });

    view.setProperty(WALL, PSET, 'Ratio', 3, Integer, undefined, false, 'IFCCOUNTMEASURE');
    expect(readProp(view, 'Ratio')?.unit).toBeUndefined();

    view.setProperty(WALL, PSET, 'Cost', 200, Real, undefined, false, 'IFCMONETARYMEASURE');
    expect(readProp(view, 'Cost')).toMatchObject({ value: 200, unit: 'EUR', dataType: 'IFCMONETARYMEASURE' });

    view.setProperty(WALL, PSET, 'Cost', 5, Real, undefined, false, 'IFCLENGTHMEASURE');
    expect(readProp(view, 'Cost')?.unit).toBeUndefined();
  });

  it('keeps inherited unit, SI scale, and measure dataType on whole-number Real <-> Integer edits without explicit dataType', () => {
    const view = makeView();
    view.setProperty(WALL, PSET, 'Width', 45, Integer);
    expect(readProp(view, 'Width')).toMatchObject({
      value: 45,
      type: Real,
      unit: 'mm',
      unitSiScale: 0.001,
      dataType: 'IFCLENGTHMEASURE',
    });

    // Filling in an unset STEP placeholder (`$` with an authored Unit) with a number keeps that unit, with or without a numeric dataType.
    view.setProperty(WALL, PSET, 'BlankLength', 45, Integer);
    expect(readProp(view, 'BlankLength')).toMatchObject({ value: 45, unit: 'mm', unitSiScale: 0.001 });
    view.setProperty(WALL, PSET, 'BlankLength', 45, Real, undefined, false, 'IFCLENGTHMEASURE');
    expect(readProp(view, 'BlankLength')).toMatchObject({ value: 45, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    view.setProperty(WALL, PSET, 'BlankLength', 45, Real, undefined, false, 'IFCREAL');
    expect(readProp(view, 'BlankLength')).toMatchObject({ value: 45, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCREAL' });
  });

  it('drops inherited unit and stale dataType when turning a number into text or boolean without explicit dataType', () => {
    for (const [value, type] of [['wide', Label], ['wide', Str], [true, Bool]] as const) {
      const view = makeView();
      view.setProperty(WALL, PSET, 'Width', value, type);
      const prop = readProp(view, 'Width');
      expect(prop).toMatchObject({ value, type });
      expect(prop?.unit).toBeUndefined();
      expect(prop?.unitSiScale).toBeUndefined();
      expect(prop?.dataType).toBeUndefined();
    }
  });

  it('keeps #14668 unit: null restoring the file unit on same-kind edits, and restores units on undo/redo across kind change and rename', () => {
    // #14668: explicit unit: null restores the file unit when the measure kind stays the same.
    const v0 = makeView();
    v0.setProperty(WALL, PSET, 'Width', 1, Real, 'm');
    expect(readProp(v0, 'Width')?.unit).toBe('m');
    v0.setProperty(WALL, PSET, 'Width', 42, Real, null);
    expect(readProp(v0, 'Width')).toMatchObject({ value: 42, unit: 'mm', unitSiScale: 0.001 });

    // Kind change -> undo -> redo
    const v1 = makeView();
    const kindEdit = v1.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCMASSMEASURE');
    expect(readProp(v1, 'Width')?.unit).toBeUndefined();
    replayPropertyMutation(v1, kindEdit, 'undo', true);
    expect(readProp(v1, 'Width')).toMatchObject({ value: 42, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    replayPropertyMutation(v1, kindEdit, 'redo', true);
    expect(readProp(v1, 'Width')?.unit).toBeUndefined();
    expect(readProp(v1, 'Width')?.dataType).toBe('IFCMASSMEASURE');

    // Renamed property -> kind change -> undo -> redo
    const v2 = makeView();
    v2.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'Weight' });
    const renameMass = v2.setProperty(WALL, PSET, 'Weight', 5, Real, undefined, false, 'IFCMASSMEASURE');
    expect(readProp(v2, 'Weight')?.unit).toBeUndefined();
    expect(readProp(v2, 'Weight')?.dataType).toBe('IFCMASSMEASURE');
    replayPropertyMutation(v2, renameMass, 'undo', true);
    expect(readProp(v2, 'Weight')).toMatchObject({ value: 42, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    replayPropertyMutation(v2, renameMass, 'redo', true);
    expect(readProp(v2, 'Weight')?.unit).toBeUndefined();
  });

  it('keeps set/property names with colons and dots separate alongside kept/dropped units and undo (#14841, #14996)', () => {
    const openDisambiguated = () => {
      const view = new MutablePropertyView(null, 'm');
      view.setOnDemandExtractor(id => id !== WALL ? [] : [
        {
          name: 'P:Sub',
          globalId: 'g-colon',
          properties: [{ expressId: 201, name: 'Width.1', type: Real, value: 42, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' }],
        },
        {
          name: 'P',
          globalId: 'g-plain',
          properties: [{ expressId: 202, name: 'Sub:Width.1', type: Real, value: 10, unit: 'kg', unitSiScale: 1, dataType: 'IFCMASSMEASURE' }],
        },
      ]);
      return view;
    };
    const read = (view: MutablePropertyView, setName: string, propName: string) =>
      view.getForEntity(WALL).find(s => s.name === setName)?.properties.find(p => p.name === propName);

    const view = openDisambiguated();
    // Whole-number edit on `P:Sub` / `Width.1` keeps mm & IFCLENGTHMEASURE without touching `P` / `Sub:Width.1`.
    const keepEdit = view.setProperty(WALL, 'P:Sub', 'Width.1', 45, Integer);
    expect(read(view, 'P:Sub', 'Width.1')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(read(view, 'P', 'Sub:Width.1')).toMatchObject({ value: 10, type: Real, unit: 'kg', unitSiScale: 1, dataType: 'IFCMASSMEASURE' });

    // Measure-kind change on `P` / `Sub:Width.1` drops kg without touching `P:Sub` / `Width.1`.
    const dropEdit = view.setProperty(WALL, 'P', 'Sub:Width.1', 5, Real, undefined, false, 'IFCLENGTHMEASURE');
    expect(read(view, 'P', 'Sub:Width.1')).toMatchObject({ value: 5, type: Real, dataType: 'IFCLENGTHMEASURE' });
    expect(read(view, 'P', 'Sub:Width.1')?.unit).toBeUndefined();
    expect(read(view, 'P:Sub', 'Width.1')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // Exported journal replay keeps both rows and their units separate.
    const replayed = openDisambiguated();
    replayed.importMutations(view.exportMutations());
    expect(read(replayed, 'P:Sub', 'Width.1')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(read(replayed, 'P', 'Sub:Width.1')?.unit).toBeUndefined();

    // Undo restores both independently.
    replayPropertyMutation(view, dropEdit, 'undo', true);
    expect(read(view, 'P', 'Sub:Width.1')).toMatchObject({ value: 10, type: Real, unit: 'kg', unitSiScale: 1, dataType: 'IFCMASSMEASURE' });
    expect(read(view, 'P:Sub', 'Width.1')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    replayPropertyMutation(view, keepEdit, 'undo', true);
    expect(read(view, 'P:Sub', 'Width.1')).toMatchObject({ value: 42, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
  });

  it('renamed property compares against the file member across chained edits, unit: null, and out-of-order undo/redo + journal replay (A2, #14989, #14996)', () => {
    const replayJournal = (view: MutablePropertyView) => {
      const fresh = makeView();
      fresh.importMutations(view.exportMutations());
      return fresh;
    };

    // A2a: Width 42 mm -> rename W -> 'wide' (Label) -> 45 (Real): recovers file's mm and IFCLENGTHMEASURE.
    const va = makeView();
    va.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'W' });
    va.setProperty(WALL, PSET, 'W', 'wide', Label);
    va.setProperty(WALL, PSET, 'W', 45, Real);
    expect(readProp(va, 'W')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(readProp(replayJournal(va), 'W')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // A2b: Width 42 mm -> rename W -> 5 (IFCMASSMEASURE) -> 6 with unit: null: must NOT put mm on a mass or stamp unitFromFile.
    const vb = makeView();
    vb.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'W' });
    vb.setProperty(WALL, PSET, 'W', 5, Real, undefined, false, 'IFCMASSMEASURE');
    const nullOnMass = vb.setProperty(WALL, PSET, 'W', 6, Real, null);
    expect(readProp(vb, 'W')).toMatchObject({ value: 6, type: Real, dataType: 'IFCMASSMEASURE' });
    expect(readProp(vb, 'W')?.unit).toBeUndefined();
    expect(nullOnMass.unitFromFile).toBeUndefined();
    expect(readProp(replayJournal(vb), 'W')?.unit).toBeUndefined();

    // A2c (text -> number): rename -> T='wide' -> D=45; undo T, redo D -> session and journal replay both show 45 mm.
    const vc1 = makeView();
    vc1.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'W' });
    const editText = vc1.setProperty(WALL, PSET, 'W', 'wide', Label);
    const editNum = vc1.setProperty(WALL, PSET, 'W', 45, Real);
    replayPropertyMutation(vc1, editText, 'undo', true);
    replayPropertyMutation(vc1, editNum, 'redo', true);
    expect(readProp(vc1, 'W')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(readProp(replayJournal(vc1), 'W')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // A2c (mass -> length): rename -> T=mass -> D=IFCLENGTHMEASURE; undo T, redo D -> session and journal replay both show 45 mm.
    const vc2 = makeView();
    vc2.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'W' });
    const editMass = vc2.setProperty(WALL, PSET, 'W', 5, Real, undefined, false, 'IFCMASSMEASURE');
    const editLen = vc2.setProperty(WALL, PSET, 'W', 45, Real, undefined, false, 'IFCLENGTHMEASURE');
    replayPropertyMutation(vc2, editMass, 'undo', true);
    replayPropertyMutation(vc2, editLen, 'redo', true);
    expect(readProp(vc2, 'W')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(readProp(replayJournal(vc2), 'W')).toMatchObject({ value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // Session unit set on a different measure kind (5 kg IFCMASSMEASURE) stays when a follow-up plain numeric edit keeps mass.
    const vd = makeView();
    vd.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'W' });
    vd.setProperty(WALL, PSET, 'W', 5, Real, 'kg', false, 'IFCMASSMEASURE');
    vd.setProperty(WALL, PSET, 'W', 6, Real);
    expect(readProp(vd, 'W')).toMatchObject({ value: 6, type: Real, unit: 'kg', dataType: 'IFCMASSMEASURE' });
  });

  it('keeps unit and measure dataType when an IFCPROPERTYLISTVALUE of lengths is set to a single number (A3, #14996)', () => {
    const view = makeView([
      { expressId: 106, name: 'Lengths', type: Str, value: [10, 20], unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' },
    ]);
    view.setProperty(WALL, PSET, 'Lengths', 5, Integer);
    expect(readProp(view, 'Lengths')).toMatchObject({
      value: 5,
      type: Real,
      unit: 'mm',
      unitSiScale: 0.001,
      dataType: 'IFCLENGTHMEASURE',
    });

    // Turning a list of lengths into text still drops the unit and stale measure dataType.
    const textView = makeView([
      { expressId: 106, name: 'Lengths', type: Str, value: [10, 20], unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' },
    ]);
    textView.setProperty(WALL, PSET, 'Lengths', 'wide', Label);
    expect(readProp(textView, 'Lengths')).toMatchObject({ value: 'wide', type: Label });
    expect(readProp(textView, 'Lengths')?.unit).toBeUndefined();
    expect(readProp(textView, 'Lengths')?.dataType).toBeUndefined();
  });

  it('renamed property after kind/text/boolean change survives export/import, undo/redo, and saved session restore (#14996, #15349)', () => {
    const HASH = 'a'.repeat(64);
    const snapOf = (prop: Property | undefined) => prop && {
      value: prop.value,
      type: prop.type,
      unit: prop.unit,
      unitSiScale: prop.unitSiScale,
      unitSiOffset: prop.unitSiOffset,
      dataType: prop.dataType,
    };

    for (const source of ['file', 'session'] as const) {
      const open = () => {
        const view = makeView();
        if (source === 'session') {
          view.createPropertySet(WALL, 'Pset_Session', [
            { name: 'Width', value: 42, type: Real, unit: 'mm', dataType: 'IFCLENGTHMEASURE' },
          ]);
        }
        return view;
      };
      const pset = source === 'file' ? PSET : 'Pset_Session';
      const view = open();
      view.renameProperty([WALL], { psetName: pset, propName: 'Width' }, { psetName: pset, propName: 'R' });
      const beforeEdit = snapOf(readProp(view, 'R'));
      view.setAttribute(WALL, 'Name', 'Renamed Wall');
      const edit = view.setProperty(WALL, pset, 'R', 'x', Label);
      const afterEdit = snapOf(readProp(view, 'R'));
      expect(afterEdit).toEqual({ value: 'x', type: Label, unit: undefined, unitSiScale: undefined, unitSiOffset: undefined, dataType: undefined });

      // Export + import must not refuse the change file or drop the sibling Name edit.
      const imported = makeView();
      imported.importMutations(view.exportMutations());
      expect(snapOf(readProp(imported, 'R'))).toEqual(afterEdit);
      expect(imported.getAttributeMutationsForEntity(WALL)).toEqual([{ name: 'Name', value: 'Renamed Wall' }]);

      // Saved session snapshot + restore must succeed and preserve the dropped unit.
      const restored = makeView();
      restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: HASH }), { sourceContentHash: HASH });
      expect(snapOf(readProp(restored, 'R'))).toEqual(afterEdit);

      // Step-by-step undo and redo must not throw and must match live states.
      replayPropertyMutation(view, edit, 'undo', true);
      expect(snapOf(readProp(view, 'R'))).toEqual(beforeEdit);
      replayPropertyMutation(view, edit, 'redo', true);
      expect(snapOf(readProp(view, 'R'))).toEqual(afterEdit);
    }

    // Tampered journal claiming unitChanged: true while rows.after still carries a unit must still throw.
    expect(() => validatePropertyUnitMarks({
      type: 'UPDATE_PROPERTY',
      unit: undefined,
      rows: {
        before: null,
        after: {
          operation: 'SET',
          value: 'x',
          valueType: Label,
          renamedFrom: {
            psetName: PSET,
            property: { name: 'Width', type: Real, value: 42, unit: 'ft' },
            edited: true,
            unitChanged: true,
          },
        },
      },
    })).toThrow('Property journal unit removal conflicts with rows.after.');
  });

  it('renamed property keeps measure dataType on import after text then named unit (ft and mm) (#14996, #15349)', () => {
    const HASH = 'b'.repeat(64);
    const snapOf = (prop: Property | undefined) => prop && {
      value: prop.value,
      type: prop.type,
      unit: prop.unit,
      unitSiScale: prop.unitSiScale,
      unitSiOffset: prop.unitSiOffset,
      dataType: prop.dataType,
    };

    for (const finalUnit of ['ft', 'mm'] as const) {
      const view = makeView();
      view.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R' });
      view.setProperty(WALL, PSET, 'R', 10, Real, 'ft');
      view.setProperty(WALL, PSET, 'R', 'x', Label);
      view.setProperty(WALL, PSET, 'R', 7, Real, finalUnit);

      const expected = {
        value: 7,
        type: Real,
        unit: finalUnit,
        unitSiScale: finalUnit === 'mm' ? 0.001 : undefined,
        unitSiOffset: undefined,
        dataType: 'IFCLENGTHMEASURE',
      };
      expect(snapOf(readProp(view, 'R'))).toEqual(expected);

      const imported = makeView();
      imported.importMutations(view.exportMutations());
      expect(snapOf(readProp(imported, 'R'))).toEqual(expected);

      const restored = makeView();
      restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: HASH }), { sourceContentHash: HASH });
      expect(snapOf(readProp(restored, 'R'))).toEqual(expected);
    }
  });

  it('renamed property stays consistent across export/import, saved session, and undo/redo for all 1-to-3 edit sequences of 7 kinds (file and session) (#14996, #15349)', () => {
    const HASH = 'c'.repeat(64);
    type EditKind = 'plain' | 'ft' | 'mm' | 'null' | 'label' | 'bool' | 'mass';
    const kinds: readonly EditKind[] = ['plain', 'ft', 'mm', 'null', 'label', 'bool', 'mass'];
    const applyKind = (view: MutablePropertyView, pset: string, kind: EditKind, step: number) => {
      switch (kind) {
        case 'plain': return view.setProperty(WALL, pset, 'R', 10 + step, Real);
        case 'ft': return view.setProperty(WALL, pset, 'R', 20 + step, Real, 'ft');
        case 'mm': return view.setProperty(WALL, pset, 'R', 30 + step, Real, 'mm');
        case 'null': return view.setProperty(WALL, pset, 'R', 40 + step, Real, null);
        case 'label': return view.setProperty(WALL, pset, 'R', `text-${step}`, Label);
        case 'bool': return view.setProperty(WALL, pset, 'R', step % 2 === 0, Bool);
        case 'mass': return view.setProperty(WALL, pset, 'R', 50 + step, Real, undefined, false, 'IFCMASSMEASURE');
      }
    };
    const snapOf = (prop: Property | undefined) => prop && {
      value: prop.value,
      type: prop.type,
      unit: prop.unit,
      unitSiScale: prop.unitSiScale,
      unitSiOffset: prop.unitSiOffset,
      dataType: prop.dataType,
    };

    const sequences: EditKind[][] = [];
    for (const a of kinds) {
      sequences.push([a]);
      for (const b of kinds) {
        sequences.push([a, b]);
        for (const c of kinds) sequences.push([a, b, c]);
      }
    }
    expect(sequences.length).toBe(399);

    for (const source of ['file', 'session'] as const) {
      const pset = source === 'file' ? PSET : 'Pset_Session';
      const open = () => {
        const view = makeView();
        if (source === 'session') {
          view.createPropertySet(WALL, pset, [
            { name: 'Width', value: 3000, type: Real, unit: 'mm', dataType: 'IFCLENGTHMEASURE' },
          ]);
        }
        return view;
      };

      for (const seq of sequences) {
        const view = open();
        view.renameProperty([WALL], { psetName: pset, propName: 'Width' }, { psetName: pset, propName: 'R' });
        const states = [snapOf(readProp(view, 'R'))];
        const edits = seq.map((kind, i) => {
          const m = applyKind(view, pset, kind, i + 1);
          states.push(snapOf(readProp(view, 'R')));
          return m;
        });
        const finalState = states[states.length - 1];

        // 1. Export + import matches live state.
        const imported = makeView();
        imported.importMutations(view.exportMutations());
        expect(snapOf(readProp(imported, 'R')), `${source} import [${seq.join(',')}]`).toEqual(finalState);

        // 2. Saved session snapshot + restore matches live state (checked on 1-2 step sequences + selected 3-step to keep runtime fast).
        if (seq.length <= 2 || seq[2] === 'mass' || seq[2] === 'label' || seq[2] === 'ft') {
          const restored = makeView();
          restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: HASH }), { sourceContentHash: HASH });
          expect(snapOf(readProp(restored, 'R')), `${source} snapshot [${seq.join(',')}]`).toEqual(finalState);
        }

        // 3. Step-by-step undo and redo match every intermediate live state.
        for (let i = edits.length - 1; i >= 0; i--) {
          replayPropertyMutation(view, edits[i], 'undo', true);
          expect(snapOf(readProp(view, 'R')), `${source} undo#${i} [${seq.join(',')}]`).toEqual(states[i]);
        }
        for (let i = 0; i < edits.length; i++) {
          replayPropertyMutation(view, edits[i], 'redo', true);
          expect(snapOf(readProp(view, 'R')), `${source} redo#${i} [${seq.join(',')}]`).toEqual(states[i + 1]);
        }
      }
    }
  }, 30_000);

  it('refuses a damaged saved session missing unit/unitUnscaled/rows.after units while unitChanged stays true (#14996, #15349)', () => {
    const HASH = 'd'.repeat(64);
    const view = makeView();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R' });
    view.setProperty(WALL, PSET, 'R', 5, Real, 'ft');

    const snap = JSON.parse(snapshotOverlay(view, { sourceContentHash: HASH })) as {
      journal: Array<{
        unit?: string;
        unitUnscaled?: true;
        rows?: { after?: { unit?: string; renamedFrom?: { unitChanged?: boolean; property: { unit?: string } } } };
      }>;
    };
    const last = snap.journal[snap.journal.length - 1];
    expect(last.unit).toBe('ft');
    expect(last.unitUnscaled).toBe(true);
    delete last.unit;
    delete last.unitUnscaled;
    delete last.rows?.after?.unit;
    delete last.rows?.after?.renamedFrom?.property.unit;
    expect(last.rows?.after?.renamedFrom?.unitChanged).toBe(true);

    const restored = makeView();
    expect(() => restoreOverlay(restored, JSON.stringify(snap), { sourceContentHash: HASH }))
      .toThrow('Property journal unit removal conflicts with rows.after.');

    // Tampered unitDropped mark conflicts are also refused.
    expect(() => validatePropertyUnitMarks({ type: 'UPDATE_PROPERTY', unitDropped: true, unit: 'mm' }))
      .toThrow('Conflicting property journal unitDropped mark.');
    expect(() => validatePropertyUnitMarks({
      type: 'UPDATE_PROPERTY',
      unitDropped: true,
      rows: {
        before: null,
        after: {
          operation: 'SET',
          value: 'x',
          valueType: Label,
          renamedFrom: {
            psetName: PSET,
            property: { name: 'Width', type: Label, value: 'x', unit: 'mm' },
            edited: true,
            unitChanged: true,
          },
        },
      },
    })).toThrow('Property journal unitDropped mark conflicts with rows.after.');

    // Re-renaming a property whose unit was dropped (Width -> R1 -> 'wide' -> R2) stamps unitDropped and restores cleanly.
    const reRenamed = makeView();
    reRenamed.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R1' });
    const dropEdit = reRenamed.setProperty(WALL, PSET, 'R1', 'wide', Label);
    expect(dropEdit.unitDropped).toBe(true);
    reRenamed.renameProperty([WALL], { psetName: PSET, propName: 'R1' }, { psetName: PSET, propName: 'R2' });
    const reSnap = snapshotOverlay(reRenamed, { sourceContentHash: HASH });
    const reRestored = makeView();
    restoreOverlay(reRestored, reSnap, { sourceContentHash: HASH });
    expect(readProp(reRestored, 'R2')).toMatchObject({ value: 'wide', type: Label });
    expect(readProp(reRestored, 'R2')?.unit).toBeUndefined();
  });

  it('never refuses undamaged sessions saved before unitDropped existed (released version and #15349 shapes) (#14996)', () => {
    const HASH = 'e'.repeat(64);
    const makeBase = () => {
      const view = makeView();
      view.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R' });
      view.setProperty(WALL, PSET, 'R', 50, Real);
      view.setProperty(WALL, PSET, 'R', 5, Real, 'ft');
      view.setProperty(WALL, PSET, 'R', 60, Real, null);
      return JSON.parse(snapshotOverlay(view, { sourceContentHash: HASH })) as {
        journal: Array<{
          type: string;
          newValue?: unknown;
          valueType?: PropertyValueType;
          unit?: string;
          unitFromFile?: true;
          unitUnscaled?: true;
          unitSiScale?: number;
          unitDropped?: true;
          rows?: { after?: { value?: unknown; valueType?: PropertyValueType; unit?: string; renamedFrom?: { unitChanged?: boolean; property: Property } } };
        }>;
      };
    };

    // 1. Released-version shape (no unitFromFile, no unitUnscaled, no unitDropped; older text edit kept unitChanged: false + mm).
    const releasedSnap = makeBase();
    for (const row of releasedSnap.journal) {
      if (row.unitFromFile) {
        delete row.unitFromFile;
        delete row.unit;
      }
      delete row.unitUnscaled;
      delete row.unitDropped;
    }
    const textEdit = releasedSnap.journal[2];
    textEdit.newValue = 'legacy-text';
    textEdit.valueType = Label;
    if (textEdit.rows?.after) {
      textEdit.rows.after.value = 'legacy-text';
      textEdit.rows.after.valueType = Label;
      if (textEdit.rows.after.renamedFrom) {
        textEdit.rows.after.renamedFrom.unitChanged = false;
        textEdit.rows.after.renamedFrom.property = { ...textEdit.rows.after.renamedFrom.property, value: 'legacy-text', type: Label, unit: 'mm', unitSiScale: 0.001 };
      }
    }
    const restoredReleased = makeView();
    expect(() => restoreOverlay(restoredReleased, JSON.stringify(releasedSnap), { sourceContentHash: HASH })).not.toThrow();
    expect(readProp(restoredReleased, 'R')).toMatchObject({ value: 60, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // 2. #15349-alone shape (has unitFromFile and unitUnscaled, no unitDropped; older text edit kept unitFromFile: true + mm).
    const pr15349Snap = makeBase();
    const edit15349 = pr15349Snap.journal[2];
    edit15349.newValue = 'legacy-15349';
    edit15349.valueType = Label;
    if (edit15349.rows?.after) {
      edit15349.rows.after.value = 'legacy-15349';
      edit15349.rows.after.valueType = Label;
      if (edit15349.rows.after.renamedFrom) {
        edit15349.rows.after.renamedFrom.unitChanged = false;
        edit15349.rows.after.renamedFrom.property = { ...edit15349.rows.after.renamedFrom.property, value: 'legacy-15349', type: Label, unit: 'mm', unitSiScale: 0.001 };
      }
    }
    const restored15349 = makeView();
    expect(() => restoreOverlay(restored15349, JSON.stringify(pr15349Snap), { sourceContentHash: HASH })).not.toThrow();
    expect(readProp(restored15349, 'R')).toMatchObject({ value: 60, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
  });

  it('keeps Real valueType and IFCLENGTHMEASURE when a renamed length is edited with a whole number (Integer) across live, import, restore, and undo/redo (#14996)', () => {
    const HASH = 'f'.repeat(64);
    const expected = { value: 45, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' };
    const snapOf = (prop: Property | undefined) => prop && {
      value: prop.value, type: prop.type, unit: prop.unit, unitSiScale: prop.unitSiScale, dataType: prop.dataType,
    };

    const view = makeView();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R' });
    const whole = view.setProperty(WALL, PSET, 'R', 45, Integer);
    expect(snapOf(readProp(view, 'R'))).toEqual(expected);

    const imported = makeView();
    imported.importMutations(view.exportMutations());
    expect(snapOf(readProp(imported, 'R'))).toEqual(expected);

    const restored = makeView();
    restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: HASH }), { sourceContentHash: HASH });
    expect(snapOf(readProp(restored, 'R'))).toEqual(expected);

    replayPropertyMutation(view, whole, 'undo', true);
    expect(snapOf(readProp(view, 'R'))).toEqual({ value: 42, type: Real, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    replayPropertyMutation(view, whole, 'redo', true);
    expect(snapOf(readProp(view, 'R'))).toEqual(expected);

    // Whole-number edit after changing a renamed length to mass keeps Real + IFCMASSMEASURE (no unit).
    view.setProperty(WALL, PSET, 'R', 5, Real, undefined, false, 'IFCMASSMEASURE');
    view.setProperty(WALL, PSET, 'R', 7, Integer);
    expect(snapOf(readProp(view, 'R'))).toEqual({ value: 7, type: Real, unit: undefined, unitSiScale: undefined, dataType: 'IFCMASSMEASURE' });

    // Explicit IFCINTEGER on a renamed length still yields Integer with no unit.
    view.setProperty(WALL, PSET, 'R', 9, Integer, undefined, false, 'IFCINTEGER');
    expect(snapOf(readProp(view, 'R'))).toEqual({ value: 9, type: Integer, unit: undefined, unitSiScale: undefined, dataType: 'IFCINTEGER' });
  });

  it('stays consistent when edits precede and follow a rename across live, import, restore, and undo/redo (#14996, #15349)', () => {
    const HASH = '1'.repeat(64);
    type EditKind = 'plain' | 'int' | 'ft' | 'null' | 'label' | 'mass';
    const kinds: readonly EditKind[] = ['plain', 'int', 'ft', 'null', 'label', 'mass'];
    const apply = (view: MutablePropertyView, propName: string, kind: EditKind, step: number) => {
      switch (kind) {
        case 'plain': return view.setProperty(WALL, PSET, propName, 10 + step, Real);
        case 'int': return view.setProperty(WALL, PSET, propName, 20 + step, Integer);
        case 'ft': return view.setProperty(WALL, PSET, propName, 30 + step, Real, 'ft');
        case 'null': return view.setProperty(WALL, PSET, propName, 40 + step, Real, null);
        case 'label': return view.setProperty(WALL, PSET, propName, `t-${step}`, Label);
        case 'mass': return view.setProperty(WALL, PSET, propName, 50 + step, Real, undefined, false, 'IFCMASSMEASURE');
      }
    };
    const snapOf = (prop: Property | undefined) => prop && {
      value: prop.value, type: prop.type, unit: prop.unit, unitSiScale: prop.unitSiScale, unitSiOffset: prop.unitSiOffset, dataType: prop.dataType,
    };

    for (const before of kinds) {
      for (const after of [undefined, ...kinds] as const) {
        const view = makeView();
        apply(view, 'Width', before, 1);
        view.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R' });
        const afterRename = snapOf(readProp(view, 'R'));
        const afterEdit = after ? apply(view, 'R', after, 2) : undefined;
        const finalState = snapOf(readProp(view, 'R'));

        const imported = makeView();
        imported.importMutations(view.exportMutations());
        expect(snapOf(readProp(imported, 'R')), `before=${before} after=${after ?? 'none'} import`).toEqual(finalState);

        const restored = makeView();
        restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: HASH }), { sourceContentHash: HASH });
        expect(snapOf(readProp(restored, 'R')), `before=${before} after=${after ?? 'none'} restore`).toEqual(finalState);

        if (afterEdit) {
          replayPropertyMutation(view, afterEdit, 'undo', true);
          expect(snapOf(readProp(view, 'R')), `before=${before} after=${after} undo`).toEqual(afterRename);
          replayPropertyMutation(view, afterEdit, 'redo', true);
          expect(snapOf(readProp(view, 'R')), `before=${before} after=${after} redo`).toEqual(finalState);
        }
      }
    }
  });

  // Twin of `a_value_that_is_no_number_takes_over_no_unit` in rust/export/tests/step_log_property_units_14996.rs.
  const TEXTS = [
    { expressId: 107, name: 'Note', type: Str, value: 'old', unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLABEL' },
    { expressId: 108, name: 'Flag', type: Bool, value: true, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCBOOLEAN' },
    { expressId: 109, name: 'State', type: PropertyValueType.Logical, value: true, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLOGICAL' },
    { expressId: 110, name: 'Plain', type: Str, value: 'old', dataType: 'IFCLABEL' },
  ];

  it('gives text, booleans, logical values, enumerations and lists no unit of the file, whatever the property held before', () => {
    const { Identifier, Text, Logical, Enum, List } = PropertyValueType;
    const edits: Array<[PropertyValue, PropertyValueType]> = [
      ['new', Str], ['new', Label], ['new', Identifier], ['new', Text], [false, Bool], [false, Logical], [null, Logical], ['NEW', Enum], [['a', 'b'], List],
    ];
    for (const name of ['Width', 'BlankLength', 'Note', 'Flag', 'State']) {
      for (const [value, type] of edits) {
        const view = makeView(TEXTS);
        view.setProperty(WALL, PSET, name, value, type);
        const prop = readProp(view, name);
        expect(prop?.unit, `${name} as type ${type}`).toBeUndefined();
        expect(prop?.unitSiScale, `${name} as type ${type}`).toBeUndefined();
      }
    }
  });

  it('keeps a unit the edit names beside text, does not pass it on to a later text, and keeps the unit of a cleared value', () => {
    const view = makeView(TEXTS);
    view.setProperty(WALL, PSET, 'Note', 'new', Label, 'm');
    expect(readProp(view, 'Note')).toMatchObject({ value: 'new', unit: 'm' });
    view.setProperty(WALL, PSET, 'Note', 'newer', Label);
    expect(readProp(view, 'Note')?.unit).toBeUndefined();

    view.setProperty(WALL, PSET, 'Width', null, Real);
    expect(readProp(view, 'Width')).toMatchObject({ value: null, unit: 'mm', unitSiScale: 0.001 });
    view.setProperty(WALL, PSET, 'BlankLength', 'none', Label);
    expect(readProp(view, 'BlankLength')?.unit).toBeUndefined();
    view.setProperty(WALL, PSET, 'BlankLength', null, Str);
    expect(readProp(view, 'BlankLength')).toMatchObject({ value: null, unit: 'mm', unitSiScale: 0.001 });
  });

  it('drops the unit of a renamed text when it is edited, not when it is renamed, in the journal, a saved session, undo and redo', () => {
    const HASH = 'a'.repeat(64);
    const view = makeView(TEXTS);
    view.renameProperty([WALL], { psetName: PSET, propName: 'Note' }, { psetName: PSET, propName: 'R' });
    expect(readProp(view, 'R')).toMatchObject({ value: 'old', unit: 'mm' });
    const edit = view.setProperty(WALL, PSET, 'R', 'new', Label);
    expect(edit.unitDropped).toBe(true);
    expect(readProp(view, 'R')?.unit).toBeUndefined();

    const imported = makeView(TEXTS);
    imported.importMutations(view.exportMutations());
    expect(readProp(imported, 'R')).toMatchObject({ value: 'new' });
    expect(readProp(imported, 'R')?.unit).toBeUndefined();
    const restored = makeView(TEXTS);
    restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: HASH }), { sourceContentHash: HASH });
    expect(readProp(restored, 'R')?.unit).toBeUndefined();

    replayPropertyMutation(view, edit, 'undo', true);
    expect(readProp(view, 'R')).toMatchObject({ value: 'old', unit: 'mm' });
    replayPropertyMutation(view, edit, 'redo', true);
    expect(readProp(view, 'R')?.unit).toBeUndefined();
    // Cleared again, it holds no text any more and is judged by the file like a property that was not renamed.
    view.setProperty(WALL, PSET, 'R', null, Str);
    expect(readProp(view, 'R')).toMatchObject({ value: null, unit: 'mm' });

    // A text that never had a unit has none to drop.
    view.renameProperty([WALL], { psetName: PSET, propName: 'Plain' }, { psetName: PSET, propName: 'S' });
    expect(view.setProperty(WALL, PSET, 'S', 'new', Label).unitDropped).toBeUndefined();
  });

  // Twin of `a_cleared_value_is_still_in_its_unit` in rust/export/tests/step_log_property_units_14996.rs.
  it('keeps the unit of a cleared property, whatever it held before and whatever type the empty value has', () => {
    const { Identifier, Text } = PropertyValueType;
    const inFileUnit = { value: null, unit: 'mm', unitSiScale: 0.001 };
    for (const name of ['Width', 'BlankLength', 'Note', 'Flag', 'State']) {
      for (const type of [Str, Label, Identifier, Text, Real, Integer]) {
        const view = makeView(TEXTS);
        view.setProperty(WALL, PSET, name, null, type);
        expect(readProp(view, name), `${name} as type ${type}`).toMatchObject(inFileUnit);
      }
    }
    // A text type names no measure. Only a measure of another kind takes the unit away.
    for (const [name, type, dataType, kept] of [
      ['Width', Str, 'IFCLABEL', true], ['Width', Str, 'IFCPOSITIVELENGTHMEASURE', true], ['BlankLength', Str, 'IFCLENGTHMEASURE', true],
      ['Width', Real, 'IFCMASSMEASURE', false], ['Width', Str, 'IFCMASSMEASURE', false],
    ] as const) {
      const view = makeView();
      view.setProperty(WALL, PSET, name, null, type, undefined, false, dataType);
      expect(readProp(view, name)?.unit, `${name} as ${dataType}`).toBe(kept ? 'mm' : undefined);
    }
  });

  it('keeps the unit of a renamed length that is cleared, in the journal, undo and redo', () => {
    const view = makeView();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R' });
    const edit = view.setProperty(WALL, PSET, 'R', null, Str);
    expect(edit.unitDropped).toBeUndefined();
    const cleared = { value: null, unit: 'mm', unitSiScale: 0.001 };
    expect(readProp(view, 'R')).toMatchObject(cleared);
    const imported = makeView();
    imported.importMutations(view.exportMutations());
    expect(readProp(imported, 'R')).toMatchObject(cleared);
    replayPropertyMutation(view, edit, 'undo', true);
    expect(readProp(view, 'R')).toMatchObject({ value: 42, unit: 'mm', unitSiScale: 0.001 });
    replayPropertyMutation(view, edit, 'redo', true);
    expect(readProp(view, 'R')).toMatchObject(cleared);
  });
});
