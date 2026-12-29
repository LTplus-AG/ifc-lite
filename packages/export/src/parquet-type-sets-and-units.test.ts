/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Properties.parquet` and `Quantities.parquet`:
 *  - the sets a type names in `HasPropertySets` are written (#15581);
 *  - a quantity row says which unit its value is in (#15582);
 *  - an archive holds one revision of the view (#15583).
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityTableBuilder, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { tableFromIPC } from 'apache-arrow';
import JSZip from 'jszip';
import { readParquet } from 'parquet-wasm';
import { ParquetExporter } from './parquet-exporter.js';

type Row = Record<string, unknown>;
type SetTable = 'properties' | 'quantities';

const guid = (id: number): string => `0${String(id).padStart(21, '0')}`;
const LENGTH_SET = 'Qto_WallBaseQuantities';

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCWALL('${guid(20)}',$,'project unit',$,$,$,$,$,$);
#21=IFCWALL('${guid(21)}',$,'own unit',$,$,$,$,$,$);
#22=IFCWALL('${guid(22)}',$,'missing unit',$,$,$,$,$,$);
#30=IFCQUANTITYLENGTH('Length',$,$,3.,$);
#31=IFCQUANTITYLENGTH('Length',$,#4,3.,$);
#32=IFCQUANTITYLENGTH('Length',$,#999,3.,$);
#33=IFCQUANTITYCOUNT('Openings',$,$,2.,$);
#34=IFCELEMENTQUANTITY('${guid(34)}',$,'${LENGTH_SET}',$,$,(#30,#33));
#35=IFCELEMENTQUANTITY('${guid(35)}',$,'${LENGTH_SET}',$,$,(#31));
#36=IFCELEMENTQUANTITY('${guid(36)}',$,'${LENGTH_SET}',$,$,(#32));
#40=IFCRELDEFINESBYPROPERTIES('${guid(40)}',$,$,$,(#20),#34);
#41=IFCRELDEFINESBYPROPERTIES('${guid(41)}',$,$,$,(#21),#35);
#42=IFCRELDEFINESBYPROPERTIES('${guid(42)}',$,$,$,(#22),#36);
#50=IFCWALLTYPE('${guid(50)}',$,'Type',$,$,(#53,#55),$,$,$,.STANDARD.);
#52=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);
#53=IFCPROPERTYSET('${guid(53)}',$,'Pset_WallCommon',$,(#52));
#54=IFCQUANTITYLENGTH('Length',$,$,3.,$);
#55=IFCELEMENTQUANTITY('${guid(55)}',$,'${LENGTH_SET}',$,$,(#54));
ENDSEC;END-ISO-10303-21;`;

const parse = (source = IFC): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });

/** A view that reads the file, as an editing session has it. */
function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm1');
  view.setOnDemandExtractor(id => store.getProperties(id));
  view.setQuantityExtractor(id => store.getQuantities(id));
  view.setExpressIdWatermark(100);
  return view;
}

const decode = (bytes: Uint8Array): Row[] =>
  tableFromIPC(readParquet(bytes).intoIPCStream()).toArray().map(row => row.toJSON());

async function openArchive(bytes: Uint8Array): Promise<(name: string) => Promise<Row[]>> {
  const archive = await JSZip.loadAsync(bytes);
  return async name => decode(await archive.file(`${name}.parquet`)!.async('uint8array'));
}

/** One table, on its own and from the archive. */
async function bothWays(store: IfcDataStore, table: SetTable, view?: MutablePropertyView): Promise<Row[][]> {
  const exporter = new ParquetExporter(store, undefined, view);
  const read = await openArchive(await exporter.exportBOS({ includeGeometry: false }));
  return [decode(await exporter.exportTable(table)), await read(table === 'properties' ? 'Properties' : 'Quantities')];
}

const ofEntity = (rows: Row[], id: number): Row[] => rows.filter(row => row.EntityId === id);
const unitOf = (rows: Row[], id: number, name = 'Length'): Row | undefined => {
  const row = ofEntity(rows, id).find(each => each.QuantityName === name);
  return row && { Value: row.Value, Unit: row.Unit, UnitSiScale: row.UnitSiScale };
};
const size = (value: number, unit: string | null, siScale: number | null): Row =>
  ({ Value: value, Unit: unit, UnitSiScale: siScale === null ? null : expect.closeTo(siScale, 9) });

describe('sets a type names itself (#15581)', () => {
  it.each(['no view', 'a view without edits'])('writes both kinds of set, with %s', async mode => {
    const store = await parse();
    const view = mode === 'no view' ? undefined : viewOf(store);
    for (const rows of await bothWays(store, 'properties', view)) {
      expect(ofEntity(rows, 50)).toEqual([expect.objectContaining({
        PsetName: 'Pset_WallCommon', PsetGlobalId: guid(53), PropName: 'FireRating', ValueString: 'EI60',
      })]);
    }
    for (const rows of await bothWays(store, 'quantities', view)) {
      expect(ofEntity(rows, 50)).toEqual([expect.objectContaining({ QsetName: LENGTH_SET, QuantityName: 'Length', Value: 3 })]);
    }
  });

  it('writes a set once that a relation names as well', async () => {
    const relations = [53, 55].map(set => `#${set + 10}=IFCRELDEFINESBYPROPERTIES('${guid(set + 10)}',$,$,$,(#50),#${set});\n`).join('');
    const store = await parse(IFC.replace('ENDSEC;END-ISO', `${relations}ENDSEC;END-ISO`));
    for (const view of [undefined, viewOf(store)]) {
      for (const table of ['properties', 'quantities'] as const) {
        for (const rows of await bothWays(store, table, view)) expect(ofEntity(rows, 50)).toHaveLength(1);
      }
    }
  });

  it('applies the edits of the session to them', async () => {
    const store = await parse();
    const view = viewOf(store);
    view.setProperty(50, 'Pset_WallCommon', 'FireRating', 'EI90', PropertyValueType.Label);
    view.setQuantity(50, LENGTH_SET, 'Length', 5, QuantityType.Length);
    for (const rows of await bothWays(store, 'properties', view)) {
      expect(ofEntity(rows, 50).map(row => row.ValueString)).toEqual(['EI90']);
    }
    for (const rows of await bothWays(store, 'quantities', view)) {
      expect(ofEntity(rows, 50).map(row => row.Value)).toEqual([5]);
    }
  });

  it('leaves out a deleted set and a deleted type', async () => {
    const store = await parse();
    const view = viewOf(store);
    view.deleteEntity(53);
    for (const rows of await bothWays(store, 'properties', view)) expect(ofEntity(rows, 50)).toEqual([]);
    for (const rows of await bothWays(store, 'quantities', view)) expect(ofEntity(rows, 50)).toHaveLength(1);
    view.deleteEntity(50);
    for (const rows of await bothWays(store, 'quantities', view)) expect(ofEntity(rows, 50)).toEqual([]);
  });
});

