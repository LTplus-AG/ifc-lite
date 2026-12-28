/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** STEP export, IFCX export, and parser measure-kind parity for edited property units (#14996). */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, measureUnit, measureUnitTypes, type IfcEntity } from '@ifc-lite/parser';
import { MutablePropertyView, replayPropertyMutation, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { Ifc5Exporter, exportIfcxToStep } from './ifc5-exporter.js';
import { editedSourceMemberUnits } from './step-pset-copy-on-write.js';

const { Real, Integer, Label, Boolean: Bool } = PropertyValueType;
const WALL = 10;
const PSET = 'Pset_Custom';

const MODEL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('unit-change.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0xScRe4drECQ4DMSqUjd6d',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#5=IFCBUILDING('0xScRe4drECQ4DMSqUjd6e',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#6=IFCBUILDINGSTOREY('0xScRe4drECQ4DMSqUjd6f',$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);
#7=IFCRELAGGREGATES('0xScRe4drECQ4DMSqUjd6g',$,$,$,#1,(#5));
#8=IFCRELAGGREGATES('0xScRe4drECQ4DMSqUjd6h',$,$,$,#5,(#6));
#9=IFCRELCONTAINEDINSPATIALSTRUCTURE('0xScRe4drECQ4DMSqUjd6i',$,$,$,(#10),#6);
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCWALL('1xScRe4drECQ4DMSqUjd6d',$,'Wall-1',$,$,$,$,$,.STANDARD.);
#20=IFCPROPERTYSET('2xScRe4drECQ4DMSqUjd6d',$,'Pset_Custom',$,(#21,#23));
#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(42.),#31);
#23=IFCPROPERTYSINGLEVALUE('BlankLength',$,$,#31);
#22=IFCRELDEFINESBYPROPERTIES('3xScRe4drECQ4DMSqUjd6d',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;
`;

async function openModel() {
  const bytes = new TextEncoder().encode(MODEL_IFC);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

function propLine(stepText: string, name: string): string {
  const line = stepText.split('\n').find((l) => l.includes(`IFCPROPERTYSINGLEVALUE('${name}'`));
  if (!line) throw new Error(`${name} line missing in:\n${stepText}`);
  return line;
}

describe('STEP and IFCX export property unit handling on type/kind changes (#14996)', () => {
  it('STEP export keeps IFCLENGTHMEASURE(45.),#31 on whole-number edit, drops #31 on kind/text/boolean/explicit-IFCINTEGER change, and restores on undo', async () => {
    const { store, view } = await openModel();
    const exportStep = (preserveSource = false) =>
      new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource }).content);

    // Whole-number edit (inferred Integer, no dataType) keeps IFCLENGTHMEASURE(45.),#31 on both fast path and copy-on-write.
    const wholeNum = view.setProperty(WALL, PSET, 'Width', 45, Integer);
    expect(propLine(exportStep(true), 'Width')).toMatch(/^#21=IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);
    replayPropertyMutation(view, wholeNum, 'undo', true);

    // Filling in an unset placeholder ($) with a number keeps its authored unit #31, with or without a numeric dataType.
    const fillBlank = view.setProperty(WALL, PSET, 'BlankLength', 45, Integer);
    expect(propLine(exportStep(true), 'BlankLength')).toMatch(/#31\);/);
    expect(propLine(exportStep(false), 'BlankLength')).toMatch(/#31\);/);
    replayPropertyMutation(view, fillBlank, 'undo', true);

    const fillBlankTyped = view.setProperty(WALL, PSET, 'BlankLength', 45, Real, undefined, false, 'IFCLENGTHMEASURE');
    expect(propLine(exportStep(true), 'BlankLength')).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);
    expect(propLine(exportStep(false), 'BlankLength')).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);
    replayPropertyMutation(view, fillBlankTyped, 'undo', true);

    // Same measure kind keeps #31 (mm).
    const sameKind = view.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCPOSITIVELENGTHMEASURE');
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCPOSITIVELENGTHMEASURE\(5\.?\),#31\);/);
    expect(propLine(exportStep(true), 'Width')).toMatch(/IFCPOSITIVELENGTHMEASURE\(5\.?\),#31\);/);
    replayPropertyMutation(view, sameKind, 'undo', true);

    // Length -> Mass drops #31 (writes $).
    const toMass = view.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCMASSMEASURE');
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCMASSMEASURE\(5\.?\),\$\);/);
    expect(propLine(exportStep(true), 'Width')).toMatch(/IFCMASSMEASURE\(5\.?\),\$\);/);

    // Undo restores #31 (mm).
    replayPropertyMutation(view, toMass, 'undo', true);
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCLENGTHMEASURE\(42\.?\),#31\);/);

    // Explicit IFCINTEGER drops #31 (writes $).
    const toExplicitInt = view.setProperty(WALL, PSET, 'Width', 5, Integer, undefined, false, 'IFCINTEGER');
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCINTEGER\(5\),\$\);/);
    expect(propLine(exportStep(true), 'Width')).toMatch(/IFCINTEGER\(5\),\$\);/);
    replayPropertyMutation(view, toExplicitInt, 'undo', true);

    // Turning a number into text or boolean bypasses patchSourceProperty and drops #31.
    const toLabel = view.setProperty(WALL, PSET, 'Width', 'wide', Label);
    expect(propLine(exportStep(true), 'Width')).toMatch(/IFCLABEL\('wide'\),\$\);/);
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCLABEL\('wide'\),\$\);/);
    replayPropertyMutation(view, toLabel, 'undo', true);

    const toBool = view.setProperty(WALL, PSET, 'Width', true, Bool);
    expect(propLine(exportStep(true), 'Width')).toMatch(/IFCBOOLEAN\(\.T\.\),\$\);/);
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCBOOLEAN\(\.T\.\),\$\);/);
    replayPropertyMutation(view, toBool, 'undo', true);

    // #14668: unit: null on same kind restores the file unit #31.
    view.setProperty(WALL, PSET, 'Width', 1, Real, 'm');
    view.setProperty(WALL, PSET, 'Width', 42, Real, null);
    expect(propLine(exportStep(false), 'Width')).toMatch(/IFCLENGTHMEASURE\(42\.?\),#31\);/);
  });

  it('editedSourceMemberUnits preserves row alignment for repeated names when only one occurrence matches measure kind', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCMASSMEASURE');
    const rec = (id: number, measure: string, unitId: number): IfcEntity => ({
      expressId: id,
      type: 'IFCPROPERTYSINGLEVALUE',
      attributes: ['Width', null, [measure, 10], unitId],
    });
    const units = editedSourceMemberUnits(view, WALL, PSET, [
      { id: 9, name: 'Width', record: rec(9, 'IFCLENGTHMEASURE', 31) },
      { id: 14, name: 'Width', record: rec(14, 'IFCMASSMEASURE', 4) },
    ]);
    expect(units.get('Width')).toEqual([null, 4]);
  });

  it('IFCX export and preserveStep round-trip keep #31 on whole-number edit, drop #31 on kind/text change, and restore on undo', async () => {
    const { store, view } = await openModel();
    const exportIfcxStep = () => {
      const res = new Ifc5Exporter(store, null, view).export({
        onlyKnownProperties: false,
        includeGeometry: false,
        applyMutations: true,
        preserveStep: true,
      });
      const doc = JSON.parse(res.content) as { data: Array<{ path: string; attributes?: Record<string, unknown> }> };
      const widthAttr = doc.data.find((n) => n.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'])
        ?.attributes?.['bsi::ifc::v5a::Pset_Custom::Width'];
      const step = new TextDecoder().decode(exportIfcxToStep(res.content).content);
      return { widthAttr, step };
    };

    const wholeNum = view.setProperty(WALL, PSET, 'Width', 45, Integer);
    const wholeOut = exportIfcxStep();
    expect(wholeOut.widthAttr).toEqual({ type: 'IfcLengthMeasure', value: 0.045, unit: 'm' });
    expect(propLine(wholeOut.step, 'Width')).toMatch(/IFCLENGTHMEASURE\(45\.?\),#31\);/);
    replayPropertyMutation(view, wholeNum, 'undo', true);

    const toMass = view.setProperty(WALL, PSET, 'Width', 5, Real, undefined, false, 'IFCMASSMEASURE');
    const massOut = exportIfcxStep();
    expect(massOut.widthAttr).toEqual({ type: 'IfcMassMeasure', value: 5, unit: 'kg' });
    expect(propLine(massOut.step, 'Width')).toMatch(/IFCMASSMEASURE\(5\.?\),\$\);/);

    replayPropertyMutation(view, toMass, 'undo', true);
    const undoneOut = exportIfcxStep();
    expect(undoneOut.widthAttr).toEqual({ type: 'IfcLengthMeasure', value: 0.042, unit: 'm' });
    expect(propLine(undoneOut.step, 'Width')).toMatch(/IFCLENGTHMEASURE\(42\.?\),#31\);/);

    const toLabel = view.setProperty(WALL, PSET, 'Width', 'wide', Label);
    const labelOut = exportIfcxStep();
    expect(labelOut.widthAttr).toEqual({ type: 'IfcLabel', value: 'wide' });
    expect(propLine(labelOut.step, 'Width')).toMatch(/IFCLABEL\('wide'\),\$\);/);
    replayPropertyMutation(view, toLabel, 'undo', true);
  });

  it('exports renamed length edited with a whole number (Integer) as IFCLENGTHMEASURE(45.),#31 across live, import, restore, undo/redo, and both STEP paths (#14996)', async () => {
    const HASH = 'a'.repeat(64);
    const { store, view } = await openModel();
    const exportStep = (targetView: MutablePropertyView, preserveSource: boolean) =>
      new TextDecoder().decode(new StepExporter(store, targetView).export({ schema: 'IFC4', applyMutations: true, preserveSource }).content);

    view.renameProperty([WALL], { psetName: PSET, propName: 'Width' }, { psetName: PSET, propName: 'R' });
    const whole = view.setProperty(WALL, PSET, 'R', 45, Integer);

    // 1. Live edit: both preserveSource: true and preserveSource: false write IFCLENGTHMEASURE(45.),#31 (never IFCINTEGER(45),#31).
    expect(propLine(exportStep(view, true), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);
    expect(propLine(exportStep(view, false), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // IFCX export also preserves IfcLengthMeasure in SI units (0.045 m).
    const ifcx = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false, includeGeometry: false, applyMutations: true, preserveStep: true });
    const doc = JSON.parse(ifcx.content) as { data: Array<{ attributes?: Record<string, unknown> }> };
    expect(doc.data.find((n) => n.attributes?.['bsi::ifc::v5a::Pset_Custom::R'])?.attributes?.['bsi::ifc::v5a::Pset_Custom::R'])
      .toEqual({ type: 'IfcLengthMeasure', value: 0.045, unit: 'm' });

    // 2. Export + import journal: both STEP paths write IFCLENGTHMEASURE(45.),#31.
    const imported = new MutablePropertyView(store.properties, 'm');
    imported.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    imported.importMutations(view.exportMutations());
    expect(propLine(exportStep(imported, true), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);
    expect(propLine(exportStep(imported, false), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // 3. Saved session snapshot + restore: both STEP paths write IFCLENGTHMEASURE(45.),#31, and undo/redo match.
    const restored = new MutablePropertyView(store.properties, 'm');
    restored.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash: HASH }), { sourceContentHash: HASH });
    expect(propLine(exportStep(restored, true), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);
    expect(propLine(exportStep(restored, false), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // 4. Undo/redo restores 42 mm then 45 mm.
    replayPropertyMutation(view, whole, 'undo', true);
    expect(propLine(exportStep(view, true), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(42\.?\),#31\);/);
    replayPropertyMutation(view, whole, 'redo', true);
    expect(propLine(exportStep(view, false), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCLENGTHMEASURE\(45\.?\),#31\);/);

    // 5. Explicit IFCINTEGER on the renamed property still drops #31 and writes IFCINTEGER(45),$.
    view.setProperty(WALL, PSET, 'R', 45, Integer, undefined, false, 'IFCINTEGER');
    expect(propLine(exportStep(view, true), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCINTEGER\(45\),\$\);/);
    expect(propLine(exportStep(view, false), 'R')).toMatch(/IFCPROPERTYSINGLEVALUE\('R',\$,IFCINTEGER\(45\),\$\);/);
  });

  it('keeps #31 and IFCLENGTHMEASURE when an IFCPROPERTYLISTVALUE of lengths is set to one number (A3, #14996)', async () => {
    const listIfc = MODEL_IFC.replace(
      "#20=IFCPROPERTYSET('2xScRe4drECQ4DMSqUjd6d',$,'Pset_Custom',$,(#21,#23));",
      "#20=IFCPROPERTYSET('2xScRe4drECQ4DMSqUjd6d',$,'Pset_Custom',$,(#21,#23,#24));",
    ).replace(
      "#23=IFCPROPERTYSINGLEVALUE('BlankLength',$,$,#31);",
      "#23=IFCPROPERTYSINGLEVALUE('BlankLength',$,$,#31);\n#24=IFCPROPERTYLISTVALUE('Lengths',$,(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#31);",
    );
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(listIfc).buffer as ArrayBuffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(store.properties, 'm');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));

    view.setProperty(WALL, PSET, 'Lengths', 5, Integer);
    const prop = view.getForEntity(WALL).flatMap((s) => s.properties).find((p) => p.name === 'Lengths');
    expect(prop).toMatchObject({ value: 5, type: Real, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });

    const step = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    expect(propLine(step, 'Lengths')).toMatch(/IFCLENGTHMEASURE\(5\.?\),#31\);/);

    // Turning the list of lengths into text drops #31.
    view.setProperty(WALL, PSET, 'Lengths', 'wide', Label);
    const textStep = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource: true }).content);
    expect(propLine(textStep, 'Lengths')).toMatch(/IFCLABEL\('wide'\),\$\);/);
  });

  // The same cases and results as in rust/export/tests/step_log_property_units_14996.rs.
  async function openTexts() {
    const text = MODEL_IFC.replace('(#21,#23));', '(#21,#23,#24,#25,#26,#27,#28,#29));').replace('#22=IFCRELDEFINES', `#24=IFCPROPERTYLISTVALUE('Lengths',$,(IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(20.)),#31);
#25=IFCPROPERTYSINGLEVALUE('PlainReal',$,IFCREAL(45.),#31);
#26=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCLENGTHMEASURE(9.),IFCLENGTHMEASURE(1.),#31,$);
#27=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('old'),#31);
#28=IFCPROPERTYSINGLEVALUE('Flag',$,IFCBOOLEAN(.T.),#31);
#29=IFCPROPERTYSINGLEVALUE('State',$,IFCLOGICAL(.T.),#31);
#22=IFCRELDEFINES`);
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
    const open = () => {
      const view = new MutablePropertyView(store.properties, 'm');
      view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
      return view;
    };
    /** `NominalValue,Unit` of property `name`, the same on the fast path and from regenerated sets. */
    const written = (view: MutablePropertyView, name: string) => {
      const [fast, regenerated] = [true, false].map((preserveSource) => {
        const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, preserveSource });
        const line = propLine(new TextDecoder().decode(content), name).trimEnd();
        const start = `IFCPROPERTYSINGLEVALUE('${name}',$,`;
        return line.slice(line.indexOf(start) + start.length, -2);
      });
      expect(fast).toBe(regenerated);
      return regenerated;
    };
    return { open, written };
  }

  it('writes no unit of the file beside a value that is no number', async () => {
    const { open, written } = await openTexts();
    const { String: Str, Identifier, Text, Logical } = PropertyValueType;
    for (const name of ['Width', 'PlainReal', 'Lengths', 'Range', 'BlankLength', 'Note', 'Flag', 'State']) {
      for (const [value, type, expected] of [
        ['new', Str, "IFCLABEL('new'),$"],
        ['new', Label, "IFCLABEL('new'),$"],
        ['new', Identifier, "IFCIDENTIFIER('new'),$"],
        ['new', Text, "IFCTEXT('new'),$"],
        [false, Bool, 'IFCBOOLEAN(.F.),$'],
        [false, Logical, 'IFCLOGICAL(.F.),$'],
        [null, Logical, 'IFCLOGICAL(.U.),$'],
      ] as const) {
        const view = open();
        view.setProperty(WALL, PSET, name, value, type);
        expect(written(view, name), `${name}, type ${type}`).toBe(expected);
      }
    }
    // The same when the edit states the type the file has.
    const typed = open();
    typed.setProperty(WALL, PSET, 'Note', 'new', Str, undefined, false, 'IFCLABEL');
    expect(written(typed, 'Note')).toBe("IFCLABEL('new'),$");
  });

  it('fills an empty value: a number is in its unit, text has none, also after an earlier edit with a unit', async () => {
    const { open, written } = await openTexts();
    const view = open();
    view.setProperty(WALL, PSET, 'BlankLength', 4.5, Real);
    expect(written(view, 'BlankLength')).toBe('IFCREAL(4.5),#31');
    view.setProperty(WALL, PSET, 'BlankLength', 'none', Label);
    expect(written(view, 'BlankLength')).toBe("IFCLABEL('none'),$");
    for (const name of ['Width', 'BlankLength']) {
      view.setProperty(WALL, PSET, name, 5, Real, 'METRE', false, 'IFCLENGTHMEASURE');
      expect(written(view, name)).toBe('IFCLENGTHMEASURE(5.),#3');
      view.setProperty(WALL, PSET, name, 'none', Label);
      expect(written(view, name)).toBe("IFCLABEL('none'),$");
    }
  });

  it('keeps the unit of a cleared value, of a text that is only renamed, and a unit the edit names beside text', async () => {
    const { open, written } = await openTexts();
    const view = open();
    view.setProperty(WALL, PSET, 'Width', null, Real);
    expect(written(view, 'Width')).toBe('$,#31');
    view.setProperty(WALL, PSET, 'BlankLength', null, PropertyValueType.String);
    expect(written(view, 'BlankLength')).toBe('$,#31');
    view.setProperty(WALL, PSET, 'Note', 'new', Label, 'METRE');
    expect(written(view, 'Note')).toBe("IFCLABEL('new'),#3");

    const renamed = open();
    renamed.renameProperty([WALL], { psetName: PSET, propName: 'Note' }, { psetName: PSET, propName: 'R' });
    expect(written(renamed, 'R')).toBe("IFCLABEL('old'),#31");
    renamed.setProperty(WALL, PSET, 'R', 'new', Label);
    expect(written(renamed, 'R')).toBe("IFCLABEL('new'),$");
  });

  it('writes a cleared property with the unit of the file, unless the edit names another kind of measure', async () => {
    const { open, written } = await openTexts();
    const { String: Str, Identifier, Text } = PropertyValueType;
    for (const name of ['Width', 'PlainReal', 'Lengths', 'Range', 'BlankLength', 'Note', 'Flag', 'State']) {
      for (const type of [Str, Label, Identifier, Text, Real, Integer]) {
        const view = open();
        view.setProperty(WALL, PSET, name, null, type);
        expect(written(view, name), `${name}, type ${type}`).toBe('$,#31');
      }
    }
    for (const [name, type, dataType, expected] of [
      ['Width', Str, 'IFCLABEL', '$,#31'],
      ['Width', Str, 'IFCPOSITIVELENGTHMEASURE', '$,#31'],
      ['BlankLength', Str, 'IFCLENGTHMEASURE', '$,#31'],
      ['Width', Real, 'IFCMASSMEASURE', '$,$'],
      ['Width', Str, 'IFCMASSMEASURE', '$,$'],
    ] as const) {
      const view = open();
      view.setProperty(WALL, PSET, name, null, type, undefined, false, dataType);
      expect(written(view, name), `${name} as ${dataType}`).toBe(expected);
    }
  });

  it('mutations measure-kind table agrees with parser measureUnit for every typed measure token', () => {
    // Most measures are named like their unit type; the others are listed. `measureUnit` says which exist.
    const allTokens = [
      ...measureUnitTypes().map((unitType) => `IFC${unitType.replace(/UNIT$/, 'MEASURE')}`),
      'IFCPOSITIVELENGTHMEASURE', 'IFCNONNEGATIVELENGTHMEASURE', 'IFCPOSITIVEPLANEANGLEMEASURE',
      'IFCTHERMALCONDUCTIVITYMEASURE', 'IFCSECTIONALAREAINTEGRALMEASURE',
    ];

    // Group every typed token by parser's canonical unitType, then verify same-family keeps unit and cross-family drops it.
    const byUnitType = new Map<string, string[]>();
    for (const token of allTokens) {
      const info = measureUnit(token);
      if (info?.kind !== 'typed') continue;
      const list = byUnitType.get(info.unitType);
      if (list) list.push(token);
      else byUnitType.set(info.unitType, [token]);
    }
    expect(Array.from(byUnitType.keys()).sort()).toEqual(measureUnitTypes().sort());

    for (const [unitType, tokens] of byUnitType) {
      const differentMeasure = unitType === 'MASSUNIT' ? 'IFCLENGTHMEASURE' : 'IFCMASSMEASURE';
      for (const baseMeasure of tokens) {
        const view = new MutablePropertyView(null, 'm');
        view.setOnDemandExtractor(() => [{
          name: PSET,
          globalId: 'g',
          properties: [{ name: 'M', type: Real, value: 10, unit: 'u', dataType: baseMeasure }],
        }]);
        for (const sameMeasure of tokens) {
          view.setProperty(1, PSET, 'M', 20, Real, undefined, false, sameMeasure);
          expect(view.getForEntity(1)[0].properties[0].unit, `${baseMeasure} -> ${sameMeasure}`).toBe('u');
        }
        view.setProperty(1, PSET, 'M', 30, Real, undefined, false, differentMeasure);
        expect(view.getForEntity(1)[0].properties[0].unit, `${baseMeasure} -> ${differentMeasure}`).toBeUndefined();
      }
    }
  });
});
