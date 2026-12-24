/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A property that holds whole numbers only is written rounded, and the export
 * says which values it changed (#14819).
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const WALL = 10;
const WALL_TYPE = 11;

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('a.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,$);
#11=IFCWALLTYPE('0000000000000000000011',$,'Type',$,$,(#30),$,$,$,.STANDARD.);
#20=IFCPROPERTYSET('0000000000000000000020',$,'Pset_A',$,(#21,#22,#23));
#21=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(4),$);
#22=IFCPROPERTYSINGLEVALUE('Pieces',$,IFCCOUNTMEASURE(4.),$);
#23=IFCPROPERTYSINGLEVALUE('Serial',$,IFCINTEGER(1234567890123456789),$);
#24=IFCRELDEFINESBYPROPERTIES('0000000000000000000024',$,$,$,(#10),#20);
#30=IFCPROPERTYSET('0000000000000000000030',$,'Pset_T',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(4),$);
ENDSEC;
END-ISO-10303-21;
`;

async function open(source = SOURCE): Promise<{ store: IfcDataStore; view: MutablePropertyView }> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
  return { store, view };
}

const text = (content: Uint8Array) => new TextDecoder().decode(content);

/** Export one integer property set on the wall: its written value and the warnings. */
async function exportInteger(value: unknown, name = 'New') {
  const { store, view } = await open();
  view.setProperty(WALL, 'Pset_A', name, value as number, PropertyValueType.Integer);
  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
  const written = new RegExp(`IFCPROPERTYSINGLEVALUE\\('${name}',\\$,(.*),\\$\\);`).exec(text(content))?.[1];
  return { written, warnings: stats.warnings };
}

describe('whole-number properties changed by a STEP export (#14819)', () => {
  // Halves go up, towards positive infinity, so a negative half gets closer to zero.
  it.each([
    [2.5, '3'],
    [2.4, '2'],
    [-2.5, '-2'],
    [-3.5, '-3'],
    [-2.6, '-3'],
    [0.5, '1'],
    [-0.5, '0'],
    [0.49999999999999994, '0'],
    [2251799813685248.5, '2251799813685249'],
    [-2251799813685248.5, '-2251799813685248'],
  ])('writes %s as %s and names the element and the property', async (value, digits) => {
    const { written, warnings } = await exportInteger(value);

    expect(written).toBe(`IFCINTEGER(${digits})`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('#10');
    expect(warnings[0]).toContain('0000000000000000000010');
    expect(warnings[0]).toContain('Pset_A');
    expect(warnings[0]).toContain('New');
    expect(warnings[0]).toContain(`${value} was written as ${digits}`);
  });

  // The number decides, not its spelling: these all state the number that is written.
  it.each([3, -3, 0, -0, 2 ** 53, 1e20, '5', '5.0', '+5', '5e0', '005', '50e-1', ' 5 ', '-0', '1e20',
    '9007199254740992.0', '1234567890123456789', '0x10', '0x20000000000000', null])(
    'lists nothing for %s, which the file holds as given',
    async (value) => {
      expect((await exportInteger(value)).warnings).toEqual([]);
    },
  );

  it('lists text that is written as another number', async () => {
    const fraction = await exportInteger('2.5');
    expect(fraction.written).toBe('IFCINTEGER(3)');
    expect(fraction.warnings).toEqual([expect.stringContaining('"2.5" was written as 3')]);

    // Too many digits for a number: the last ones are lost with the fraction.
    const long = await exportInteger('9007199254740993.5');
    expect(long.warnings).toEqual([expect.stringContaining('"9007199254740993.5" was written as ')]);
  });

  // A double cannot tell these from the number that is written; their text can.
  it.each([
    ['1.00000000000000001', '1'],
    ['1e-400', '0'],
    ['9007199254740993.0', '9007199254740992'],
    ['0x20000000000001', '9007199254740992'],
  ])('lists the text %j, written as %s', async (value, digits) => {
    const { written, warnings } = await exportInteger(value);

    expect(written).toBe(`IFCINTEGER(${digits})`);
    expect(warnings).toEqual([expect.stringContaining(`${JSON.stringify(value)} was written as ${digits}`)]);
  });

  it.each([1e21, -1e21, 1.5e300, Number.POSITIVE_INFINITY, Number.NaN, 'about 3', '', '  '])(
    'lists %s, for which no value is written',
    async (value) => {
      const { written, warnings } = await exportInteger(value);

      expect(written).toBe('$');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('without a value');
      expect(warnings[0]).toContain('#10');
    },
  );

  it('names blank text in an Integer property and says nothing for a blank Real (#14650)', async () => {
    for (const blank of ['', '  ', '\t\n', '\uFEFF']) {
      const integer = await exportInteger(blank);
      expect(integer.written).toBe('$');
      expect(integer.warnings).toEqual([
        `Property 'New' in 'Pset_A' of #10 (0000000000000000000010): ${JSON.stringify(blank)} cannot be written as a whole number, so the property was written without a value.`,
      ]);

      const { store, view } = await open();
      view.setProperty(WALL, 'Pset_A', 'Length', blank, PropertyValueType.Real);
      const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
      expect(text(content)).toContain("IFCPROPERTYSINGLEVALUE('Length',$,$,$);");
      expect(stats.warnings).toEqual([]);
    }
  });

  it('keeps the fraction of a type that allows one, and lists nothing', async () => {
    const { written, warnings } = await exportInteger(2.5, 'Pieces');

    expect(written).toBe('IFCCOUNTMEASURE(2.5)');
    expect(warnings).toEqual([]);
  });

  it('lists every changed value, one line each, and leaves the others alone', async () => {
    const { store, view } = await open();
    view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);
    view.setProperty(WALL, 'Pset_B', 'Rows', 7.25, PropertyValueType.Integer);
    view.setProperty(WALL, 'Pset_B', 'Fine', 7, PropertyValueType.Integer);
    view.setProperty(WALL, 'Pset_B', 'Length', 7.25, PropertyValueType.Real);
    view.setProperty(WALL_TYPE, 'Pset_T', 'Layers', 1.5, PropertyValueType.Integer);

    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });

    expect(stats.warnings).toHaveLength(3);
    const line = (...parts: string[]) => stats.warnings.filter((w) => parts.every((part) => w.includes(part)));
    expect(line('#10', 'Pset_A', 'Layers', '2.5 was written as 3')).toHaveLength(1);
    expect(line('#10', 'Pset_B', 'Rows', '7.25 was written as 7')).toHaveLength(1);
    expect(line('#11', 'Pset_T', 'Layers', '1.5 was written as 2')).toHaveLength(1);
    expect(text(content)).toContain("IFCPROPERTYSINGLEVALUE('Serial',$,IFCINTEGER(1234567890123456789),$)");
  });

  it('lists the change when the source file is kept and only the value is replaced', async () => {
    const { store, view } = await open();
    view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);

    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', preserveSource: true });

    // The record keeps its number: this is the byte-preserving save, not the full export.
    expect(text(content)).toContain("#21=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(3),$);");
    expect(stats.warnings).toEqual([expect.stringContaining('2.5 was written as 3')]);
    expect(stats.warnings[0]).toContain('#10');
    expect(stats.warnings[0]).toContain('Layers');
  });

  it('lists the change in an export of the changes only', async () => {
    const { store, view } = await open();
    view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);

    const { stats } = new StepExporter(store, view).export({ schema: 'IFC4', deltaOnly: true });

    expect(stats.warnings.filter((w) => w.includes('2.5 was written as 3'))).toHaveLength(1);
  });

  it('lists nothing for an element that is not in the export', async () => {
    const { store, view } = await open();
    view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);

    const { content, stats } = new StepExporter(store, view).export({
      schema: 'IFC4', visibleOnly: true, hiddenEntityIds: new Set([WALL]),
    });

    expect(text(content)).not.toContain('IFCWALL(');
    expect(stats.warnings.filter((w) => w.includes('was written as'))).toEqual([]);
    expect(stats.changedValues).toEqual([]);
  });

  it('gives each change on its own, with the id of its element', async () => {
    const { store, view } = await open();
    view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);

    const { stats } = new StepExporter(store, view).export({ schema: 'IFC4' });

    expect(stats.changedValues).toEqual([
      { entityId: WALL, recordId: expect.any(Number), attribute: 'NominalValue', written: '3', message: stats.warnings[0] },
    ]);
  });

  it('lists the change of each model in a merged export, with the model it is in', async () => {
    const first = await open();
    const second = await open();
    second.view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);

    const { stats } = await new MergedExporter([
      { id: 'a', name: 'First', dataStore: first.store, mutationView: first.view },
      { id: 'b', name: 'Second', dataStore: second.store, mutationView: second.view },
    ]).exportAsync({ schema: 'IFC4' });

    const changed = stats.warnings.filter((w) => w.includes('2.5 was written as 3'));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatch(/^Second: /);
  });
  it.each(['IFC4', 'IFC4X3'] as const)('leaves out the hidden elements of a merged %s export', async (schema) => {
    const [first, second] = [await open(), await open()];
    for (const { view } of [first, second]) view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);

    const { stats } = await new MergedExporter([
      { id: 'a', name: 'First', dataStore: first.store, mutationView: first.view },
      { id: 'b', name: 'Second', dataStore: second.store, mutationView: second.view },
    ]).exportAsync({ schema, visibleOnly: true, hiddenEntityIdsByModel: new Map([['a', new Set([WALL])]]) });

    const changed = stats.warnings.filter((w) => w.includes('2.5 was written as 3'));
    expect(changed).toEqual([expect.stringMatching(/^Second: /)]);
  });
  it('leaves out the hidden elements of a model that is converted before the merge', async () => {
    // Georeference edits convert an IFC2X3 model while its edits are applied.
    const ifc2x3 = SOURCE.replace("(('IFC4'))", "(('IFC2X3'))")
      .replace("$,$,$,$,#2);", "$,$,$,(#4),#2);\n#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);\n#5=IFCAXIS2PLACEMENT3D(#6,$,$);\n#6=IFCCARTESIANPOINT((0.,0.,0.));");
    const merge = async (hidden: number[]) => {
      const { store, view } = await open(ifc2x3);
      view.setProperty(WALL, 'Pset_A', 'Layers', 2.5, PropertyValueType.Integer);
      const other = await open();
      const { content, stats } = await new MergedExporter([
        { id: 'a', name: 'First', dataStore: store, mutationView: view, georefMutations: {
          projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' },
          mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 500, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
        } },
        { id: 'b', name: 'Second', dataStore: other.store },
      ]).exportAsync({ schema: 'IFC4', visibleOnly: true, hiddenEntityIdsByModel: new Map([['a', new Set(hidden)]]) });
      expect(text(content)).toContain('IFCMAPCONVERSION');
      return stats.warnings.filter((w) => w.includes('was written as'));
    };

    expect(await merge([])).toEqual([expect.stringMatching(/^First: Property 'Layers'/)]);
    expect(await merge([WALL])).toEqual([]);
  });
});
