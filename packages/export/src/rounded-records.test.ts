/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A whole number written for an edited attribute of a record: a positional edit,
 * a named edit, or an attribute of a created record. It follows the same rule as
 * an edited property: rounded, and listed (#14819).
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter, type StepExportOptions } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';
import { applySourceLineMutations } from './step-attribute-mutations.js';

const [WALL, LAYERS, SHARED, LIST, HISTORY] = [10, 21, 41, 50, 60];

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
#12=IFCWALL('0000000000000000000012',$,'Other',$,$,$,$,$,$);
#13=IFCWALL('0000000000000000000013',$,'Third',$,$,$,$,$,$);
#20=IFCPROPERTYSET('0000000000000000000020',$,'Pset_A',$,(#21,#22));
#21=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(4),$);
#22=IFCPROPERTYSINGLEVALUE('Rows',$,IFCINTEGER(4),$);
#24=IFCRELDEFINESBYPROPERTIES('0000000000000000000024',$,$,$,(#10),#20);
#30=IFCPROPERTYSET('0000000000000000000030',$,'Pset_T',$,(#31));
#31=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(4),$);
#40=IFCPROPERTYSET('0000000000000000000040',$,'Pset_S',$,(#41,#50));
#41=IFCPROPERTYSINGLEVALUE('Shared',$,IFCINTEGER(4),$);
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000042',$,$,$,(#12,#13),#40);
#50=IFCPROPERTYLISTVALUE('Steps',$,(IFCINTEGER(1),IFCINTEGER(2)),$);
#60=IFCOWNERHISTORY(#61,#62,$,.ADDED.,$,$,$,1700000000);
#61=IFCPERSONANDORGANIZATION(#63,#64,$);
#62=IFCAPPLICATION(#64,'1','App','app');
#63=IFCPERSON($,'P',$,$,$,$,$,$);
#64=IFCORGANIZATION($,'O',$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

const integer = (value: number | string) => ({ typed: { type: 'IfcInteger', value } });

async function open(source = SOURCE): Promise<{ store: IfcDataStore; view: MutablePropertyView }> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(64);
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id, view));
  return { store, view };
}

async function exportEdited(edit: (view: MutablePropertyView) => void, options: Partial<StepExportOptions> = {}, source = SOURCE) {
  const { store, view } = await open(source);
  edit(view);
  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', ...options });
  const file = new TextDecoder().decode(content);
  return {
    file,
    line: (id: number) => file.split('\n').find((row) => row.startsWith(`#${id}=`)),
    changed: stats.warnings.filter((w) => w.includes(' was written as ')),
    stats,
  };
}

/** The edited model merged with an untouched one. */
async function mergeEdited(schema: 'IFC2X3' | 'IFC4' | 'IFC4X3', edit: (view: MutablePropertyView) => void, hidden: number[] = []) {
  const [first, second] = [await open(), await open()];
  edit(first.view);
  const { content, stats } = await new MergedExporter([
    { id: 'a', name: 'First', dataStore: first.store, mutationView: first.view },
    { id: 'b', name: 'Second', dataStore: second.store },
  ]).exportAsync({ schema, visibleOnly: hidden.length > 0, hiddenEntityIdsByModel: new Map([['a', new Set(hidden)]]) });
  return { file: new TextDecoder().decode(content), changed: stats.warnings.filter((w) => w.includes(' was written as ')), stats };
}

