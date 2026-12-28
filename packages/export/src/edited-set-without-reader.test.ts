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
import { PropertyTableBuilder, PropertyValueType, QuantityType } from '@ifc-lite/data';
import { buildTabularDataStore, IfcParser, extractPredefinedPropertySetNames, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor, replayPropertyMutation, replayQuantityMutation, restoreOverlay, snapshotOverlay, type Mutation } from '@ifc-lite/mutations';
import { ATTR, IfcxWriter, type IfcxFile } from '@ifc-lite/ifcx';
import { Ifc5Exporter, exportIfcxToStep } from './ifc5-exporter.js';
import { MergedExporter } from './merged-exporter.js';
import { ParquetExporter } from './parquet-exporter.js';
import { StepExporter } from './step-exporter.js';
import { tableFromIPC } from 'apache-arrow';
import { readParquet } from 'parquet-wasm';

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

/** One step of an undo stack, as a host runs it. */
function replay(view: MutablePropertyView, record: Mutation, direction: 'undo' | 'redo'): void {
  view.replayRecord(record, direction, () => {
    if (record.setOverlay) view.restoreSetOverlay(direction === 'undo' ? record.setOverlay.before : record.setOverlay.after);
    else replayPropertyMutation(view, record, direction, true);
  });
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

  it('keeps a restored STEP edit when retrying a merge without the refused tabular model (#14977)', async () => {
    const store = await parse();
    const original = makeView(store, 'none');
    editB(original);
    const hash = { sourceContentHash: 'a'.repeat(64) };
    const view = makeView(store, 'empty table');
    restoreOverlay(view, snapshotOverlay(original, hash), hash);
    const local = { id: 'm', name: 'Local.ifc', dataStore: store, mutationView: view };

    // The same schema and entity tables do not imply the presence of STEP records.
    const tabular = buildTabularDataStore(await parse(), {
      schemaVersion: 'IFC4', source: new ArrayBuffer(0), fileSize: 0, parseTime: 0,
      lengthUnitScale: 1, lengthUnitSource: 'declared',
    });
    const mixed = new MergedExporter([local, { id: 'table', name: 'Table.ifc', dataStore: tabular }]);
    await expect(mixed.exportAsync({ schema: 'IFC4' })).rejects.toThrow(/Table\.ifc.*no IFC STEP source records/i);
    expect(view.hasPropertyBase()).toBe(false);

    // Reuse the same restored session. The control has a reader and never saw the refused export.
    const retry = decode((await new MergedExporter([local]).exportAsync({ schema: 'IFC4' })).content);
    const control = await parse();
    const reader = makeView(control, 'reader');
    editB(reader);
    const expected = decode((await new MergedExporter([
      { id: 'm', name: 'Local.ifc', dataStore: control, mutationView: reader },
    ]).exportAsync({ schema: 'IFC4' })).content);
    const edited = await readBack(retry, WALL);
    expect(edited).toEqual(await readBack(expected, WALL));
    expect(edited).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_X.B': ['new', 'IFCIDENTIFIER', undefined],
      'Pset_X.Depth': [120, 'IFCLENGTHMEASURE', 'mm'],
    });
    expect(await readBack(retry, 9)).toMatchObject({ 'Pset_X.B': ['b', 'IFCIDENTIFIER', undefined] });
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

  describe('undo and redo', () => {
    const sequences: Record<string, Edit[]> = {
      'edit, delete': [editB, view => { view.deleteProperty(WALL, 'Pset_X', 'B'); }],
      'edit, delete, edit again': [editB, view => { view.deleteProperty(WALL, 'Pset_X', 'B'); }, view => { view.setProperty(WALL, 'Pset_X', 'B', 'again'); }],
      'edit, delete, create set, edit again': [editB, view => { view.deleteProperty(WALL, 'Pset_X', 'B'); }, view => { view.createPropertySet(WALL, 'Pset_X', [{ name: 'C', value: 'c' }]); }, view => { view.setProperty(WALL, 'Pset_X', 'B', 'again'); }],
      'edit, edit again, delete': [editB, view => { view.setProperty(WALL, 'Pset_X', 'B', 'again'); }, view => { view.deleteProperty(WALL, 'Pset_X', 'B'); }],
      'edit, delete the set, add a property': [editB, view => { view.deletePropertySet(WALL, 'Pset_X'); }, view => { view.setProperty(WALL, 'Pset_X', 'C', 'c'); }],
    };
    /** Every edit, every undo, every redo, and every undo again. After each step `read` gives what is compared. */
    async function walk(reader: Reader, edits: Edit[], reopen: boolean, read: (store: IfcDataStore, view: MutablePropertyView) => string): Promise<string[]> {
      const store = await parse(), seen: string[] = [];
      let view = makeView(store, reader);
      const at = (run: () => void) => {
        if (reopen) {
          const saved = snapshotOverlay(view, { sourceContentHash: 'a'.repeat(64) });
          restoreOverlay(view = makeView(store, reader), saved, { sourceContentHash: 'a'.repeat(64) });
        }
        run();
        seen.push(read(store, view));
      };
      const records: Mutation[] = [];
      for (const edit of edits) at(() => { edit(view, store); records.push(view.getMutations().at(-1)!); });
      const undone = [...records].reverse();
      for (const record of undone) at(() => replay(view, record, 'undo'));
      for (const record of records) at(() => replay(view, record, 'redo'));
      for (const record of undone) at(() => replay(view, record, 'undo'));
      return seen;
    }
    const file = (store: IfcDataStore, view: MutablePropertyView) => comparable(step(store, view)).join('\n');

    for (const [name, edits] of Object.entries(sequences)) {
      it(`writes the same file as with a reader after every step: ${name}`, async () => {
        const expected = await walk('reader', edits, false, file);
        expect(new Set(expected).size).toBeGreaterThan(2);
        expect(await walk('none', edits, false, file)).toEqual(expected);
        expect(await walk('empty table', edits, false, file)).toEqual(expected);
      });

      it(`also when the session is saved and opened again before every step: ${name}`, async () => {
        expect(await walk('none', edits, true, file)).toEqual(await walk('reader', edits, true, file));
      });

      it(`also through the exported journal of every step: ${name}`, async () => {
        const imported = (reader: Reader) => (store: IfcDataStore, view: MutablePropertyView) => {
          const next = makeView(store, reader);
          next.importMutations(view.exportMutations());
          return file(store, next);
        };
        const expected = await walk('reader', edits, false, imported('reader'));
        expect(await walk('none', edits, false, imported('none'))).toEqual(expected);
        expect(await walk('reader', edits, false, imported('none'))).toEqual(expected);
      });
    }

    it('keeps the property where a write that names no record can be an undo or a redo', async () => {
      const store = await parse();
      const written = async (edits: Edit[]) => {
        const view = makeView(store, 'none');
        for (const edit of edits) edit(view, store);
        return (await readBack(step(store, view), WALL))['Pset_X.B'];
      };
      const drop: Edit = view => { view.deleteProperty(WALL, 'Pset_X', 'B'); };
      const again: Edit = view => { view.setProperty(WALL, 'Pset_X', 'B', 'again'); };
      const undoDrop: Edit = view => { view.setProperty(WALL, 'Pset_X', 'B', 'new', undefined, undefined, true); };
      const unnamed: Edit = view => { view.deleteProperty(WALL, 'Pset_X', 'B', true); };
      // The same call undoes the creation and redoes the deletion.
      expect(await written([editB, unnamed])).toEqual(['b', 'IFCIDENTIFIER', undefined]);
      expect(await written([editB, drop, undoDrop, unnamed])).toEqual(['b', 'IFCIDENTIFIER', undefined]);
      // Here it can only be one of them.
      expect(await written([editB, drop, again, unnamed])).toBeUndefined();
      expect(await written([editB, again, drop, view => { view.setProperty(WALL, 'Pset_X', 'B', 'again', undefined, undefined, true); }, unnamed])).toBeUndefined();
    });

    it('keeps a deleted member and the order of a restored creation in the same journal (#14977, #15105)', async () => {
      const store = await parse();
      const source = makeView(store, 'reader'), view = makeView(store, 'none');
      source.setExpressIdWatermark(Math.max(...store.entityIndex.byId.keys()));
      source.deleteProperty(WALL, 'Pset_X', 'A');
      const wall = source.createEntity('IfcWall', [guid(90), null, 'New', null, null, null, null, null, null]);
      editB(source);
      view.restoreNewEntity(wall);
      view.importMutations(source.exportMutations());
      expect(view.getMutations()).toMatchObject([
        { type: 'DELETE_PROPERTY', entityId: WALL, propName: 'A' },
        { type: 'CREATE_ENTITY', entityId: wall.expressId, id: wall.creationId },
        { entityId: WALL, propName: 'B', newValue: 'new' },
      ]);
      const written = await readBack(step(store, view), WALL);
      expect(written).not.toHaveProperty(['Pset_X.A']);
      expect(written['Pset_X.B']).toEqual(['new', 'IFCIDENTIFIER', undefined]);
    });

    it('applies a deletion from the journal of a session with a reader', async () => {
      const store = await parse();
      const other = makeView(store, 'reader'), view = makeView(store, 'none');
      other.deleteProperty(WALL, 'Pset_X', 'A');
      view.importMutations(other.exportMutations());
      expect(comparable(step(store, view))).toEqual(comparable(step(store, other)));
      const [record] = view.getMutations();
      replay(view, record, 'undo');
      expect(await readBack(step(store, view), WALL)).toMatchObject({ 'Pset_X.A': ['a', 'IFCLABEL', undefined] });
      replay(view, record, 'redo');
      expect(await readBack(step(store, view), WALL)).not.toHaveProperty(['Pset_X.A']);
    });
  });

  describe('edits that went wrong unseen', () => {
    /** All writers of the package that apply the session. */
    const writers: Record<string, (store: IfcDataStore, view: MutablePropertyView) => unknown> = {
      STEP: (store, view) => step(store, view),
      'STEP, changes only': (store, view) => step(store, view, true),
      'STEP, async': (store, view) => new StepExporter(store, view).exportAsync({ schema: 'IFC4' }),
      'STEP, merged': (store, view) => new MergedExporter([{ id: 'a', name: 'A', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' }),
      IFCX: (store, view) => new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false }),
      Parquet: (store, view) => new ParquetExporter(store, undefined, view).exportTable('properties'),
    };
    const renames: Record<string, [Edit, string]> = {
      'a set': [view => {
        editB(view);
        view.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
      }, 'Cannot export the rename of "Pset_X" on #8'],
      'a set, twice': [view => {
        editB(view);
        view.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
        view.renameProperty([WALL], { psetName: 'Pset_Y' }, { psetName: 'Pset_Z' });
      }, 'Cannot export the rename of "Pset_X" on #8'],
      'a set, whose only seen property was then deleted': [view => {
        editB(view);
        view.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
        view.deleteProperty(WALL, 'Pset_Y', 'B');
        expect(view.getForEntity(WALL)).toEqual([]);
      }, 'Cannot export the rename of "Pset_X" on #8'],
      'a new set to the name of one in the file': [view => {
        view.setProperty(WALL, 'Pset_New', 'C', 'c');
        view.renameProperty([WALL], { psetName: 'Pset_New' }, { psetName: 'Pset_X' });
      }, 'the file has a set "Pset_X" too'],
      'a property': [view => {
        editB(view);
        view.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_X', propName: 'B2' });
      }, 'Cannot export the rename of "Pset_X.B" on #8'],
      'a new property to the name of one in the file': [view => {
        view.setProperty(WALL, 'Pset_X', 'C', 'c');
        view.renameProperty([WALL], { psetName: 'Pset_X', propName: 'C' }, { psetName: 'Pset_X', propName: 'A' });
      }, 'Cannot export the rename of a property to "Pset_X.A" on #8'],
    };
    for (const [name, [edit, message]] of Object.entries(renames)) {
      for (const [writer, write] of Object.entries(writers)) {
        it(`${writer}: refuses the rename of ${name}`, async () => {
          const store = await parse();
          const view = makeView(store, 'none');
          edit(view, store);
          await expect((async () => write(store, view))()).rejects.toThrow(message);
        });
      }
    }

    it('writes a rename that the session saw in full, one that was undone, and one whose result was deleted', async () => {
      const cases: Edit[] = [
        view => {
          view.setProperty(WALL, 'Pset_New', 'C', 'c');
          view.renameProperty([WALL], { psetName: 'Pset_New' }, { psetName: 'Pset_Y' });
          view.renameProperty([WALL], { psetName: 'Pset_Y', propName: 'C' }, { psetName: 'Pset_Y', propName: 'D' });
        },
        view => {
          view.deletePropertySet(WALL, 'Pset_X');
          view.setProperty(WALL, 'Pset_X', 'C', 'c');
          view.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
        },
        view => {
          editB(view);
          view.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
          for (const record of view.getMutations().slice(1).reverse()) replay(view, record, 'undo');
        },
        view => {
          editB(view);
          view.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_X', propName: 'B2' });
          for (const record of view.getMutations().slice(1).reverse()) replay(view, record, 'undo');
        },
        view => {
          editB(view);
          view.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
          view.deletePropertySet(WALL, 'Pset_Y');
        },
      ];
      for (const edit of cases) expect(await readBack(await exportWith('none', edit), WALL)).toEqual(await readBack(await exportWith('reader', edit), WALL));
    });

    it('writes the renames of a saved session with a reader when it is opened without one', async () => {
      const store = await parse(), hash = { sourceContentHash: 'a'.repeat(64) };
      const other = makeView(store, 'reader'), view = makeView(store, 'none');
      other.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
      other.renameProperty([9], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_X', propName: 'B2' });
      restoreOverlay(view, snapshotOverlay(other, hash), hash);
      expect(comparable(step(store, view))).toEqual(comparable(step(store, other)));
    });

    const setDepth: Edit = view => { view.setProperty(TYPE, 'Lining', 'LiningDepth', 60, PropertyValueType.Real); };
    const deleteDepth: Edit = view => { view.deleteProperty(TYPE, 'Lining', 'LiningDepth'); };
    it('refuses the edit of a predefined set, as a view with a reader does', async () => {
      await expect(exportWith('reader', setDepth)).rejects.toThrow('predefined property set');
      const refused: Edit[] = [
        setDepth,
        (view, store) => { setDepth(view, store); deleteDepth(view, store); },
        view => { view.deletePropertySet(TYPE, 'Lining'); },
        view => { view.createPropertySet(TYPE, 'Lining', [{ name: 'LiningDepth', value: 60 }]); },
      ];
      for (const edit of refused) {
        await expect(exportWith('none', edit)).rejects.toThrow('Cannot export the edit of "Lining" on #30');
        await expect(exportWith('none', edit, true)).rejects.toThrow('Cannot export the edit of "Lining" on #30');
      }
    });

    it('refuses a blind edit to an empty predefined set across STEP and Parquet (and IFCX on an occurrence)', async () => {
      const emptyLining = SOURCE.replace(`IFCDOORLININGPROPERTIES('${guid(34)}',$,'Lining',$,50.,`, `IFCDOORLININGPROPERTIES('${guid(34)}',$,'Lining',$,$,`);
      expect(emptyLining).not.toBe(SOURCE);
      const store = await parse(emptyLining);
      const view = makeView(store, 'none');
      expect(extractPropertiesOnDemand(store, TYPE, view).map(s => s.name)).toEqual(['Pset_T']);
      expect(extractPredefinedPropertySetNames(store, TYPE, view)).toContain('Lining');
      setDepth(view, store);
      for (const write of [writers.STEP, writers.Parquet]) {
        await expect((async () => write(store, view))()).rejects.toThrow('Cannot export the edit of "Lining" on #30');
      }
      // Occurrence-attached empty predefined set is emitted by IFCX too, so STEP, IFCX, and Parquet all refuse it.
      const onOccurrence = emptyLining.replace(
        "#41=IFCRELDEFINESBYTYPE(",
        `#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#40),#34);\n#41=IFCRELDEFINESBYTYPE(`,
      );
      const occStore = await parse(onOccurrence);
      const occView = makeView(occStore, 'none');
      occView.setProperty(DOOR, 'Lining', 'LiningDepth', 60, PropertyValueType.Real);
      for (const write of [writers.STEP, writers.IFCX, writers.Parquet]) {
        await expect((async () => write(occStore, occView))()).rejects.toThrow('Cannot export the edit of "Lining" on #40');
      }
    });

    it('keeps a prior member deletion retained by createPropertySet across STEP, full IFCX, and merged STEP after undo', async () => {
      const store = await parse();
      const view = makeView(store, 'none');
      editB(view);
      view.deleteProperty(WALL, 'Pset_X', 'B');
      view.createPropertySet(WALL, 'Pset_X', [{ name: 'C', value: 'c' }]);
      const again = view.setProperty(WALL, 'Pset_X', 'B', 'again');
      replay(view, again, 'undo');
      const stepProps = await readBack(step(store, view), WALL);
      expect(stepProps).toMatchObject({ 'Pset_X.A': ['a', 'IFCLABEL', undefined], 'Pset_X.C': ['c', 'IFCLABEL', undefined] });
      expect(stepProps).not.toHaveProperty(['Pset_X.B']);
      const merged = decode((await new MergedExporter([{ id: 'a', name: 'A', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' })).content);
      const mergedProps = await readBack(merged, WALL);
      expect(mergedProps).toMatchObject({ 'Pset_X.A': ['a', 'IFCLABEL', undefined], 'Pset_X.C': ['c', 'IFCLABEL', undefined] });
      expect(mergedProps).not.toHaveProperty(['Pset_X.B']);
      const ifcx = JSON.parse(new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false }).content) as IfcxFile;
      const wallAttrs = ifcx.data.find(node => node.path === guid(8))?.attributes ?? {};
      expect(wallAttrs).toHaveProperty('bsi::ifc::v5a::Pset_X::A');
      expect(wallAttrs).toHaveProperty('bsi::ifc::v5a::Pset_X::C');
      expect(wallAttrs).not.toHaveProperty('bsi::ifc::v5a::Pset_X::B');
    });

    it('keeps a prior quantity deletion retained by createQuantitySet across STEP, full IFCX, and merged STEP after undo', async () => {
      const withQto = SOURCE.replace(
        '#24=IFCRELDEFINESBYPROPERTIES(',
        `#50=IFCQUANTITYLENGTH('QA',$,$,1.,$);\n#51=IFCQUANTITYLENGTH('QB',$,$,2.,$);\n#52=IFCELEMENTQUANTITY('${guid(52)}',$,'Qto_X',$,$,(#50,#51));\n#53=IFCRELDEFINESBYPROPERTIES('${guid(53)}',$,$,$,(#8),#52);\n#24=IFCRELDEFINESBYPROPERTIES(`,
      );
      const readQ = async (text: string) => Object.fromEntries(
        extractQuantitiesOnDemand(await parse(text), WALL).flatMap(s => s.quantities.map(q => [`${s.name}.${q.name}`, q.value])),
      );
      for (const mode of ['blind', 'reader', 'imported into blind view'] as const) {
        const store = await parse(withQto);
        const origin = new MutablePropertyView(null, 'm');
        if (mode !== 'blind') origin.setQuantityExtractor((id, current = origin) => extractQuantitiesOnDemand(store, id, current));
        origin.setQuantity(WALL, 'Qto_X', 'QB', 9, QuantityType.Length);
        origin.deleteQuantity(WALL, 'Qto_X', 'QB');
        let view = origin;
        if (mode === 'imported into blind view') {
          view = new MutablePropertyView(null, 'm');
          view.importMutations(origin.exportMutations());
        }
        view.createQuantitySet(WALL, 'Qto_X', [{ name: 'QC', value: 3, quantityType: QuantityType.Length }]);
        const again = view.setQuantity(WALL, 'Qto_X', 'QB', 11, QuantityType.Length);
        replayQuantityMutation(view, again, 'undo', true);

        const stepQ = await readQ(step(store, view));
        expect(stepQ).toEqual({ 'Qto_X.QA': 1, 'Qto_X.QC': 3 });
        const merged = decode((await new MergedExporter([{ id: 'a', name: 'A', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' })).content);
        expect(await readQ(merged)).toEqual({ 'Qto_X.QA': 1, 'Qto_X.QC': 3 });
        const ifcx = JSON.parse(new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false }).content) as IfcxFile;
        const wallAttrs = ifcx.data.find(node => node.path === guid(8))?.attributes ?? {};
        expect(wallAttrs).toHaveProperty('bsi::ifc::v5a::Qto_X::QA');
        expect(wallAttrs).toHaveProperty('bsi::ifc::v5a::Qto_X::QC');
        expect(wallAttrs).not.toHaveProperty('bsi::ifc::v5a::Qto_X::QB');
      }

      // Deleting a session-only quantity (a member the file never had) on a blind view leaves a DELETE row
      // that STEP export ignores cleanly without miscounting or altering the file's own quantities.
      const store = await parse(withQto);
      const baseline = new StepExporter(store).export({ schema: 'IFC4', applyMutations: true });
      const ghostView = new MutablePropertyView(null, 'm');
      ghostView.setQuantity(WALL, 'Qto_X', 'Ghost', 42, QuantityType.Length);
      ghostView.deleteQuantity(WALL, 'Qto_X', 'Ghost');
      const exported = new StepExporter(store, ghostView).export({ schema: 'IFC4', applyMutations: true });
      const text = decode(exported.content);
      expect(await readQ(text)).toEqual({ 'Qto_X.QA': 1, 'Qto_X.QB': 2 });
      expect(text).not.toContain("'Ghost'");
      expect(exported.stats.entityCount).toBe(baseline.stats.entityCount);
    });

    it('writes the file unchanged when the edits of a predefined set are undone', async () => {
      const text = await exportWith('none', (view, store) => {
        setDepth(view, store);
        deleteDepth(view, store);
        for (const record of view.getMutations().reverse()) replay(view, record, 'undo');
      });
      // The type is written again, after the other records.
      expect(comparable(text).sort()).toEqual(comparable(await exportWith('none', () => {})).sort());
      expect(text).toContain(SOURCE.split('\n').find(line => line.startsWith('#34='))!);
    });
  });

  it('an IFCX file restored from STEP loses a deleted property, and refuses a rename', async () => {
    const doc: IfcxFile = {
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'a', timestamp: '2026-01-01T00:00:00Z' }, imports: [], schemas: {},
      data: [
        { path: 'root', children: { wall: 'wall' }, attributes: { [ATTR.CLASS]: { code: 'IfcProject', uri: 'u' } } },
        { path: 'wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::v5a::Pset_X::A': 'a', 'bsi::ifc::v5a::Pset_X::B': 'b' } },
      ],
    };
    const store = await parse(decode(exportIfcxToStep(doc).content));
    const wall = [...store.entityIndex.byType.get('IFCWALL')!][0];
    const restored = (reader: Reader, edit: Edit) => {
      const view = makeView(store, reader);
      edit(view, store);
      return (JSON.parse(new Ifc5Exporter(store, null, view).export({ preserveStep: true }).content) as IfcxFile).data;
    };
    const drop: Edit = view => { view.setProperty(wall, 'Pset_X', 'B', 'new'); view.deleteProperty(wall, 'Pset_X', 'B'); };
    expect(restored('reader', drop).at(-1)).toEqual({ path: 'wall', attributes: { 'bsi::ifc::v5a::Pset_X::B': null } });
    expect(restored('none', drop)).toEqual(restored('reader', drop));
    expect(() => restored('none', view => {
      view.setProperty(wall, 'Pset_X', 'B', 'new');
      view.renameProperty([wall], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
    })).toThrow('Cannot export the rename of "Pset_X"');
  });

  it('stays consistent with retained source-record caching (#15357) and named-set reads (#15373) across edit, undo, and redo', async () => {
    const store = await parse();
    const view = makeView(store, 'none');
    // Warm #15357's per-view retained metadata cache on (store, view) before blind edits.
    expect(await readBack(step(store, view), WALL)).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_X.B': ['b', 'IFCIDENTIFIER', undefined],
      'Pset_Dup.D1': ['d1', 'IFCLABEL', undefined],
    });

    editB(view);
    view.deleteProperty(WALL, 'Pset_X', 'B');
    view.createPropertySet(WALL, 'Pset_X', [{ name: 'C', value: 'c' }]);
    const again = view.setProperty(WALL, 'Pset_X', 'B', 'again');
    expect(await readBack(step(store, view), WALL)).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_X.B': ['again', 'IFCIDENTIFIER', undefined],
      'Pset_X.C': ['c', 'IFCLABEL', undefined],
    });
    // Untouched sibling wall #9 keeps its cached untouched values.
    expect(await readBack(step(store, view), 9)).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_X.B': ['b', 'IFCIDENTIFIER', undefined],
    });

    replay(view, again, 'undo');
    const afterUndo = await readBack(step(store, view), WALL);
    expect(afterUndo).toMatchObject({ 'Pset_X.A': ['a', 'IFCLABEL', undefined], 'Pset_X.C': ['c', 'IFCLABEL', undefined] });
    expect(afterUndo).not.toHaveProperty(['Pset_X.B']);

    replay(view, again, 'redo');
    expect(await readBack(step(store, view), WALL)).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_X.B': ['again', 'IFCIDENTIFIER', undefined],
      'Pset_X.C': ['c', 'IFCLABEL', undefined],
    });

    replay(view, again, 'undo');
    expect(await readBack(step(store, view), WALL)).not.toHaveProperty(['Pset_X.B']);

    // Source-record attribute rename and undo must not return a stale cached set name from #15357.
    view.setAttribute(26, 'Name', 'Pset_Renamed');
    expect(await readBack(step(store, view), WALL)).toMatchObject({
      'Pset_Renamed.D1': ['d1', 'IFCLABEL', undefined],
      'Pset_Dup.D2': ['d2', 'IFCLABEL', undefined],
    });
    view.removeAttributeMutation(26, 'Name');
    const afterAttrUndo = await readBack(step(store, view), WALL);
    expect(afterAttrUndo).toMatchObject({
      'Pset_Dup.D1': ['d1', 'IFCLABEL', undefined],
      'Pset_Dup.D2': ['d2', 'IFCLABEL', undefined],
    });
    expect(afterAttrUndo).not.toHaveProperty(['Pset_Renamed.D1']);

    // Connecting a readsByName extractor (#15373) after blind edits honors deletions across undo and redo
    // while decoding only the asked set.
    const askedCalls: Array<string[]> = [];
    view.setOnDemandExtractor((id, current = view, occ = id, options) => {
      const sets = extractPropertiesOnDemand(store, id, current, occ, options);
      askedCalls.push(sets.map(s => s.name));
      return sets;
    }, { readsByName: true });

    const readNamed = (target: string) => view.getForEntity(WALL, undefined, { asked: name => name === target })
      .flatMap(set => set.properties.map(p => `${set.name}.${p.name}=${String(p.value)}`));

    expect(readNamed('Pset_X')).toEqual(['Pset_X.A=a', 'Pset_X.Depth=120', 'Pset_X.C=c']);
    expect(askedCalls.at(-1)).toEqual(['Pset_X']);

    replay(view, again, 'redo');
    expect(readNamed('Pset_X')).toEqual(['Pset_X.A=a', 'Pset_X.B=again', 'Pset_X.Depth=120', 'Pset_X.C=c']);

    replay(view, again, 'undo');
    expect(readNamed('Pset_X')).toEqual(['Pset_X.A=a', 'Pset_X.Depth=120', 'Pset_X.C=c']);
    expect(readNamed('Pset_Dup')).toEqual(['Pset_Dup.D1=d1', 'Pset_Dup.D2=d2']);
    expect(askedCalls.at(-1)).toEqual(['Pset_Dup', 'Pset_Dup']);
  });

  it('still reads source sets and refuses predefined-set edits on a minimal store without getEntity', async () => {
    const store = await parse(SOURCE);
    const minimal: IfcDataStore = { ...store };
    Reflect.deleteProperty(minimal, 'getEntity');

    const view = new MutablePropertyView(null, 'm');
    view.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    expect(await readBack(step(minimal, view), WALL)).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_X.B': ['new', 'IFCLABEL', undefined],
      'Pset_X.Depth': [120, 'IFCLENGTHMEASURE', 'mm'],
    });

    const liningView = new MutablePropertyView(null, 'm');
    liningView.setProperty(TYPE, 'Lining', 'LiningDepth', 60, PropertyValueType.Real);
    expect(() => step(minimal, liningView)).toThrow(/edit of "Lining".*predefined property set/);
  });

  it('applies identity-based detach masks before rename validation across exporters (#14977)', async () => {
    const store = await parse();
    // Detach the sole Pset_X by GlobalId, then rename Pset_New -> Pset_X: destination is free.
    const view = new MutablePropertyView(null, 'm');
    view.deletePropertySet(WALL, 'Pset_X', { globalId: guid(23) });
    view.setProperty(WALL, 'Pset_New', 'C', 'c', PropertyValueType.Label);
    view.renameProperty([WALL], { psetName: 'Pset_New' }, { psetName: 'Pset_X' });

    expect(await readBack(step(store, view), WALL)).toMatchObject({ 'Pset_X.C': ['c', 'IFCLABEL', undefined] });
    expect(new Ifc5Exporter(store, null, view).export({ onlyKnownProperties: false }).content).toContain('bsi::ifc::v5a::Pset_X::C');
    const parquetRows = tableFromIPC(readParquet(await new ParquetExporter(store, undefined, view).exportTable('properties')).intoIPCStream())
      .toArray().map(row => row.toJSON()) as Array<{ EntityId: number; PsetName: string; PropName: string; ValueString?: string }>;
    const wallPsetX = parquetRows.filter(r => r.EntityId === WALL && r.PsetName === 'Pset_X');
    expect(wallPsetX.map(r => [r.PropName, r.ValueString])).toEqual([['C', 'c']]);

    // Detach only ONE of the two Pset_Dup sets by GlobalId: the second remains attached, so renaming onto Pset_Dup still refuses.
    const dupView = new MutablePropertyView(null, 'm');
    dupView.deletePropertySet(WALL, 'Pset_Dup', { globalId: guid(26) });
    dupView.setProperty(WALL, 'Pset_New', 'C', 'c', PropertyValueType.Label);
    dupView.renameProperty([WALL], { psetName: 'Pset_New' }, { psetName: 'Pset_Dup' });
    expect(() => step(store, dupView)).toThrow(/has a set "Pset_Dup"/);
    expect(() => new Ifc5Exporter(store, null, dupView).export({ onlyKnownProperties: false })).toThrow(/has a set "Pset_Dup"/);
    await expect(new ParquetExporter(store, undefined, dupView).exportTable('properties')).rejects.toThrow(/has a set "Pset_Dup"/);
  });

  for (const owner of [TYPE, DOOR]) {
    const edits = ['other', 'before restore', 'after restore', 'move', 'rename set'] as const;
    it.each(edits)(`keeps the predefined Lining on #${owner} alongside ordinary edits (%s, #14977)`, async edit => {
      const store = await parse(owner === TYPE ? SOURCE : SOURCE.replace(
        '#41=IFCRELDEFINESBYTYPE(',
        `#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#40),#34);\n#41=IFCRELDEFINESBYTYPE(`,
      ));
      const hash = { sourceContentHash: 'a'.repeat(64) };
      const original = makeView(store, 'reader');
      original.createPropertySet(owner, 'Lining', [{ name: 'B', value: 'b', type: PropertyValueType.Label }], true);
      if (edit === 'before restore') original.setProperty(owner, 'Lining', 'B', 'b2');
      const view = makeView(store, 'none');
      restoreOverlay(view, snapshotOverlay(original, hash), hash);
      view.setProperty(owner, 'Other', 'C', 'c');
      if (edit === 'after restore') view.setProperty(owner, 'Lining', 'B', 'b2');
      if (edit === 'move') view.renameProperty([owner], { psetName: 'Lining', propName: 'B' }, { psetName: 'Moved', propName: 'B' });
      if (edit === 'rename set') view.renameProperty([owner], { psetName: 'Lining' }, { psetName: 'Moved' });
      if (edit !== 'before restore') view.setOnDemandExtractor((id, current = view, occ = id) => extractPropertiesOnDemand(store, id, current, occ));
      const reopened = await parse(step(store, view));
      const reader = makeView(reopened, 'reader');
      // Occurrences expose predefined records through the name lookup, types also show their values.
      expect(extractPredefinedPropertySetNames(reopened, owner, reader)).toEqual(['Lining']);
      const sets = extractPropertiesOnDemand(reopened, owner, reader);
      if (owner === TYPE) expect(sets.find(s => s.predefined)?.properties).toMatchObject([{ name: 'LiningDepth', value: 50 }]);
      const name = edit === 'move' || edit === 'rename set' ? 'Moved' : 'Lining';
      const value = edit === 'before restore' || edit === 'after restore' ? 'b2' : 'b';
      expect(sets.filter(s => !s.predefined).flatMap(s => s.properties.filter(p => p.name === 'B').map(p => [s.name, p.value]))).toEqual([[name, value]]);
      expect(sets.filter(s => !s.predefined)).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Other', properties: [expect.objectContaining({ name: 'C', value: 'c' })] }),
      ]));
    });
  }

  it('still refuses blind renames and predefined-set edits when a reader is attached later (#14977)', async () => {
    const store = await parse(), hash = { sourceContentHash: 'a'.repeat(64) };
    const attach = (v: MutablePropertyView) => v.setOnDemandExtractor((id, current = v, owner = id) => extractPropertiesOnDemand(store, id, current, owner));

    // 1. Blind whole-set rename Pset_X -> Pset_Y, then reader attached: must refuse across STEP, merged STEP, IFCX, and Parquet.
    const setRename = new MutablePropertyView(null, 'm');
    setRename.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    setRename.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
    const savedSnapshot = snapshotOverlay(setRename, hash);
    const savedJournal = setRename.exportMutations();
    attach(setRename);
    expect(() => step(store, setRename)).toThrow(/rename of "Pset_X".*other properties were not renamed/);
    await expect(new MergedExporter([{ id: 'a', name: 'A', dataStore: store, mutationView: setRename }]).exportAsync({ schema: 'IFC4' })).rejects.toThrow(/rename of "Pset_X".*other properties were not renamed/);
    expect(() => new Ifc5Exporter(store, null, setRename).export({ onlyKnownProperties: false })).toThrow(/rename of "Pset_X".*other properties were not renamed/);
    await expect(new ParquetExporter(store, undefined, setRename).exportTable('properties')).rejects.toThrow(/rename of "Pset_X".*other properties were not renamed/);

    // Same blind whole-set rename reopened from a saved snapshot or imported journal into a reader view: still refuses.
    const reopened = makeView(store, 'reader');
    restoreOverlay(reopened, savedSnapshot, hash);
    expect(() => step(store, reopened)).toThrow(/rename of "Pset_X".*other properties were not renamed/);
    const imported = makeView(store, 'reader');
    imported.importMutations(savedJournal);
    expect(await readBack(step(store, imported), WALL)).toMatchObject({
      'Pset_Y.A': ['a', 'IFCLABEL', undefined],
      'Pset_Y.B': ['new', 'IFCIDENTIFIER', undefined],
      'Pset_Y.Depth': [120, 'IFCLENGTHMEASURE', 'mm'],
    });

    // 2. Blind property rename Pset_X.B -> Pset_X.B2, then reader attached: still refuses.
    const propRename = new MutablePropertyView(null, 'm');
    propRename.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    propRename.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_X', propName: 'B2' });
    attach(propRename);
    expect(() => step(store, propRename)).toThrow(/rename of "Pset_X\.B".*type and unit/);

    // 3. Blind edit of an empty predefined set, then reader attached (direct AND via snapshot restore into a reader view): still refuses.
    const emptyLiningStore = await parse(SOURCE.replace(`#34=IFCDOORLININGPROPERTIES('${guid(34)}',$,'Lining',$,50.,$,$,$,$,$,$,$,$,$,$,$,$);`, `#34=IFCDOORLININGPROPERTIES('${guid(34)}',$,'Lining',$,$,$,$,$,$,$,$,$,$,$,$,$,$);`));
    const lining = new MutablePropertyView(null, 'm');
    lining.setProperty(TYPE, 'Lining', 'LiningDepth', 60, PropertyValueType.Real);
    const liningSnap = snapshotOverlay(lining, hash);
    lining.setOnDemandExtractor((id, current = lining, owner = id) => extractPropertiesOnDemand(emptyLiningStore, id, current, owner));
    expect(() => step(emptyLiningStore, lining)).toThrow(/edit of "Lining".*predefined property set/);
    const restoredLining = makeView(emptyLiningStore, 'reader');
    restoreOverlay(restoredLining, liningSnap, hash);
    expect(() => step(emptyLiningStore, restoredLining)).toThrow(/edit of "Lining".*predefined property set/);

    // 4. Second rename after reader attaches keeps the blind mark (set Y -> Z, prop B2 -> B3, and prop B -> B2 then set X -> Y).
    const chainSet = new MutablePropertyView(null, 'm');
    chainSet.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    chainSet.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
    attach(chainSet);
    chainSet.renameProperty([WALL], { psetName: 'Pset_Y' }, { psetName: 'Pset_Z' });
    expect(() => step(store, chainSet)).toThrow(/rename of "Pset_X".*other properties were not renamed/);

    const chainProp = new MutablePropertyView(null, 'm');
    chainProp.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    chainProp.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_X', propName: 'B2' });
    attach(chainProp);
    chainProp.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B2' }, { psetName: 'Pset_X', propName: 'B3' });
    expect(() => step(store, chainProp)).toThrow(/rename of "Pset_X\.B".*type and unit/);

    const propThenSet = new MutablePropertyView(null, 'm');
    propThenSet.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    propThenSet.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_X', propName: 'B2' });
    attach(propThenSet);
    propThenSet.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
    expect(() => step(store, propThenSet)).toThrow(/rename of "Pset_X\.B".*type and unit/);

    // 4b. Moving the last visible property out of a blind-renamed set after attaching a reader still refuses (other set or original name).
    for (const targetSet of ['Pset_W', 'Pset_X']) {
      const movedOut = new MutablePropertyView(null, 'm');
      movedOut.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
      movedOut.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Y' });
      attach(movedOut);
      movedOut.renameProperty([WALL], { psetName: 'Pset_Y', propName: 'B' }, { psetName: targetSet, propName: 'B' });
      expect(() => step(store, movedOut)).toThrow(/rename of "Pset_X".*other properties were not renamed/);
    }

    // 4c. Deleting the original set after attaching a reader cannot erase a blind rename's mark (whole set or moved member).
    const blindSetThenDel = new MutablePropertyView(null, 'm');
    blindSetThenDel.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    blindSetThenDel.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_Z' });
    attach(blindSetThenDel);
    blindSetThenDel.deletePropertySet(WALL, 'Pset_X');
    expect(() => step(store, blindSetThenDel)).toThrow(/rename of "Pset_X".*other properties were not renamed/);

    const blindMoveThenDel = new MutablePropertyView(null, 'm');
    blindMoveThenDel.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    blindMoveThenDel.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_W', propName: 'B2' });
    attach(blindMoveThenDel);
    blindMoveThenDel.deletePropertySet(WALL, 'Pset_X');
    expect(() => step(store, blindMoveThenDel)).toThrow(/rename of "Pset_X\.B".*type and unit/);

    // 4d. Undoing a blind edit of an existing file property after attaching a reader restores the file's value instead of deleting it.
    const blindEditThenUndo = new MutablePropertyView(null, 'm');
    const blindEdit = blindEditThenUndo.setProperty(WALL, 'Pset_X', 'Depth', 'v1', PropertyValueType.Label);
    attach(blindEditThenUndo);
    replayPropertyMutation(blindEditThenUndo, blindEdit, 'undo', true);
    expect(await readBack(step(store, blindEditThenUndo), WALL)).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_X.B': ['b', 'IFCIDENTIFIER', undefined],
      'Pset_X.Depth': [120, 'IFCLENGTHMEASURE', 'mm'],
    });

    // 4e. Detaching the source set by GlobalId AFTER a blind property or whole-set rename cannot bypass the source-origin check.
    const blindMoveThenDetach = new MutablePropertyView(null, 'm');
    blindMoveThenDetach.setProperty(WALL, 'Pset_X', 'B', 'new', PropertyValueType.Label);
    blindMoveThenDetach.renameProperty([WALL], { psetName: 'Pset_X', propName: 'B' }, { psetName: 'Pset_W', propName: 'B2' });
    blindMoveThenDetach.deletePropertySet(WALL, 'Pset_X', { globalId: guid(23) });
    attach(blindMoveThenDetach);
    expect(() => step(store, blindMoveThenDetach)).toThrow(/rename of "Pset_X\.B".*type and unit/);

    const blindSetNewPropThenDetach = new MutablePropertyView(null, 'm');
    blindSetNewPropThenDetach.setProperty(WALL, 'Pset_X', 'OnlyNew', 'v', PropertyValueType.Label);
    blindSetNewPropThenDetach.renameProperty([WALL], { psetName: 'Pset_X' }, { psetName: 'Pset_W' });
    blindSetNewPropThenDetach.deletePropertySet(WALL, 'Pset_X', { globalId: guid(23) });
    attach(blindSetNewPropThenDetach);
    expect(() => step(store, blindSetNewPropThenDetach)).toThrow(/rename of "Pset_X".*other properties were not renamed/);

    // 4f. Deleting by name OR detaching by GlobalId BEFORE authoring & renaming exports cleanly (and partial dup detach still refuses).
    const maskedReplaceRename = new MutablePropertyView(null, 'm');
    maskedReplaceRename.deletePropertySet(WALL, 'Pset_X');
    maskedReplaceRename.createPropertySet(WALL, 'Pset_X', [{ name: 'A', value: 'replacement', type: PropertyValueType.Label }]);
    maskedReplaceRename.renameProperty([WALL], { psetName: 'Pset_X', propName: 'A' }, { psetName: 'Pset_Y', propName: 'B' });
    expect(await readBack(step(store, maskedReplaceRename), WALL)).toMatchObject({
      'Pset_Y.B': ['replacement', 'IFCLABEL', undefined],
    });

    const detachBeforeRename = new MutablePropertyView(null, 'm');
    detachBeforeRename.deletePropertySet(WALL, 'Pset_X', { globalId: guid(23) });
    detachBeforeRename.setProperty(WALL, 'Pset_X', 'A', 'mine', PropertyValueType.Label);
    detachBeforeRename.renameProperty([WALL], { psetName: 'Pset_X', propName: 'A' }, { psetName: 'Pset_Y', propName: 'B' });
    attach(detachBeforeRename);
    expect(await readBack(step(store, detachBeforeRename), WALL)).toMatchObject({
      'Pset_Y.B': ['mine', 'IFCLABEL', undefined],
    });

    const partialDupDetach = new MutablePropertyView(null, 'm');
    partialDupDetach.deletePropertySet(WALL, 'Pset_Dup', { globalId: guid(26) });
    partialDupDetach.setProperty(WALL, 'Pset_Dup', 'D2', 'mine', PropertyValueType.Label);
    partialDupDetach.renameProperty([WALL], { psetName: 'Pset_Dup', propName: 'D2' }, { psetName: 'Pset_Y', propName: 'D3' });
    attach(partialDupDetach);
    expect(() => step(store, partialDupDetach)).toThrow(/rename of "Pset_Dup\.D2".*type and unit/);

    // 5. Control: blind rename of a purely in-session set (not in file), then reader attached: exports cleanly.
    const inSession = new MutablePropertyView(null, 'm');
    inSession.setProperty(WALL, 'Pset_OnlyNew', 'C', 'c', PropertyValueType.Label);
    inSession.renameProperty([WALL], { psetName: 'Pset_OnlyNew' }, { psetName: 'Pset_OnlyNew2' });
    attach(inSession);
    expect(await readBack(step(store, inSession), WALL)).toMatchObject({
      'Pset_X.A': ['a', 'IFCLABEL', undefined],
      'Pset_OnlyNew2.C': ['c', 'IFCLABEL', undefined],
    });
  });

  it('agrees across StepExporter and IfcxWriter (full, empty, and omitted property tables) on fixed-seed blind + GlobalId-detach sequences (#14977)', async () => {
    const store = await parse();
    const hash = { sourceContentHash: 'b'.repeat(64) };
    const attach = (v: MutablePropertyView) => {
      v.setOnDemandExtractor((id, current = v, occ = id) => extractPropertiesOnDemand(store, id, current, occ));
      v.setPredefinedSetNames((id, occ, current) => extractPredefinedPropertySetNames(store, id, current, occ));
    };

    // Build all three PropertyTable modes for IfcxWriter: full (populated from store), empty (as STEP parser leaves it), and omitted.
    const emptyTable = new PropertyTableBuilder(store.strings).build();
    const fullBuilder = new PropertyTableBuilder(store.strings);
    for (const set of extractPropertiesOnDemand(store, WALL)) {
      for (const prop of set.properties) {
        fullBuilder.add({ entityId: WALL, psetName: set.name, psetGlobalId: set.globalId ?? '', propName: prop.name, propType: prop.type, value: prop.value });
      }
    }
    const fullTable = fullBuilder.build();
    const ifcxProps = (view: MutablePropertyView, table: typeof fullTable | undefined) => {
      const file = JSON.parse(new IfcxWriter({ entities: store.entities, strings: store.strings, properties: table, mutationView: view }).export().content) as IfcxFile;
      const node = file.data.find(n => n.path === guid(WALL));
      return Object.fromEntries(
        Object.entries(node?.attributes ?? {})
          .filter(([k]) => k.startsWith('bsi::ifc::v5a::'))
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    };

    let state = 0x14977d >>> 0;
    const rand = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
    const sets = ['Pset_X', 'Pset_Y', 'Pset_Z', 'Pset_Dup'] as const;
    const props = ['A', 'B', 'B2', 'C', 'D1', 'Depth'] as const;
    const detaches: ReadonlyArray<readonly [string, string]> = [['Pset_X', guid(23)], ['Pset_Dup', guid(26)], ['Pset_Dup', guid(29)]];

    let referenceRejections = 0;
    let ifcxAttempts = 0;
    let stepMatched = 0;
    let stepRefused = 0;
    let ifcxMatched = 0;
    let ifcxRefused = 0;

    for (let seq = 0; seq < 120; seq++) {
      let blind = new MutablePropertyView(null, 'm');
      let ref = new MutablePropertyView(null, 'm');
      attach(ref);
      const steps = 3 + Math.floor(rand() * 4);
      const attachAt = rand() < 0.25 ? steps + 1 : 1 + Math.floor(rand() * steps);
      let attached = false;

      for (let s = 0; s < steps; s++) {
        if (s === attachAt && !attached) { attach(blind); attached = true; }
        const visible = blind.getForEntity(WALL).filter(set => !set.predefined);
        const r = rand();
        const runBoth = (fn: (v: MutablePropertyView) => boolean | void) => {
          try { if (fn(blind) === false) return; } catch (err) {
            expect(String(err)).toMatch(/[Aa]mbiguous|already exists|not found|Cannot rename |No source set |Duplicate property names/);
            return;
          }
          // A rejected rename is atomic. Keep replaying later edits and compare every successful export.
          try { fn(ref); } catch (err) {
            expect(String(err)).toMatch(/Ambiguous property set|Property (?:set )?"[^"]+" (?:already exists|not found)/);
            referenceRejections++;
          }
        };
        if (r < 0.30) {
          const set = pick(sets), prop = pick(props), val = rand() < 0.5 ? 'v1' : 'v2';
          runBoth(v => { v.setProperty(WALL, set, prop, val, PropertyValueType.Label); });
        } else if (r < 0.62) {
          const srcSet = visible.length && rand() < 0.85 ? pick(visible) : undefined;
          const fromSet = srcSet ? srcSet.name : pick(sets);
          const toSet = pick(sets);
          const fromProp = srcSet && srcSet.properties.length ? pick(srcSet.properties).name : pick(props);
          const toProp = pick(props);
          const whole = rand() < 0.45;
          runBoth(v => { v.renameProperty([WALL], whole ? { psetName: fromSet } : { psetName: fromSet, propName: fromProp }, whole ? { psetName: toSet } : { psetName: toSet, propName: toProp }); });
        } else if (r < 0.74) {
          const [set, gid] = pick(detaches);
          runBoth(v => { v.deletePropertySet(WALL, set, { globalId: gid }); });
        } else if (r < 0.84) {
          const set = pick(sets);
          runBoth(v => { v.deletePropertySet(WALL, set); });
        } else if (r < 0.92) {
          const set = pick(sets), prop = pick(props);
          runBoth(v => { v.createPropertySet(WALL, set, [{ name: prop, value: 'c1', type: PropertyValueType.Label }]); });
        } else {
          const snapB = snapshotOverlay(blind, hash), nextB = new MutablePropertyView(null, 'm');
          if (attached || rand() < 0.5) { attach(nextB); attached = true; }
          restoreOverlay(nextB, snapB, hash);
          blind = nextB;
          const snapR = snapshotOverlay(ref, hash), nextR = new MutablePropertyView(null, 'm');
          attach(nextR);
          restoreOverlay(nextR, snapR, hash);
          ref = nextR;
        }
      }

      // 1. StepExporter check
      let stepText: string | null = null;
      let stepDidRefuse = false;
      try { stepText = step(store, blind); } catch (err) { expect(String(err)).toMatch(/Cannot export/); stepRefused++; stepDidRefuse = true; }
      if (stepText !== null) {
        expect(await readBack(stepText, WALL)).toEqual(await readBack(step(store, ref), WALL));
        stepMatched++;
      }

      // 2. IfcxWriter check across full, empty, and omitted tables — must match StepExporter on both refusal and output.
      const modes: Array<[string, typeof fullTable | undefined]> = attached
        ? [['full', fullTable], ['empty', emptyTable], ['omitted', undefined]]
        : [['full', fullTable]];
      for (const [modeName, table] of modes) {
        ifcxAttempts++;
        let out: Record<string, unknown> | null = null;
        let ifcxDidRefuse = false;
        try { out = ifcxProps(blind, table); } catch (err) { expect(String(err)).toMatch(/Cannot export/); ifcxRefused++; ifcxDidRefuse = true; }
        expect(ifcxDidRefuse, `seq=${seq} mode=${modeName} stepRefused=${stepDidRefuse}`).toBe(stepDidRefuse);
        if (out !== null) {
          expect(out).toEqual(ifcxProps(ref, table));
          ifcxMatched++;
        }
      }
    }

    expect(referenceRejections).toBeGreaterThan(0);
    expect(stepMatched + stepRefused).toBe(120);
    expect(ifcxMatched + ifcxRefused).toBe(ifcxAttempts);
    expect(stepRefused).toBeGreaterThan(10);
    expect(stepMatched).toBeGreaterThan(20);
    expect(ifcxRefused).toBeGreaterThan(10);
    expect(ifcxMatched).toBeGreaterThan(20);
  }, 60_000);
});
