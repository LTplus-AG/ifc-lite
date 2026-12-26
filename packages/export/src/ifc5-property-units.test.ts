/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14990: an IFCX export wrote property values in the units of the source file, without a unit. */

import { describe, expect, it } from 'vitest';
import { IFC_ENTITY_NAMES, PropertyTableBuilder, PropertyValueType, StringTable } from '@ifc-lite/data';
import { replayPropertyMutation } from '@ifc-lite/mutations';
import { measureUnit } from '@ifc-lite/parser';
import { MM, SET, exported, model, readIfcx, reread, single, viewOf } from './__fixtures__/ifcx-property-model.js';

describe('units of properties in an IFCX file (#14990)', () => {
  it('3000 mm in a STEP file are 3 m after export and import, and after a second export', async () => {
    const first = exported(await model([['Reach', single('IFCLENGTHMEASURE(3000.)')], ['Length', single('IFCPOSITIVELENGTHMEASURE(2700.1)')]]));
    expect(first.typed('Reach')).toEqual({ type: 'IfcLengthMeasure', value: 3, unit: 'm' });
    expect(first.typed('Length')).toEqual({ type: 'IfcPositiveLengthMeasure', value: 2.7001, unit: 'm' });
    expect(first.flat('Length')).toBe(2.7001);
    expect(first.leftOut).toEqual([]);

    // The size of the unit comes back too: without it, `m` would count as a unit that cannot be read.
    expect((await reread(first.content)).get('Reach')).toMatchObject({ value: 3, unit: 'm', unitSiScale: 1, dataType: 'IFCLENGTHMEASURE' });
    const second = exported(await readIfcx(first.content));
    expect(second.typed('Reach')).toEqual(first.typed('Reach'));
    expect(second.typed('Length')).toEqual(first.typed('Length'));
  });

  it('by default the official names hold SI values too', async () => {
    const { flat, leftOut } = exported(await model([['Height', single('IFCLENGTHMEASURE(3000.)')], ['IsExternal', single('IFCBOOLEAN(.T.)')]]), { onlyKnownProperties: true });
    expect([flat('Height'), flat('IsExternal'), leftOut]).toEqual([3, true, []]);
  });

  it('an area or volume unit the file leaves out follows the length unit', async () => {
    const { typed, leftOut } = exported(await model([['A', single('IFCAREAMEASURE(2500000.)')], ['V', single('IFCVOLUMEMEASURE(1500000000.)')]]));
    expect(typed('A')).toEqual({ type: 'IfcAreaMeasure', value: 2.5, unit: 'm²' });
    expect(typed('V')).toEqual({ type: 'IfcVolumeMeasure', value: 1.5, unit: 'm³' });
    expect(leftOut).toEqual([]);
  });

  it('a unit of its own counts before the one of the project', async () => {
    const { typed } = exported(await model([['Gap', single('IFCLENGTHMEASURE(57.)', '#6')], ['Plain', single('IFCREAL(57.)', '#6')]], MM, '#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);'));
    expect(typed('Gap')).toEqual({ type: 'IfcLengthMeasure', value: 0.57, unit: 'm' });
    // A plain number says no kind, so its unit stays next to it.
    expect(typed('Plain')).toEqual({ type: 'IfcReal', value: 57, unit: 'cm' });
  });

  it('a unit that cannot be read: the property is left out and named, and the others are written', async () => {
    const unreadable = "#90=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ell');";
    const { typed, stats, leftOut } = exported(await model(
      [['Reach', single('IFCLENGTHMEASURE(3000.)')], ['A', single('IFCAREAMEASURE(7.)')], ['Own', single('IFCLENGTHMEASURE(4.)', '#7')], ['Mark', single("IFCLABEL('x')")]],
      unreadable, "#7=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'span');"));
    expect(stats.propertiesLeftOut[0]).toEqual({ entityId: 20, setName: SET, propertyName: 'Reach', reason: 'unknown-unit' });
    expect(leftOut).toEqual([['Reach', 'unknown-unit'], ['A', 'unknown-unit'], ['Own', 'unknown-unit']]);
    expect(typed('Reach')).toBeUndefined();
    expect(typed('Mark')).toEqual({ type: 'IfcText', value: 'x' });
  });

  it('temperatures: °C and °F become kelvin with their zero point, and °F without one keeps its unit', async () => {
    const temperature = (id: number, type: string, more = ''): string => `#${id}=${type}(#80,.THERMODYNAMICTEMPERATUREUNIT.,'DEGREE FAHRENHEIT',#81${more});`;
    const { typed, leftOut } = exported(await model(
      [['Project', single('IFCTHERMODYNAMICTEMPERATUREMEASURE(20.)')], ['Offset', single('IFCTHERMODYNAMICTEMPERATUREMEASURE(68.)', '#82')], ['NoOffset', single('IFCTHERMODYNAMICTEMPERATUREMEASURE(68.)', '#83')]],
      '#90=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);',
      `#80=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);\n#84=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);\n#81=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.5555555555555556),#84);\n${temperature(82, 'IFCCONVERSIONBASEDUNITWITHOFFSET', ',-459.67')}\n${temperature(83, 'IFCCONVERSIONBASEDUNIT')}`));
    expect(typed('Project')).toEqual({ type: 'IfcThermodynamicTemperatureMeasure', value: 293.15, unit: 'K' });
    expect((typed('Offset') as { value: number }).value).toBeCloseTo(293.15, 9);
    expect(typed('NoOffset')).toMatchObject({ value: 68, unit: expect.stringContaining('F') });
    expect(leftOut).toEqual([]);
  });

  it('a range under an official name is converted too, and only one of the right kind goes there', async () => {
    const range = (type: string): string => `IFCPROPERTYBOUNDEDVALUE(${type}(2000.),${type}(500.),$,${type}(1500.))`;
    const store = await model([['Height', range('IFCLENGTHMEASURE')], ['Width', range('IFCAREAMEASURE')], ['Depth', range('IFCREAL')],
      ['NumberOfStoreys', 'IFCPROPERTYBOUNDEDVALUE(IFCINTEGER(5),IFCINTEGER(1),$,IFCINTEGER(3))']]);
    for (const view of [undefined, viewOf(store)]) {
      const { flat, leftOut } = exported(store, { onlyKnownProperties: true }, view);
      expect([flat('Height'), flat('NumberOfStoreys')]).toEqual(['1.5 [0.5 – 2]', '3 [1 – 5]']);
      expect(leftOut).toEqual([['Width', 'other-meaning'], ['Depth', 'other-meaning']]);
    }
  });

  it('lists and ranges are converted number by number; a table is left out and named', async () => {
    const values = 'IFCLENGTHMEASURE(1000.),IFCLENGTHMEASURE(2500.)';
    const properties = [
      ['List', `IFCPROPERTYLISTVALUE((${values}),$)`],
      ['Range', 'IFCPROPERTYBOUNDEDVALUE(IFCLENGTHMEASURE(2000.),IFCLENGTHMEASURE(500.),$,IFCLENGTHMEASURE(1500.))'],
      ['Upper', 'IFCPROPERTYBOUNDEDVALUE(IFCLENGTHMEASURE(2000.),$,$,$)'],
      ['Steps', 'IFCPROPERTYLISTVALUE((IFCINTEGER(1),IFCINTEGER(2)),$)'],
      ['Mixed', 'IFCPROPERTYLISTVALUE((IFCLENGTHMEASURE(1000.),IFCAREAMEASURE(5.)),$)'],
      ['Curve', `IFCPROPERTYTABLEVALUE((${values}),(${values}),$,$,$,$)`],
    ] as const;
    const store = await model(properties);
    // The app always exports through a view, which passes on less of a list than the parser does.
    for (const view of [undefined, viewOf(store)]) {
      const { typed, leftOut } = exported(store, {}, view);
      expect(typed('List')).toEqual({ type: 'IfcText', value: '1, 2.5', unit: 'm' });
      expect(typed('Range')).toEqual({ type: 'IfcText', value: '1.5 [0.5 – 2]', unit: 'm' });
      expect(typed('Upper')).toEqual({ type: 'IfcLengthMeasure', value: 2, unit: 'm' });
      expect(typed('Steps')).toEqual({ type: 'IfcText', value: '1, 2' });
      expect(leftOut).toEqual([['Mixed', 'not-writable'], ['Curve', 'not-writable']]);
    }
  });

  it('a group of properties is left out only if it holds numbers that are not in SI units', async () => {
    const store = await model([['Frame', "IFCCOMPLEXPROPERTY('u',(#60))"], ['Marks', "IFCCOMPLEXPROPERTY('u',(#61))"]], MM,
      "#60=IFCPROPERTYSINGLEVALUE('Depth',$,IFCLENGTHMEASURE(70.),$);\n#61=IFCPROPERTYSINGLEVALUE('Count',$,IFCINTEGER(4),$);");
    for (const view of [undefined, viewOf(store)]) {
      const { typed, leftOut } = exported(store, {}, view);
      expect(leftOut).toEqual([['Frame', 'not-writable']]);
      expect((typed('Marks') as { value: string }).value).toContain('4');
    }
  });

  it('an edited value is in the unit of the file, or in the one the edit names', async () => {
    const store = await model([['Reach', single('IFCLENGTHMEASURE(3000.)')], ['Height', single('IFCLENGTHMEASURE(1.)')]]);
    const view = viewOf(store);
    view.setProperty(20, SET, 'Reach', 4500, PropertyValueType.Real);
    view.setProperty(20, SET, 'Height', 12, PropertyValueType.Real, 'ft');
    const all = exported(store, {}, view);
    expect(all.typed('Reach')).toEqual({ type: 'IfcLengthMeasure', value: 4.5, unit: 'm' });
    expect(all.typed('Height')).toEqual({ type: 'IfcLengthMeasure', value: 12, unit: 'ft' });
    // Readers would take the plain number under the official name as 12 m.
    expect(all.flat('Height')).toBeUndefined();
    expect(exported(store, { onlyKnownProperties: true }, view).leftOut).toEqual([['Height', 'other-meaning']]);
    expect(exported(store, { applyMutations: false }, view).typed('Reach')).toMatchObject({ value: 3 });
  });

  it('an area called Length does not go out under the official name', async () => {
    const store = await model([['Length', single('IFCAREAMEASURE(5000000.)')]]);
    expect(exported(store).typed('Length')).toEqual({ type: 'IfcAreaMeasure', value: 5, unit: 'm²' });
    expect(exported(store).flat('Length')).toBeUndefined();
    expect(exported(store, { onlyKnownProperties: true }).leftOut).toEqual([['Length', 'other-meaning']]);
  });

  it('a value too large in SI units is named, not written as null', async () => {
    const { typed, leftOut } = exported(await model([['Far', single('IFCLENGTHMEASURE(1.E308)')]], '#90=IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);'));
    expect([typed('Far'), leftOut]).toEqual([undefined, [['Far', 'not-writable']]]);
  });

  it('an IFCX source file is passed on with its types and units', async () => {
    const node = (attributes: Record<string, unknown>): string => JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' }, imports: [], schemas: {},
      data: [{ path: 'wall', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': 'wall', ...attributes } }],
    });
    const source = {
      [`bsi::ifc::v5a::${SET}::Gap`]: { type: 'IfcLengthMeasure', value: 57.5, unit: 'mm' },
      [`bsi::ifc::v5a::${SET}::Bare`]: { type: 'IfcLengthMeasure', value: 3000.5 },
      [`bsi::ifc::v5a::${SET}::Mark`]: { type: 'IfcText', value: 'x' },
    };
    const { wall, leftOut } = exported(await readIfcx(node(source)));
    expect(wall).toMatchObject(source);
    expect(leftOut).toEqual([]);
  });

  it('a unit read from an IFCX file has the size 1 only for a measure that is in this unit (#14990)', () => {
    const measures = Object.keys(IFC_ENTITY_NAMES).flatMap((type) => {
      const measure = measureUnit(type);
      return measure?.kind === 'typed' ? [[type, measure.defaultSymbol] as const] : [];
    });
    const sizeOf = (unitSymbol: string, dataType?: string): number | undefined => {
      const builder = new PropertyTableBuilder(new StringTable());
      builder.add({ entityId: 1, psetName: 'P', psetGlobalId: '', propName: 'x', propType: PropertyValueType.Real, value: 1, unitSymbol, ...(dataType ? { dataType } : {}) });
      return builder.build().getForEntity(1)[0].properties[0].unitSiScale;
    };
    expect(measures.length).toBeGreaterThan(60);
    const symbols = [...new Set(measures.map(([, symbol]) => symbol)), 'mm', 'ft', '°C', 'CHF'];
    const wrong = measures.flatMap(([type, own]) => symbols.filter((symbol) => (sizeOf(symbol, type) === 1) !== (symbol === own)).map((symbol) => `${type} in ${symbol}`));
    expect(wrong).toEqual([]);
    expect([sizeOf('m'), sizeOf('m', 'IFCREAL'), sizeOf('s', 'IFCLENGTHMEASURE')]).toEqual([undefined, undefined, undefined]);
  });

  it('a replayed renamed property keeps its source scale and project unit in IFCX after out-of-order redos (#14989)', async () => {
    // Point 1: Gap with own unit mm (unitSiScale 0.001) in a metre project, renamed to official name Width.
    const ownStore = await model(
      [['Gap', single('IFCLENGTHMEASURE(20.)', '#6')]],
      '#90=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    );
    const ownView = viewOf(ownStore);
    ownView.renameProperty([20], { psetName: SET, propName: 'Gap' }, { psetName: SET, propName: 'Width' });
    const deletion = ownView.deleteProperty(20, SET, 'Width')!;
    replayPropertyMutation(ownView, deletion, 'undo', true);
    const edit = ownView.setProperty(20, SET, 'Width', 5, PropertyValueType.Real);
    replayPropertyMutation(ownView, deletion, 'redo', true);
    replayPropertyMutation(ownView, edit, 'redo', true);

    const ownReplayed = viewOf(ownStore);
    ownReplayed.importMutations(ownView.exportMutations());
    for (const view of [ownView, ownReplayed]) {
      const out = exported(ownStore, {}, view);
      expect(out.flat('Width')).toBe(0.005);
      expect(out.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 0.005, unit: 'm' });
      expect(out.leftOut).toEqual([]);
    }
    ownReplayed.setProperty(20, SET, 'Width', 6, PropertyValueType.Real);
    const afterSix = exported(ownStore, {}, ownReplayed);
    expect(afterSix.flat('Width')).toBe(0.006);
    expect(afterSix.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 0.006, unit: 'm' });
    expect(afterSix.leftOut).toEqual([]);

    // Point 2: Gap in project millimetres (no unit of its own) renamed to Width, edited to METRE, undone, edited to 5, redone in order.
    const projStore = await model([['Gap', single('IFCLENGTHMEASURE(20.)')]], MM);
    const projView = viewOf(projStore);
    projView.renameProperty([20], { psetName: SET, propName: 'Gap' }, { psetName: SET, propName: 'Width' });
    const metre = projView.setProperty(20, SET, 'Width', 1, PropertyValueType.Real, 'METRE');
    replayPropertyMutation(projView, metre, 'undo', true);
    const fileEdit = projView.setProperty(20, SET, 'Width', 5, PropertyValueType.Real);
    replayPropertyMutation(projView, metre, 'redo', true);
    replayPropertyMutation(projView, fileEdit, 'redo', true);

    const projReplayed = viewOf(projStore);
    projReplayed.importMutations(projView.exportMutations());
    for (const view of [projView, projReplayed]) {
      const out = exported(projStore, {}, view);
      expect(out.flat('Width')).toBe(0.005);
      expect(out.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 0.005, unit: 'm' });
      expect(out.leftOut).toEqual([]);
    }

    // Intervening named-unit edit between deletion and file-unit edit ([rename, D, M, F]): IFCX still writes 0.005 m then 0.006 m.
    const dmfView = viewOf(ownStore);
    dmfView.renameProperty([20], { psetName: SET, propName: 'Gap' }, { psetName: SET, propName: 'Width' });
    const dmfDel = dmfView.deleteProperty(20, SET, 'Width')!;
    replayPropertyMutation(dmfView, dmfDel, 'undo', true);
    const dmfMetre = dmfView.setProperty(20, SET, 'Width', 1, PropertyValueType.Real, 'METRE');
    replayPropertyMutation(dmfView, dmfMetre, 'undo', true);
    const dmfFile = dmfView.setProperty(20, SET, 'Width', 5, PropertyValueType.Real);
    replayPropertyMutation(dmfView, dmfDel, 'redo', true);
    replayPropertyMutation(dmfView, dmfMetre, 'redo', true);
    replayPropertyMutation(dmfView, dmfFile, 'redo', true);

    const dmfReplayed = viewOf(ownStore);
    dmfReplayed.importMutations(dmfView.exportMutations());
    for (const view of [dmfView, dmfReplayed]) {
      const out = exported(ownStore, {}, view);
      expect(out.flat('Width')).toBe(0.005);
      expect(out.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 0.005, unit: 'm' });
      expect(out.leftOut).toEqual([]);
    }
    dmfReplayed.setProperty(20, SET, 'Width', 6, PropertyValueType.Real);
    const dmfSix = exported(ownStore, {}, dmfReplayed);
    expect(dmfSix.flat('Width')).toBe(0.006);
    expect(dmfSix.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 0.006, unit: 'm' });
    expect(dmfSix.leftOut).toEqual([]);

    // Case (a): explicit 'mm' authored after undoing METRE keeps scale 0.001 on replay after METRE -> IFCX writes 0.005 m then 0.006 m.
    const explicitMmView = viewOf(ownStore);
    explicitMmView.renameProperty([20], { psetName: SET, propName: 'Gap' }, { psetName: SET, propName: 'Width' });
    const emDel = explicitMmView.deleteProperty(20, SET, 'Width')!;
    replayPropertyMutation(explicitMmView, emDel, 'undo', true);
    const emMetre = explicitMmView.setProperty(20, SET, 'Width', 1, PropertyValueType.Real, 'METRE');
    replayPropertyMutation(explicitMmView, emMetre, 'undo', true);
    const emFile = explicitMmView.setProperty(20, SET, 'Width', 5, PropertyValueType.Real, 'mm');
    replayPropertyMutation(explicitMmView, emDel, 'redo', true);
    replayPropertyMutation(explicitMmView, emMetre, 'redo', true);
    replayPropertyMutation(explicitMmView, emFile, 'redo', true);

    const emReplayed = viewOf(ownStore);
    emReplayed.importMutations(explicitMmView.exportMutations());
    for (const view of [explicitMmView, emReplayed]) {
      const out = exported(ownStore, {}, view);
      expect(out.flat('Width')).toBe(0.005);
      expect(out.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 0.005, unit: 'm' });
      expect(out.leftOut).toEqual([]);
    }
    emReplayed.setProperty(20, SET, 'Width', 6, PropertyValueType.Real);
    const emSix = exported(ownStore, {}, emReplayed);
    expect(emSix.flat('Width')).toBe(0.006);
    expect(emSix.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 0.006, unit: 'm' });
    expect(emSix.leftOut).toEqual([]);

    // Must-fix 1: renaming a file table property and editing it to a scalar with explicit 'mm' does not revive structure:'table' on import.
    const tableStore = await model([['Gap', 'IFCPROPERTYTABLEVALUE((IFCLENGTHMEASURE(1000.)),(IFCLENGTHMEASURE(2000.)),$,$,$,$)']], MM);
    const tableView = viewOf(tableStore);
    tableView.renameProperty([20], { psetName: SET, propName: 'Gap' }, { psetName: SET, propName: 'Width' });
    tableView.setProperty(20, SET, 'Width', 5, PropertyValueType.Real, 'mm', false, 'IFCLENGTHMEASURE');
    const tableReplayed = viewOf(tableStore);
    tableReplayed.importMutations(tableView.exportMutations());
    for (const view of [tableView, tableReplayed]) {
      const out = exported(tableStore, {}, view);
      expect(out.typed('Width')).toEqual({ type: 'IfcLengthMeasure', value: 5, unit: 'mm' });
      expect(out.leftOut).toEqual([]);
    }
  });
});
