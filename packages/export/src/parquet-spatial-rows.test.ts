/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { tableFromIPC } from 'apache-arrow';
import JSZip from 'jszip';
import { readParquet } from 'parquet-wasm';
import { ParquetExporter } from './parquet-exporter.js';

const IFC = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('m','2026',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCBUILDING('0000000000000000000002',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'L0',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'L1',$,$,$,$,$,.ELEMENT.,3.);
#20=IFCBEAM('0000000000000000000020',$,'aggregated',$,$,$,$,$,$);
#21=IFCBEAM('0000000000000000000021',$,'aggregated and contained',$,$,$,$,$,$);
#22=IFCBEAM('0000000000000000000022',$,'part of the first',$,$,$,$,$,$);
#30=IFCRELAGGREGATES('0000000000000000000030',$,$,$,#1,(#2));
#31=IFCRELAGGREGATES('0000000000000000000031',$,$,$,#2,(#3,#4));
#32=IFCRELAGGREGATES('0000000000000000000032',$,$,$,#3,(#20,#21));
#33=IFCRELAGGREGATES('0000000000000000000033',$,$,$,#20,(#22));
#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000034',$,$,$,(#21),#4);
ENDSEC;END-ISO-10303-21;`;

it('gives an element a storey aggregates one spatial row, with and without edits (#14614)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer as ArrayBuffer);
  const rows = async (view?: MutablePropertyView) => {
    const archive = await JSZip.loadAsync(await new ParquetExporter(store, undefined, view).exportBOS({ includeGeometry: false }));
    const table = tableFromIPC(readParquet(await archive.file('SpatialHierarchy.parquet')!.async('uint8array')).intoIPCStream());
    return table.toArray().map((row) => row.toJSON()).map(({ ElementId, StoreyId, BuildingId }) => [ElementId, StoreyId, BuildingId]);
  };
  const parsed = [[20, 3, 2], [21, 4, 2]];
  expect(await rows()).toEqual(parsed);

  const view = new MutablePropertyView(null, 'm1');
  view.setExpressIdWatermark(34);
  view.setAttribute(20, 'Name', 'renamed');
  expect(await rows(view)).toEqual(parsed);

  view.deleteEntity(34);
  expect(await rows(view)).toEqual([[20, 3, 2], [21, 3, 2]]);
});

it.each([
  ['a beam a room of the storey aggregates', [[20, 3, 5]], [`#5=IFCSPACE('0000000000000000000005',$,'Room',$,$,$,$,$,.ELEMENT.,$,$);`,
    `#40=IFCRELAGGREGATES('0000000000000000000040',$,$,$,#3,(#5));`, `#41=IFCRELAGGREGATES('0000000000000000000041',$,$,$,#5,(#20));`]],
  ['a beam a room of the storey contains', [[20, 3, 5]], [`#5=IFCSPACE('0000000000000000000005',$,'Room',$,$,$,$,$,.ELEMENT.,$,$);`,
    `#40=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000040',$,$,$,(#5),#3);`, `#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000041',$,$,$,(#20),#5);`]],
  ['a beam of storey L1, whose other whole is its own part', [[20, 4, -1]], [`#5=IFCBEAM('0000000000000000000005',$,'its own part',$,$,$,$,$,$);`,
    `#40=IFCRELAGGREGATES('0000000000000000000040',$,$,$,#5,(#20));`, `#41=IFCRELAGGREGATES('0000000000000000000041',$,$,$,#20,(#5));`, `#42=IFCRELAGGREGATES('0000000000000000000042',$,$,$,#4,(#20));`]],
  ['a beam another one nests before a storey aggregates it', [], [`#40=IFCRELNESTS('0000000000000000000040',$,$,$,#21,(#20));`,
    `#41=IFCRELAGGREGATES('0000000000000000000041',$,$,$,#4,(#20));`]],
  ['a beam a storey outside the project aggregates', [], [`#6=IFCBUILDINGSTOREY('0000000000000000000006',$,'Loose',$,$,$,$,$,.ELEMENT.,9.);`,
    `#40=IFCRELAGGREGATES('0000000000000000000040',$,$,$,#6,(#20));`]],
] as Array<[string, number[][], string[]]>)('gives %s the same row with and without edits (#14614)', async (_name, expected, records) => {
  const source = IFC.replace(/^#3[2-4]=.*\n/gm, '').replace('ENDSEC;END-ISO', `${records.join('\n')}\nENDSEC;END-ISO`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer as ArrayBuffer);
  const view = new MutablePropertyView(null, 'm1');
  view.setExpressIdWatermark(50);
  view.setAttribute(20, 'Name', 'renamed');
  for (const session of [undefined, view]) {
    const archive = await JSZip.loadAsync(await new ParquetExporter(store, undefined, session).exportBOS({ includeGeometry: false }));
    const table = tableFromIPC(readParquet(await archive.file('SpatialHierarchy.parquet')!.async('uint8array')).intoIPCStream());
    const rows = table.toArray().map((row) => row.toJSON()).map(({ ElementId, StoreyId, SpaceId }) => [ElementId, StoreyId, SpaceId]);
    expect(rows, session ? 'edited' : 'parsed').toEqual(expected);
  }
});
