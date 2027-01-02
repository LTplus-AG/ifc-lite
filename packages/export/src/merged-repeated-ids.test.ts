/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A model with two records under one express id (#15029): a merge writes the
 * last one, like `StepExporter` and the Rust merge, and names the id. The
 * earlier record must not count anywhere else either, so the merged file is the
 * one the model gives without that record.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MergedExporter } from './merged-exporter.js';
import type { MergeExportOptions, MergeModelInput } from './merged-exporter-types.js';

const HEAD = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const LINES = [
  "#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#4),#2);",
  '#2=IFCUNITASSIGNMENT((#3));',
  '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);",
  '#5=IFCAXIS2PLACEMENT3D(#6,$,$);',
  '#6=IFCCARTESIANPOINT((0.,0.,0.));',
  "#7=IFCSITE('0000000000000000000007',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#8=IFCBUILDINGSTOREY('0000000000000000000008',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);",
  "#9=IFCBUILDINGSTOREY('0000000000000000000009',$,'Level 2',$,$,$,$,$,.ELEMENT.,3.);",
  "#10=IFCRELAGGREGATES('0000000000000000000010',$,$,$,#1,(#7));",
  "#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#7,(#8,#9));",
  "#12=IFCWALL('0000000000000000000012',$,'Wall',$,$,$,$,$,$);",
  "#13=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000013',$,$,$,(#12),#8);",
  "#14=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('New'),$);",
  "#15=IFCPROPERTYSET('0000000000000000000015',$,'Pset_Test',$,(#14));",
  "#16=IFCRELDEFINESBYPROPERTIES('0000000000000000000016',$,$,$,(#12),#15);",
];
const WARNING = (id: number) => `Second: Entity #${id} appears more than once in the source; only its last record was written, and every earlier record with that id was dropped.`;

const parse = (lines: string[], deferPropertyAtomIndex = false): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(`${HEAD}${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`).buffer as ArrayBuffer, { disableWorkerScan: true, deferPropertyAtomIndex });