describe('whole numbers in edited records of a STEP export (#14819)', () => {
  it.each([
    [2.5, '3'],
    [-2.5, '-2'],
    [-2.6, '-3'],
    ['2.5', '3'],
    ['1.00000000000000001', '1'],
  ])('rounds a positional edit to %j and names the record and the attribute', async (value, digits) => {
    const { line, changed, stats } = await exportEdited((view) => view.setPositionalAttribute(LAYERS, 2, integer(value)));

    expect(line(LAYERS)).toBe(`#21=IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(${digits}),$);`);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('Attribute NominalValue of #21 (IfcPropertySingleValue)');
    expect(changed[0]).toContain(`${JSON.stringify(value)} was written as ${digits}`);
    expect(stats.changedValues).toEqual([{ entityId: LAYERS, recordId: LAYERS, attribute: 'NominalValue', written: digits, message: changed[0] }]);
  });

  it.each([3, 5e20, '5.0', '+5', '1234567890123456789'])('lists nothing for a positional edit to %j', async (value) => {
    expect((await exportEdited((view) => view.setPositionalAttribute(LAYERS, 2, integer(value)))).changed).toEqual([]);
  });

  it('rounds and lists the members of a list, and only the changed ones', async () => {
    const { line, changed } = await exportEdited((view) =>
      view.setPositionalAttribute(LIST, 2, [integer(1.5), integer(3), integer(4.25)]));

    expect(line(LIST)).toBe("#50=IFCPROPERTYLISTVALUE('Steps',$,(IFCINTEGER(2),IFCINTEGER(3),IFCINTEGER(4)),$);");
    expect(changed).toEqual([
      expect.stringContaining('Attribute ListValues of #50 (IfcPropertyListValue)'),
      expect.stringContaining('Attribute ListValues of #50 (IfcPropertyListValue)'),
    ]);
    expect(changed[0]).toContain('1.5 was written as 2');
    expect(changed[1]).toContain('4.25 was written as 4');
  });

  it('rounds and lists the attributes of a created record, edited afterwards or not', async () => {
    const { file, changed } = await exportEdited((view) => {
      const property = (name: string, value: number) =>
        view.createEntity('IfcPropertySingleValue', [name, null, integer(value), null]).expressId;
      const members = [property('Plain', 2.5), property('Edited', 7), property('Fixed', 2.5)];
      view.setPositionalAttribute(members[1], 2, integer(7.5));
      view.setPositionalAttribute(members[2], 2, integer(4));
      const set = view.createEntity('IfcPropertySet', ['1000000000000000000001', null, 'Pset_New', null, members.map((id) => `#${id}`)]).expressId;
      view.createEntity('IfcRelDefinesByProperties', ['1000000000000000000002', null, null, null, ['#10'], `#${set}`]);
    });

    expect(file).toContain("IFCPROPERTYSINGLEVALUE('Plain',$,IFCINTEGER(3),$)");
    expect(file).toContain("IFCPROPERTYSINGLEVALUE('Edited',$,IFCINTEGER(8),$)");
    expect(file).toContain("IFCPROPERTYSINGLEVALUE('Fixed',$,IFCINTEGER(4),$)");
    expect(changed).toHaveLength(2);
    expect(changed).toContainEqual(expect.stringMatching(/NominalValue of #\d+ .*: 2\.5 was written as 3/));
    expect(changed).toContainEqual(expect.stringMatching(/NominalValue of #\d+ .*: 7\.5 was written as 8/));
  });

  it('rounds and lists a fraction set in an attribute that holds whole numbers only', async () => {
    const edits: Array<[(view: MutablePropertyView) => void, string]> = [
      [(view) => view.setAttribute(HISTORY, 'CreationDate', '2.5'), '"2.5"'],
      [(view) => view.setPositionalAttribute(HISTORY, 7, 2.5), '2.5'],
      // An attribute without a value in the source.
      [(view) => view.setAttribute(HISTORY, 'LastModifiedDate', '2.5'), '"2.5"'],
    ];
    for (const [edit, given] of edits) {
      const { line, changed } = await exportEdited(edit);

      expect(line(HISTORY)).toMatch(/[,]3[,)]/);
      expect(line(HISTORY)).not.toContain('2.5');
      expect(changed).toEqual([expect.stringMatching(new RegExp(`Date of #60 \\(IfcOwnerHistory\\): ${given} was written as 3`))]);
    }
  });

  it('writes a whole number in such an attribute with every digit, and lists nothing', async () => {
    for (const [text, digits] of [['1700000001', '1700000001'], ['9007199254740993', '9007199254740993'], ['5.0', '5']]) {
      const { line, changed } = await exportEdited((view) => view.setAttribute(HISTORY, 'CreationDate', text));

      expect(line(HISTORY)).toContain(`,${digits})`);
      expect(changed).toEqual([]);
    }
  });

  it('keeps a fraction where the attribute allows one', async () => {
    const { file, changed } = await exportEdited((view) => {
      view.createEntity('IfcCartesianPoint', [[2.5, 0, 0]]);
      view.createEntity('IfcQuantityCount', ['Pieces', null, null, 2.5, null]);
    });

    expect(file).toContain('IFCCARTESIANPOINT((2.5,0.,0.))');
    expect(file).toContain("IFCQUANTITYCOUNT('Pieces',$,$,2.5,$)");
    expect(changed).toEqual([]);
  });

  it('lists a positional edit once when the set of the property is written anew', async () => {
    for (const other of ['New', 'Rows']) {
      const { file, changed } = await exportEdited((view) => {
        view.setPositionalAttribute(LAYERS, 2, integer(2.5));
        view.setProperty(WALL, 'Pset_A', other, 7, PropertyValueType.Integer);
      });

      expect(file).toContain("IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(3),$)");
      expect(changed).toEqual([expect.stringContaining('Attribute NominalValue of #')]);
    }
  });

  it('lists a positional edit when the property is renamed as well', async () => {
    const { file, changed } = await exportEdited((view) => {
      view.setPositionalAttribute(LAYERS, 2, integer(2.5));
      view.renameProperty([WALL], { psetName: 'Pset_A', propName: 'Layers' }, { psetName: 'Pset_A', propName: 'Sheets' });
    });

    expect(file).toContain("IFCPROPERTYSINGLEVALUE('Sheets',$,IFCINTEGER(3),$)");
    expect(changed).toEqual([expect.stringContaining('Attribute NominalValue of #')]);
  });

  it('names a refused edit once when the property is renamed as well (#15053)', async () => {
    const refused = (id: number) => `entity #${id}: attribute Colour not written - "red" has no place, because IfcPropertySingleValue has no such attribute in IFC4`;
    for (const [id, walls, set, name] of [[LAYERS, [WALL], 'Pset_A', 'Layers'], [SHARED, [12, 13], 'Pset_S', 'Shared']] as const) {
      const edit = (view: MutablePropertyView): void => {
        view.setAttribute(id, 'Colour', 'red');
        view.renameProperty([...walls], { psetName: set, propName: name }, { psetName: set, propName: 'New' });
      };
      const { file, stats } = await exportEdited(edit);
      expect(file).toContain("IFCPROPERTYSINGLEVALUE('New',$,IFCINTEGER(4),$)");
      expect(stats.warnings.filter((warning) => warning.includes('not written'))).toEqual([refused(id)]);
      const { stats: merged } = await mergeEdited('IFC4', edit);
      expect(merged.warnings.filter((warning) => warning.includes('not written'))).toEqual([expect.stringContaining(refused(id))]);
    }
  });

  it('names a refused edit, a rounded value and a lost unit of one set once each (#14672)', async () => {
    const edit = (view: MutablePropertyView): void => {
      view.setAttribute(LAYERS, 'Colour', 'red');
      view.renameProperty([WALL], { psetName: 'Pset_A', propName: 'Layers' }, { psetName: 'Pset_A', propName: 'New' });
      view.setProperty(WALL, 'Pset_A', 'Rows', 2.5, PropertyValueType.Integer);
      view.setProperty(WALL, 'Pset_A', 'Long', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    };
    for (const { stats } of [await exportEdited(edit), await mergeEdited('IFC4', edit)]) {
      for (const text of ['attribute Colour not written', ' was written as ', 'The unit "furlong" could not be written']) {
        expect(stats.warnings.filter((warning) => warning.includes(text)), text).toHaveLength(1);
      }
    }
  });

  it('lists the change in a file of another IFC version', async () => {
    for (const schema of ['IFC2X3', 'IFC4X3'] as const) {
      const { file, changed } = await exportEdited((view) => view.setPositionalAttribute(LAYERS, 2, integer(2.5)), { schema });

      expect(file).toContain("IFCPROPERTYSINGLEVALUE('Layers',$,IFCINTEGER(3),$)");
      expect(changed).toEqual([expect.stringContaining('Attribute NominalValue of #')]);
    }
  });

  it('lists nothing for a record that is not in the export', async () => {
    const edit = (view: MutablePropertyView) => view.setPositionalAttribute(LAYERS, 2, integer(2.5));
    const deleted = await exportEdited((view) => {
      edit(view);
      view.deleteEntity(LAYERS);
    });
    expect(deleted.changed).toEqual([]);
    // A file of the changes only holds no edited source record.
    const delta = await exportEdited(edit, { deltaOnly: true });
    expect(delta.line(LAYERS)).toBeUndefined();
    expect(delta.changed).toEqual([]);
    expect((await exportEdited(edit, { applyMutations: false })).changed).toEqual([]);
  });

  it('names the model in a merged export, and lists only what it holds', async () => {
    const [first, second] = [await open(), await open()];
    for (const { view } of [first, second]) view.setPositionalAttribute(LAYERS, 2, integer(2.5));
    const merge = async (hidden: Map<string, Set<number>>) => {
      const { content, stats } = await new MergedExporter([
        { id: 'a', name: 'First', dataStore: first.store, mutationView: first.view },
        { id: 'b', name: 'Second', dataStore: second.store, mutationView: second.view },
      ]).exportAsync({ schema: 'IFC4', visibleOnly: true, hiddenEntityIdsByModel: hidden });
      const changed = stats.warnings.filter((w) => w.includes('2.5 was written as 3'));
      expect(new TextDecoder().decode(content).split('IFCINTEGER(3)')).toHaveLength(changed.length + 1);
      return changed;
    };

    // The second model's set has the GlobalId of the first one's, so the file holds one of them.
    expect(await merge(new Map())).toEqual([expect.stringMatching(/^First: Attribute NominalValue/)]);
    expect(await merge(new Map([['a', new Set([WALL])]]))).toEqual([expect.stringMatching(/^Second: Attribute NominalValue/)]);
  });

  it('names the record a comment stands in', async () => {
    const { line, changed } = await exportEdited((view) => view.setPositionalAttribute(LAYERS, 2, integer(2.5)), {},
      SOURCE.replace('#21=IFC', '#21=/* vendor */IFC'));

    expect(line(LAYERS)).toContain('IFCINTEGER(3)');
    expect(changed).toEqual([expect.stringContaining('NominalValue of #21')]);
  });

  it('does not take text for a rounded number when it converts', async () => {
    const { line, changed } = await exportEdited((view) => view.setAttribute(LAYERS, 'Name', '4.00000000000000001'), { schema: 'IFC4X3' });

    expect(line(LAYERS)).toContain("'4.00000000000000001',$,IFCINTEGER(4)");
    expect(changed).toEqual([]);
  });

  it('lists nothing for a value that a retype drops', async () => {
    const { file, changed } = await exportEdited((view) => {
      const id = view.createEntity('IfcPropertyBoundedValue', ['B', null, integer(9), integer(2.5), null, null]).expressId;
      view.setEntityType(id, 'IfcPropertySingleValue');
      view.setPositionalAttribute(id, 2, integer(3));
    });

    expect(file).toContain("IFCPROPERTYSINGLEVALUE('B',$,IFCINTEGER(3),$)");
    expect(changed).toEqual([]);
  });


  it('lists nothing for a value the conversion drops, alone and in a merge', async () => {
    const edit = (view: MutablePropertyView) => view.createEntity('IfcTableRow', [[integer(2.5), { typed: { type: 'IfcPositiveInteger', value: 4 } }], false]);
    const alone = await exportEdited((view) => { edit(view); }, { schema: 'IFC2X3' });
    expect(alone.file).toContain('IFCTABLEROW($,.F.)');
    expect(alone.changed).toEqual([]);

    const merged = await mergeEdited('IFC2X3', (view) => { edit(view); });
    expect(merged.file).toContain('IFCTABLEROW($,.F.)');
    expect(merged.changed).toEqual([]);
  });

  it('lists a rounded riser count in every version, also where the attribute has another name', async () => {
    const flight = "#70=IFCSTAIRFLIGHT('0000000000000000000070',$,'Flight',$,$,$,$,$,4,5,0.2,0.3";
    const source = (version: string, tail: string) => SOURCE.replace("(('IFC4'))", `(('${version}'))`).replace('#60=', `${flight}${tail});\n#60=`);
    for (const [from, file, name] of [['IFC4', source('IFC4', ',$'), 'NumberOfRisers'], ['IFC2X3', source('IFC2X3', ''), 'NumberOfRiser']] as const) {
      for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
        const { line, changed } = await exportEdited((view) => view.setAttribute(70, name, '2.5'), { schema }, file);

        expect(line(70), `${from} to ${schema}`).toContain(',3,5,0.2,0.3');
        expect(changed, `${from} to ${schema}`).toEqual([expect.stringContaining(`${name} of #70 (IfcStairFlight): "2.5" was written as 3`)]);
      }
    }
  });

  it('rounds the priority of an IFC2X3 task, which has another place from IFC4 on', async () => {
    const { line, changed } = await exportEdited((view) => view.setAttribute(70, 'Priority', '2.5'), { schema: 'IFC2X3' },
      SOURCE.replace("(('IFC4'))", "(('IFC2X3'))").replace('#60=', "#70=IFCTASK('0000000000000000000070',$,'T',$,$,'1',$,$,.F.,4);\n#60="));

    expect(line(70)).toContain(',.F.,3);');
    expect(changed).toEqual([expect.stringContaining('Priority of #70 (IfcTask): "2.5" was written as 3')]);
  });

  it('reads a type given with the value in the schema of the file', async () => {
    const count = { typed: { type: 'IfcCountMeasure', value: 2.5 } };
    // INTEGER from IFC4X3 on, a NUMBER before.
    for (const [version, digits] of [['IFC2X3', '2.5'], ['IFC4', '2.5'], ['IFC4X3', '3']] as const) {
      const { file, line, changed } = await exportEdited((view) => {
        view.setPositionalAttribute(LAYERS, 2, count);
        view.setPositionalAttribute(LIST, 2, [count]);
        view.createEntity('IfcPropertySingleValue', ['Created', null, count, null]);
      }, { schema: version }, SOURCE.replace("(('IFC4'))", `(('${version}'))`));

      expect(line(LAYERS), version).toContain(`IFCCOUNTMEASURE(${digits})`);
      expect(line(LIST), version).toContain(`(IFCCOUNTMEASURE(${digits}))`);
      expect(file, version).toContain(`'Created',$,IFCCOUNTMEASURE(${digits})`);
      expect(changed, version).toHaveLength(version === 'IFC4X3' ? 3 : 0);
    }
  });

  it('rounds and lists a fraction in a list of whole numbers, nested or not', async () => {
    const records = "#70=IFCSITE('0000000000000000000070',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,8),$,$,$,$);\n"
      + '#71=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));\n#72=IFCTRIANGULATEDFACESET(#71,$,$,((1,2,3)),$);\n';
    for (const schema of ['IFC4', 'IFC4X3'] as const) {
      const { file, line, changed } = await exportEdited((view) => {
        view.setPositionalAttribute(70, 9, [47, 22, 2.5]);
        // A list without a value in the source.
        view.setPositionalAttribute(70, 10, [8, 30.25, 0]);
        view.setPositionalAttribute(71, 0, [[0.5, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]);
        view.setPositionalAttribute(72, 3, [[1, 2, 3.5], [2, 3, 4]]);
        view.createEntity('IfcSite', ['1000000000000000000001', null, 'New', null, null, null, null, null, '.ELEMENT.', [-47, -22, -2.5]]);
      }, { schema }, SOURCE.replace("(('IFC4'))", `(('${schema}'))`).replace('#60=', `${records}#60=`));

      expect(line(70)).toContain('.ELEMENT.,(47,22,3),(8,30,0),$');
      expect(line(71)).toContain('((0.5,0.,0.),');
      expect(line(72)).toContain(',((1,2,4),(2,3,4)),');
      expect(file).toContain('.ELEMENT.,(-47,-22,-2)');
      expect(changed).toEqual([
        expect.stringContaining('RefLatitude of #70 (IfcSite): 2.5 was written as 3'),
        expect.stringContaining('RefLongitude of #70 (IfcSite): 30.25 was written as 30'),
        expect.stringContaining('CoordIndex of #72 (IfcTriangulatedFaceSet): 3.5 was written as 4'),
        expect.stringMatching(/RefLatitude of #\d+ \(IfcSite\): -2\.5 was written as -2/),
      ]);
    }
  });

  it('rounds and names the attribute that was set where IFC2X3 has another order', async () => {
    const { file, changed } = await exportEdited((view) => {
      const { expressId } = view.createEntity('IfcPixelTexture', [true, true, '.TEXTURE.', null, 4, 4, 3, null]);
      view.setAttribute(expressId, 'Width', '2.5');
    }, { schema: 'IFC2X3' }, SOURCE.replace("(('IFC4'))", "(('IFC2X3'))"));

    expect(file).toContain('IFCPIXELTEXTURE(.T.,.T.,.TEXTURE.,$,3,4,3,$)');
    expect(changed).toEqual([expect.stringMatching(/^Attribute Width of #\d+ \(IfcPixelTexture\): "2\.5" was written as 3/)]);
  });

  it('keeps no list of rounded values for a record without edits', () => {
    const untouched = applySourceLineMutations(null, WALL, `#${WALL}=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,$);`, 'IFCWALL', undefined, 'IFC4', false);

    expect(untouched.rounded).toBeUndefined();
  });

  it('lists two equal values of a list twice, also in a merge', async () => {
    const edit = (view: MutablePropertyView) => view.setPositionalAttribute(LIST, 2, [integer(2.5), integer(2.5)]);
    for (const schema of ['IFC4', 'IFC4X3'] as const) {
      expect((await exportEdited(edit, { schema })).changed).toHaveLength(2);
      expect((await mergeEdited(schema, edit)).changed).toHaveLength(2);
    }
  });

  it('names no hidden element when a shared property stays in a merge', async () => {
    const { changed } = await mergeEdited('IFC4', (view) => view.setPositionalAttribute(SHARED, 2, integer(2.5)), [12]);

    expect(changed).toEqual(['First: Attribute NominalValue of #41 (IfcPropertySingleValue): 2.5 was written as 3, because this attribute holds whole numbers only.']);
  });
});