describe('the unit of a quantity row (#15582)', () => {
  it.each(['no view', 'a view'])('tells 3 m from 3 mm, with %s', async mode => {
    const store = await parse();
    for (const rows of await bothWays(store, 'quantities', mode === 'a view' ? viewOf(store) : undefined)) {
      expect(unitOf(rows, 20)).toEqual(size(3, 'm', 1));
      expect(unitOf(rows, 21)).toEqual(size(3, 'mm', 0.001));
      expect(unitOf(rows, 50)).toEqual(size(3, 'm', 1));
      expect(unitOf(rows, 20, 'Openings')).toEqual(size(2, null, 1));
    }
  });

  it('states no unit where the one of the quantity cannot be read', async () => {
    for (const rows of await bothWays(await parse(), 'quantities')) {
      expect(unitOf(rows, 22)).toEqual(size(3, null, null));
    }
  });

  it('takes the unit of the project where the quantity has none', async () => {
    const store = await parse(IFC.replace('IFCUNITASSIGNMENT((#3))', 'IFCUNITASSIGNMENT((#4))'));
    for (const rows of await bothWays(store, 'quantities')) {
      expect(unitOf(rows, 20)).toEqual(size(3, 'mm', 0.001));
      expect(unitOf(rows, 50)).toEqual(size(3, 'mm', 0.001));
    }
  });

  it('takes the unit an edit names, and keeps the own unit under an edit of the value alone', async () => {
    const store = await parse();
    const view = viewOf(store);
    view.setQuantity(20, LENGTH_SET, 'Length', 4, QuantityType.Length, 'cm');
    view.setQuantity(21, LENGTH_SET, 'Length', 4, QuantityType.Length);
    for (const rows of await bothWays(store, 'quantities', view)) {
      expect(unitOf(rows, 20)).toEqual(size(4, 'cm', 0.01));
      expect(unitOf(rows, 21)).toEqual(size(4, 'mm', 0.001));
    }
  });

  it('reads the unit records that rows of the bulk table point at', async () => {
    const store = await parse();
    const builder = new QuantityTableBuilder(store.strings);
    const add = (entityId: number, unit: { unitId?: number; unitSymbol?: string }): void => builder.add({
      entityId, qsetName: LENGTH_SET, quantityName: 'Length', quantityType: QuantityType.Length, value: 3, ...unit,
    });
    add(20, {});
    add(21, { unitId: 4 });
    add(21, { unitSymbol: 'cm' });
    add(22, { unitId: 999 });
    store.quantities = builder.build();
    for (const view of [undefined, new MutablePropertyView(null, 'm1')]) {
      for (const rows of await bothWays(store, 'quantities', view)) {
        expect(unitOf(rows, 20)).toEqual(size(3, 'm', 1));
        expect(ofEntity(rows, 21).map(row => row.Unit)).toEqual(['mm', 'cm']);
        expect(unitOf(rows, 22)).toEqual(size(3, null, null));
      }
    }
  });
});

describe('one revision in an archive (#15583)', () => {
  it('leaves out what the caller adds while the archive is written', async () => {
    const store = await parse();
    const view = viewOf(store);
    const exporter = new ParquetExporter(store, undefined, view);
    const pending = exporter.exportBOS({ includeGeometry: false });
    const { expressId } = view.createEntity('IfcWall', [guid(200), null, 'late']);
    view.createPropertySet(expressId, 'Pset_New', [{ name: 'Code', value: 'N-1' }]);
    view.createQuantitySet(expressId, 'Qto_New', [{ name: 'Height', value: 2, quantityType: QuantityType.Length }]);
    view.setProperty(50, 'Pset_WallCommon', 'FireRating', 'EI90', PropertyValueType.Label);

    const during = await openArchive(await pending);
    const entities = new Set((await during('Entities')).map(row => row.ExpressId));
    expect(entities.has(expressId)).toBe(false);
    const properties = await during('Properties');
    const owners = [...properties, ...await during('Quantities')].map(row => row.EntityId);
    expect(owners.filter(id => !entities.has(id))).toEqual([]);
    expect(ofEntity(properties, 50).map(row => row.ValueString)).toEqual(['EI60']);

    // The next export of the same exporter has the edits.
    const after = await openArchive(await exporter.exportBOS({ includeGeometry: false }));
    expect((await after('Entities')).some(row => row.ExpressId === expressId)).toBe(true);
    expect(ofEntity(await after('Properties'), expressId).map(row => row.ValueString)).toEqual(['N-1']);
  });
});