/** The first model, all of whose rooted records the second one does not share. */
const ofFirst = (line: string) => line.replace(/'00000000000000000000/, "'1111111111111111111100".slice(0, 21));
const first = () => parse(LINES.map(ofFirst));
/** `LINES` with `earlier` in front, so each of its ids is repeated by a later record. */
const second = (earlier: string[], defer?: boolean) => parse([...earlier, ...LINES], defer);

const text = (content: Uint8Array | Blob) => (content instanceof Blob ? content.text() : Promise.resolve(new TextDecoder().decode(content)));
const dataOf = async (content: Uint8Array | Blob) => { const file = await text(content); return file.slice(file.indexOf('DATA;')); };

type Entry = 'export' | 'exportAsync' | 'exportBlobAsync';
async function merge(store: IfcDataStore, options: Partial<MergeExportOptions> = {}, entry: Entry = 'exportAsync') {
  const models: MergeModelInput[] = [{ id: 'a', name: 'First', dataStore: await first() }, { id: 'b', name: 'Second', dataStore: store }];
  const { content, stats } = await new MergedExporter(models)[entry]({ schema: 'IFC4', ...options });
  return { data: await dataOf(content), warnings: stats.warnings, dropped: stats.droppedContainerCount };
}
const repeats = (warnings: readonly string[]) => warnings.filter((warning) => warning.includes('more than once'));

describe('a merge of a model that repeats an express id (#15029)', () => {
  for (const entry of ['export', 'exportAsync', 'exportBlobAsync'] as const) {
    it(`writes the last record only and names the id once, with ${entry}`, async () => {
      const store = await second(["#12=IFCWALL('2222222222222222222222',$,'Earlier',$,$,$,$,$,$);"]);
      const { data, warnings } = await merge(store, {}, entry);
      expect(data).not.toContain('Earlier');
      expect(data.match(/=IFCWALL\(/g)).toHaveLength(2);
      expect(repeats(warnings)).toEqual([WARNING(12)]);
      expect([...store.entityIndex.byId.keys()].filter((id) => id === 12), 'the opened model keeps its index').toHaveLength(2);
    });
  }

  // Each earlier record would change the merge if it still counted: by its GlobalId, as a container that is
  // not empty, as another unit, or as an entry in the list of its class.
  const cases: Array<[string, string[], Partial<MergeExportOptions>]> = [
    ['a GlobalId of the first model on a record that has none later', ["#6=IFCWALL('1111111111111111111112',$,'Earlier',$,$,$,$,$,$);"], {}],
    ['a building under the id of a wall', ["#12=IFCBUILDING('2222222222222222222222',$,'Earlier',$,$,$,$,$,.ELEMENT.,$,$,$);"], { mergeBuildings: 'single' }],
    ['a second project', ["#12=IFCPROJECT('2222222222222222222222',$,'Earlier',$,$,$,$,(#4),#2);"], {}],
    ['a containment that fills an empty storey', ["#13=IFCRELCONTAINEDINSPATIALSTRUCTURE('2222222222222222222222',$,$,$,(#12),#9);"], { dropEmptyContainers: true }],
    ['a length unit in millimetres', ['#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'], {}],
    ['a value in another unit', ["#14=IFCPROPERTYSINGLEVALUE('Status',$,IFCFORCEMEASURE(1.),$);"], {}],
    ['three records of one id', ["#12=IFCDOOR('2222222222222222222222',$,'Earlier',$,$,$,$,$,$,$,$,$,$);", "#12=IFCWALL('2222222222222222222223',$,'Earlier',$,$,$,$,$,$);"], {}],
  ];
  for (const [name, earlier, options] of cases) {
    it(`gives the file of the model without the earlier record: ${name}`, async () => {
      const clean = await merge(await second([]), options);
      const repeated = await merge(await second(earlier), options);
      expect(repeated.data).toBe(clean.data);
      expect(repeated.dropped).toBe(clean.dropped);
      const id = Number(/^#(\d+)/.exec(earlier[0])![1]);
      expect(repeated.warnings.filter((warning) => warning !== WARNING(id))).toEqual(clean.warnings);
      expect(repeats(repeated.warnings)).toEqual([WARNING(id)]);
    });
  }

  // The merge takes the first project, context or unit assignment of a model. With the records in the order
  // #20, #1, #20 that is #1, as in the Rust merge: #20 counts at the place of its last record.
  const project = (name: string) => `#20=IFCPROJECT('2222222222222222222220',$,'${name}',$,$,$,$,(#4),#2);`;
  const context = "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);";
  const units = '#20=IFCUNITASSIGNMENT((#3));';
  const OF_PROJECT = "#30=IFCRELDEFINESBYPROPERTIES('0000000000000000000030',$,$,$,(#1),#15);";
  const places: Array<[string, 'first' | 'second', string[], string]> = [
    ['project', 'first', [project('Earlier')], project('Last')],
    ['project, with a wall between its records', 'first', [project('Earlier'), "#20=IFCWALL('2222222222222222222220',$,'Between',$,$,$,$,$,$);"], project('Last')],
    ['context', 'second', [context], context],
    ['unit assignment', 'second', [units], units],
  ];
  for (const [name, model, earlier, last] of places) {
    for (const entry of ['export', 'exportAsync', 'exportBlobAsync'] as const) {
      it(`takes the first ${name} of the ${model} model without the earlier record, with ${entry}`, async () => {
        const merged = async (lines: string[]) => {
          const stores = [await parse([...lines, ...LINES, OF_PROJECT, last]), await parse([...LINES, OF_PROJECT].map(ofFirst))];
          if (model === 'second') stores.reverse();
          const { content } = await new MergedExporter(stores.map((dataStore, i) => ({ id: `m${i}`, name: `m${i}`, dataStore })))[entry]({ schema: 'IFC4' });
          return dataOf(content);
        };
        expect(await merged(earlier)).toBe(await merged([]));
      });
    }
  }

  it('reads the last record when it is a property and the earlier one is not', async () => {
    const store = await second(["#14=IFCWALL('2222222222222222222222',$,'Earlier',$,$,$,$,$,$);"], true);
    expect([store.entityIndex.byId.has(14), store.deferredEntityIndex?.has(14)], 'only the deferred index owns #14').toEqual([false, true]);
    const clean = await merge(await second([], true));
    const repeated = await merge(store);
    expect(repeated.data).toBe(clean.data);
    expect(repeats(repeated.warnings)).toEqual([WARNING(14)]);
  });
});
