/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A view without a property reader sees only its own edits. The exporter used
 * to write an edited set from those alone, so the set's other properties were
 * gone from the file (#14977). It now reads them from its own store, and the
 * file is the one a view with a reader gives.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser, extractPredefinedPropertySetNames, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { MergedExporter } from './merged-exporter.js';
import { StepExporter } from './step-exporter.js';

const guid = (n: number) => `0OSuGGYUFyIf0LtE2900${String(n).padStart(2, '0')}`;
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');
FILE_NAME('base.ifc','2026-08-08T10:00:00',(''),(''),'ifc-lite','ifc-lite','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#5=IFCBUILDINGSTOREY('${guid(5)}',$,'S',$,$,$,$,$,.ELEMENT.,0.);
#6=IFCRELAGGREGATES('${guid(6)}',$,$,$,#1,(#5));
#7=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(7)}',$,$,$,(#8,#9,#40),#5);
#8=IFCWALL('${guid(8)}',$,'W1',$,$,$,$,$,$);
#9=IFCWALL('${guid(9)}',$,'W2',$,$,$,$,$,$);
#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);
#21=IFCPROPERTYSINGLEVALUE('B',$,IFCIDENTIFIER('b'),$);
#22=IFCPROPERTYSINGLEVALUE('Depth',$,IFCLENGTHMEASURE(120.),#4);
#23=IFCPROPERTYSET('${guid(23)}',$,'Pset_X','About X',(#20,#21,#22));
#24=IFCRELDEFINESBYPROPERTIES('${guid(24)}',$,$,$,(#8,#9),#23);
#25=IFCPROPERTYSINGLEVALUE('D1',$,IFCLABEL('d1'),$);
#26=IFCPROPERTYSET('${guid(26)}',$,'Pset_Dup',$,(#25));
#27=IFCRELDEFINESBYPROPERTIES('${guid(27)}',$,$,$,(#8),#26);
#28=IFCPROPERTYSINGLEVALUE('D2',$,IFCLABEL('d2'),$);
#29=IFCPROPERTYSET('${guid(29)}',$,'Pset_Dup',$,(#28));
#19=IFCRELDEFINESBYPROPERTIES('${guid(19)}',$,$,$,(#8),#29);
#30=IFCDOORTYPE('${guid(30)}',$,'T',$,$,(#31,#34),$,$,$,.DOOR.,.NOTDEFINED.,$,$);
#31=IFCPROPERTYSET('${guid(31)}',$,'Pset_T',$,(#32,#33));
#32=IFCPROPERTYSINGLEVALUE('TA',$,IFCLABEL('ta'),$);
#33=IFCPROPERTYSINGLEVALUE('TB',$,IFCIDENTIFIER('tb'),$);
#34=IFCDOORLININGPROPERTIES('${guid(34)}',$,'Lining',$,50.,$,$,$,$,$,$,$,$,$,$,$,$);
#40=IFCDOOR('${guid(40)}',$,'D',$,$,$,$,$,$,$,$,$,$);
#41=IFCRELDEFINESBYTYPE('${guid(41)}',$,$,$,(#40),#30);
ENDSEC;
END-ISO-10303-21;`;

const WALL = 8;
const TYPE = 30;
const DOOR = 40;

type Edit = (view: MutablePropertyView, store: IfcDataStore) => void;
type Reader = 'none' | 'empty table' | 'reader';

const parse = (text = SOURCE): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
const decode = (content: Uint8Array) => new TextDecoder().decode(content);

function makeView(store: IfcDataStore, reader: Reader): MutablePropertyView {
  const view = new MutablePropertyView(reader === 'empty table' ? store.properties : null, 'm');
  if (reader === 'reader') {
    view.setOnDemandExtractor((id, current = view, owner = id) => extractPropertiesOnDemand(store, id, current, owner));
    view.setPredefinedSetNames((id, owner, current = view) => extractPredefinedPropertySetNames(store, id, current, owner));
  }
  return view;
}

function step(store: IfcDataStore, view: MutablePropertyView, deltaOnly = false): string {
  return decode(new StepExporter(store, view).export({ schema: 'IFC4', deltaOnly }).content);
}

/** The file without its header and without the GlobalIds that are new in every export. */
function comparable(text: string): string[] {
  return text.slice(text.indexOf('DATA;')).split('\n')
    .map(line => line.replace(/\('([^']{22})'/, (all, id: string) => (SOURCE.includes(id) ? all : "('new'")));
}

async function exportWith(reader: Reader, edit: Edit, deltaOnly = false): Promise<string> {
  const store = await parse();
  const view = makeView(store, reader);
  edit(view, store);
  return step(store, view, deltaOnly);
}

/** `set.property` → value and type, as a new parse of the file reads them for `id`. */
async function readBack(text: string, id: number): Promise<Record<string, unknown>> {
  const sets = extractPropertiesOnDemand(await parse(text), id);
  return Object.fromEntries(sets.flatMap(set => set.properties.map(p => [`${set.name}.${p.name}`, [p.value, p.dataType, p.unit]])));
}

const editB = (view: MutablePropertyView): void => { view.setProperty(WALL, 'Pset_X', 'B', 'new'); };

describe('an edited property set of a view without a property reader (#14977)', () => {
  for (const reader of ['none', 'empty table'] as const) {
    it(`${reader}: keeps the other properties, their units and the type of the edited one`, async () => {
      const text = await exportWith(reader, editB);
      expect(await readBack(text, WALL)).toMatchObject({
        'Pset_X.A': ['a', 'IFCLABEL', undefined],
        'Pset_X.B': ['new', 'IFCIDENTIFIER', undefined],
        'Pset_X.Depth': [120, 'IFCLENGTHMEASURE', 'mm'],
      });
      expect(await readBack(text, 9)).toMatchObject({ 'Pset_X.B': ['b', 'IFCIDENTIFIER', undefined] });
    });
  }

  it('keeps the type and unit the edit names itself', async () => {
    const text = await exportWith('none', view => {
      view.setProperty(WALL, 'Pset_X', 'B', 'text', PropertyValueType.String, undefined, false, 'IFCTEXT');
    });
    expect(await readBack(text, WALL)).toMatchObject({ 'Pset_X.A': ['a', 'IFCLABEL', undefined], 'Pset_X.B': ['text', 'IFCTEXT', undefined] });
  });

  // The file must not depend on whether the session had a reader.
  const cases: Record<string, Edit> = {
    'one changed property': editB,
    'one added property': view => { view.setProperty(WALL, 'Pset_X', 'C', 'c'); },
    'a changed measure': view => { view.setProperty(WALL, 'Pset_X', 'Depth', 80, PropertyValueType.Real); },
    'an edit through a session with a StoreEditor': (view, store) => {
      const editor = new StoreEditor(store, view);
      editor.setPositionalAttribute(WALL, 2, 'Renamed');
      view.setProperty(WALL, 'Pset_X', 'B', 'new');
    },
    'an edited property deleted again': view => {
      view.setProperty(WALL, 'Pset_X', 'B', 'new');
      view.deleteProperty(WALL, 'Pset_X', 'B');
    },
    'a deleted set': view => { view.deletePropertySet(WALL, 'Pset_X'); },
    'an edited set deleted': view => {
      view.setProperty(WALL, 'Pset_X', 'B', 'new');
      view.deletePropertySet(WALL, 'Pset_X');
    },
    'a deleted set made again': view => {
      view.deletePropertySet(WALL, 'Pset_X');
      view.setProperty(WALL, 'Pset_X', 'C', 'c');
    },
    'a set created over one of the file': view => { view.createPropertySet(WALL, 'Pset_X', [{ name: 'C', value: 'c' }]); },
    'a new set': view => { view.setProperty(WALL, 'Pset_New', 'C', 'c'); },
    'one of two sets of the same name': view => { view.setProperty(WALL, 'Pset_Dup', 'D2', 'new'); },
    'a detached set beside its edited namesake': view => {
      view.deletePropertySet(WALL, 'Pset_Dup', { globalId: guid(26) });
      view.setProperty(WALL, 'Pset_Dup', 'D2', 'new');
    },
    'a set a type owns': view => { view.setProperty(TYPE, 'Pset_T', 'TB', 'new'); },
    'an occurrence whose set comes from its type': view => { view.setProperty(DOOR, 'Pset_T', 'TB', 'new'); },
    'a created element': (view, store) => {
      const wall = new StoreEditor(store, view).addEntity('IfcWall', [guid(90), null, 'New', null, null, null, null, null, null]);
      view.setProperty(wall.expressId, 'Pset_X', 'B', 'new');
    },
    'a copy that reads the sets of its original': (view, store) => {
      const wall = new StoreEditor(store, view).addEntity('IfcWall', [guid(90), null, 'New', null, null, null, null, null, null]);
      view.setEntityAlias(wall.expressId, WALL);
      view.setProperty(wall.expressId, 'Pset_X', 'B', 'new');
    },
  };
  for (const [name, edit] of Object.entries(cases)) {
    it(`writes the same file with and without a reader: ${name}`, async () => {
      const expected = comparable(await exportWith('reader', edit));
      expect(comparable(await exportWith('none', edit))).toEqual(expected);
      expect(comparable(await exportWith('empty table', edit))).toEqual(expected);
    });
  }

  it('writes the same changes-only file with and without a reader', async () => {
    const text = await exportWith('none', editB, true);
    expect(comparable(text)).toEqual(comparable(await exportWith('reader', editB, true)));
    expect(text).toContain("IFCIDENTIFIER('new')");
  });

  it('writes the same merged file, and the same file from exportAsync', async () => {
    const run = async (reader: Reader) => {
      const store = await parse();
      const view = makeView(store, reader);
      editB(view);
      const merged = await new MergedExporter([{ id: 'a', name: 'A', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
      const single = await new StepExporter(store, view).exportAsync({ schema: 'IFC4' });
      return [comparable(decode(merged.content)), comparable(decode(single.content))];
    };
    const bare = await run('none');
    expect(bare).toEqual(await run('reader'));
    for (const lines of bare) expect(lines.filter(line => line.includes("'Pset_X'"))).toHaveLength(2);
  });

  it('IFCX: keeps the properties of every element, edited or not', async () => {
    const run = async (reader: Reader) => {
      const store = await parse();
      const view = makeView(store, reader);
      editB(view);
      const { content } = new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false });
      return (content.match(/"bsi::ifc::v5a::Pset_[^"]*"/g) ?? []).sort();
    };
    const expected = await run('reader');
    expect(expected.filter(key => key.includes('Pset_X::A'))).toHaveLength(2);
    expect(await run('none')).toEqual(expected);
    expect(await run('empty table')).toEqual(expected);
  });

  it('an undone edit leaves the values of the file', async () => {
    const text = await exportWith('none', view => {
      editB(view);
      view.deleteProperty(WALL, 'Pset_X', 'B', true); // what an undo of a created property runs
    });
    expect(await readBack(text, WALL)).toMatchObject({ 'Pset_X.A': ['a', 'IFCLABEL', undefined], 'Pset_X.B': ['b', 'IFCIDENTIFIER', undefined] });
  });

  it('never replaces a reader the caller set', async () => {
    const store = await parse();
    const view = makeView(store, 'none');
    view.setOnDemandExtractor(() => [{ name: 'Pset_X', properties: [{ name: 'FromCaller', type: PropertyValueType.String, value: 'mine' }] }]);
    editB(view);
    const text = step(store, view);
    expect(Object.keys(await readBack(text, WALL)).filter(key => key.startsWith('Pset_X'))).toEqual(['Pset_X.FromCaller', 'Pset_X.B']);
    expect(view.getForEntity(WALL)[0].properties.map(p => p.name)).toEqual(['FromCaller', 'B']);
  });

  it('leaves the view as it was, and reads each store it exports against', async () => {
    const store = await parse();
    const view = makeView(store, 'none');
    editB(view);
    const before = JSON.stringify(view.getForEntity(WALL));
    expect(await readBack(step(store, view), WALL)).toMatchObject({ 'Pset_X.A': ['a', 'IFCLABEL', undefined] });
    expect(view.hasPropertyBase()).toBe(false);
    expect(JSON.stringify(view.getForEntity(WALL))).toBe(before);

    const second = await parse(SOURCE.replace("IFCLABEL('a')", "IFCLABEL('second')"));
    expect(await readBack(step(second, view), WALL)).toMatchObject({ 'Pset_X.A': ['second', 'IFCLABEL', undefined] });
  });

  it('refuses the edit of a predefined set, as a view with a reader does', async () => {
    const edit: Edit = view => { view.setProperty(TYPE, 'Lining', 'LiningDepth', 60, PropertyValueType.Real); };
    await expect(exportWith('reader', edit)).rejects.toThrow('predefined property set');
    await expect(exportWith('none', edit)).rejects.toThrow('Cannot export the edit of "Lining" on #30');
  });

  it('refuses the rename of a set whose other properties the session never saw', async () => {
    const edit: Edit = view => {
      editB(view);
      view.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
    };
    expect(await readBack(await exportWith('reader', edit), WALL)).toMatchObject({ 'Pset_Y.A': ['a', 'IFCLABEL', undefined] });
    await expect(exportWith('none', edit)).rejects.toThrow('Cannot export the rename of "Pset_X" on #8');
  });
});
