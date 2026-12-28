/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `IfcQuantityNumber` exists from IFC4X3 on. An IFC2X3 or IFC4 export leaves
 * such a quantity out and names it in `stats.warnings` (#14882). The Rust half
 * is `rust/export/tests/issue_14882_quantity_number.rs`.
 */

import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { MergedExporter } from './merged-exporter.js';
import { analyzeConversionLoss } from './schema-conversion-loss-report.js';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';

const WALL = '0OSuGGYUFyIf0LtE29OSuH';
const file = (schema: Schema, records: string): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
${records}
ENDSEC;
END-ISO-10303-21;
`;
const wall = (schema: Schema, id = 8, guid = WALL): string => `#${id}=IFCWALL('${guid}',$,'Wall',$,$,$,$,$${schema === 'IFC2X3' ? '' : ',$'});`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const decode = (content: Uint8Array): string => new TextDecoder().decode(content);

function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(null, 'model');
  view.setQuantityExtractor((id) => [...extractQuantitiesOnDemand(store, id), ...extractTypeEntityOwnQuantities(store, id)]);
  return view;
}

/** No record names an id the file does not hold. */
function expectNoDanglingReference(text: string): void {
  const data = text.slice(text.indexOf('DATA;'));
  const ids = new Set([...data.matchAll(/^#(\d+)=/gm)].map(([, id]) => id));
  for (const [, id] of data.replace(/'(?:[^']|'')*'/g, "''").matchAll(/#(\d+)/g)) expect(ids, `#${id}`).toContain(id);
}

describe('a quantity of type number added in the session (#14882)', () => {
  for (const schema of ['IFC2X3', 'IFC4'] as const) {
    it(`${schema}: is left out of the element's set, named, and the rest of the set stays`, async () => {
      const store = await parse(file(schema, wall(schema)));
      const view = viewOf(store);
      view.createQuantitySet(8, 'Qto_New', [
        { name: 'Ratio', value: 0.5, quantityType: QuantityType.Number },
        { name: 'Length', value: 2, quantityType: QuantityType.Length },
      ]);
      const { content, stats } = new StepExporter(store, view).export({ schema });
      const text = decode(content);

      expect(text).not.toContain('IFCQUANTITYNUMBER');
      expect(text).not.toContain('IFCQUANTITYCOUNT');
      expect(text).toMatch(/IFCQUANTITYLENGTH\('Length',\$,\$,2\./);
      expect(text).toMatch(/IFCELEMENTQUANTITY\('[^']+',\$,'Qto_New',\$,\$,\(#\d+\)\);/);
      expect(stats.warnings).toEqual([
        `Quantity 'Ratio' in 'Qto_New' of #8 (${WALL}): 0.5 was left out, because ${schema} has no IfcQuantityNumber.`,
      ]);
      expect(stats.newEntityCount).toBe(3);
      expectNoDanglingReference(text);
    });

    it(`${schema}: a set with nothing else in it goes too, with its relationship`, async () => {
      const store = await parse(file(schema, wall(schema)));
      const view = viewOf(store);
      view.setQuantity(8, 'Qto_New', 'Ratio', 0.5, QuantityType.Number);
      const { content, stats } = new StepExporter(store, view).export({ schema });
      const text = decode(content);

      expect(text).not.toMatch(/IFCQUANTITY|IFCELEMENTQUANTITY|IFCRELDEFINESBYPROPERTIES/);
      expect(stats.warnings.filter((line) => line.startsWith("Quantity 'Ratio' in 'Qto_New'"))).toHaveLength(1);
      expect(stats.warnings.some((line) => line.includes('(IFCELEMENTQUANTITY) was omitted'))).toBe(true);
      expect(stats.newEntityCount).toBe(0);
      expectNoDanglingReference(text);
    });

    it(`${schema}: is left out of a type's set, and the type keeps its other sets`, async () => {
      const store = await parse(file(schema, `#5=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);
#6=IFCPROPERTYSET('0OSuGGYUFyIf0LtE29OSuJ',$,'Pset_T',$,(#5));
#7=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSuI',$,'Type',$,$,(#6),$,$,$,.STANDARD.);`));
      const view = viewOf(store);
      view.setQuantity(7, 'Qto_Type', 'Ratio', 0.5, QuantityType.Number);
      const { content, stats } = new StepExporter(store, view).export({ schema });
      const text = decode(content);

      expect(text).not.toMatch(/IFCQUANTITY|IFCELEMENTQUANTITY/);
      expect(text).toMatch(/^#7=IFCWALLTYPE\('0OSuGGYUFyIf0LtE29OSuI',\$,'Type',\$,\$,\(#6\),/m);
      expect(stats.warnings).toContain(
        `Quantity 'Ratio' in 'Qto_Type' of #7 (0OSuGGYUFyIf0LtE29OSuI): 0.5 was left out, because ${schema} has no IfcQuantityNumber.`);
      expectNoDanglingReference(text);
    });
  }

  it('IFC4X3: is written, on an element and on a type', async () => {
    const store = await parse(file('IFC4X3', `${wall('IFC4X3')}\n#7=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSuI',$,'Type',$,$,$,$,$,$,.STANDARD.);`));
    const view = viewOf(store);
    view.setQuantity(8, 'Qto_New', 'Ratio', 0.5, QuantityType.Number);
    view.setQuantity(7, 'Qto_Type', 'TypeRatio', 0.25, QuantityType.Number);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4X3' });

    expect(decode(content)).toContain("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)");
    expect(decode(content)).toContain("IFCQUANTITYNUMBER('TypeRatio',$,$,0.25,$)");
    expect(stats.warnings).toEqual([]);
  });

  it('is written when an IFC4 file is converted to IFC4X3', async () => {
    const store = await parse(file('IFC4', wall('IFC4')));
    const view = viewOf(store);
    view.setQuantity(8, 'Qto_New', 'Ratio', 0.5, QuantityType.Number);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4X3' });

    expect(decode(content)).toContain("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)");
    expect(stats.warnings).toEqual([]);
  });

  it.each(['IFC2X3', 'IFC4'] as const)('%s: a quantity of the file whose class is changed to IfcQuantityNumber is left out and named', async (schema) => {
    const tail = schema === 'IFC2X3' ? '' : ',$';
    const store = await parse(file(schema, `${wall(schema)}
#2=IFCQUANTITYNUMBER('Kept',$,$,1.5${tail});
#10=IFCQUANTITYLENGTH('Changed',$,$,2.${tail});
#11=IFCQUANTITYLENGTH('Length',$,$,4.${tail});
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_File',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);`));
    const view = viewOf(store);
    view.setEntityType(10, 'IfcQuantityNumber');
    const { content, stats } = new StepExporter(store, view).export({ schema });
    const text = decode(content);

    expect(text).not.toMatch(/^#10=/m);
    expect(text).toMatch(/^#12=IFCELEMENTQUANTITY\(.*,\(#11\)\);$/m);
    expect(stats.warnings).toContain(`Quantity 'Changed' in 'Qto_File' of #8 (${WALL}): 2 was left out, because ${schema} has no IfcQuantityNumber.`);
    // The record nobody touched stays exactly as it was.
    expect(text).toContain(`#2=IFCQUANTITYNUMBER('Kept',$,$,1.5${tail});`);
    expectNoDanglingReference(text);
  });

  it('leaves a record that already stood in an IFC4 file alone when nothing is converted', async () => {
    const store = await parse(file('IFC4', `${wall('IFC4')}\n#2=IFCQUANTITYNUMBER('Kept',$,$,1.5,$);`));
    const view = viewOf(store);
    view.setQuantity(8, 'Qto_New', 'Ratio', 0.5, QuantityType.Number);
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });

    expect(decode(content)).toContain("#2=IFCQUANTITYNUMBER('Kept',$,$,1.5,$);");
    expect(decode(content)).not.toContain("'Ratio'");
    expect(stats.warnings.some((line) => line.includes("'Kept'"))).toBe(false);
  });
});

const CONVERTED = file('IFC4X3', `${wall('IFC4X3')}
${wall('IFC4X3', 9, '0OSuGGYUFyIf0LtE29OSuK')}
#10=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#11=IFCQUANTITYLENGTH('Length',$,$,2.,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_Mixed',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8,#9),#12);
#20=IFCQUANTITYNUMBER('Only',$,$,3.,$);
#21=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuN',$,'Qto_Only',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuO',$,$,$,(#8),#21);
#30=IFCQUANTITYNUMBER('Nested',$,$,7.,$);
#31=IFCPHYSICALCOMPLEXQUANTITY('Layer',$,(#30),'layer',$,$);
#32=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuP',$,'Qto_Type',$,$,(#31));
#33=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSuI',$,'Type',$,$,(#32),$,$,$,.STANDARD.);`);

describe('an IFC4X3 file that holds IfcQuantityNumber, converted to an older schema (#14882)', () => {
  for (const schema of ['IFC2X3', 'IFC4'] as const) {
    it(`${schema}: single export, merged export and loss report leave it out and say so`, async () => {
      const store = await parse(CONVERTED);
      const merged = new MergedExporter([{ id: 'm', name: 'm', dataStore: store }]);
      const options = { schema, projectStrategy: 'keep-first' } as const;
      for (const [prefix, { content, stats }] of [
        ['', new StepExporter(store).export({ schema })],
        ['m: ', merged.export(options)],
        ['m: ', await merged.exportAsync(options)],
      ] as const) {
        const text = decode(content);
        expect(text).not.toContain('IFCQUANTITYNUMBER');
        expect(text).not.toMatch(/^#(?:21|22|31|32)=/m);
        expect(text).toMatch(/^#12=IFCELEMENTQUANTITY\(.*,\(#11\)\);$/m);
        expect(text).toMatch(/^#13=/m);
        expect(text).toMatch(/^#33=IFCWALLTYPE\('0OSuGGYUFyIf0LtE29OSuI',[^,]+,'Type',\$,\$,\$,/m);
        expect(stats.warnings).toEqual(expect.arrayContaining([
          `${prefix}Quantity 'Ratio' in 'Qto_Mixed' of #8 (${WALL}) and 1 more: 0.5 was left out, because ${schema} has no IfcQuantityNumber.`,
          `${prefix}Quantity 'Only' in 'Qto_Only' of #8 (${WALL}): 3 was left out, because ${schema} has no IfcQuantityNumber.`,
          `${prefix}Quantity 'Nested' in 'Qto_Type' of #33 (0OSuGGYUFyIf0LtE29OSuI): 7 was left out, because ${schema} has no IfcQuantityNumber.`,
        ]));
        // #14777 A merge has to use the exact model-prefixed line, also for nested quantities.
        const details = stats.warningDetails?.filter(d => String(d.code).startsWith('quantity')) ?? [];
        expect(details.map(d => d.message)).toEqual(stats.warnings.filter(line => line.includes('has no IfcQuantityNumber')));
        expect(details.map(d => [d.code, d.model, d.params?.name])).toEqual([
          ['quantityShared', prefix ? 'm' : undefined, 'Ratio'],
          ['quantityOwned', prefix ? 'm' : undefined, 'Only'],
          ['quantityOwned', prefix ? 'm' : undefined, 'Nested'],
        ]);
        expect(details[0].params).toMatchObject({ holder: "'Qto_Mixed'", owner: `#8 (${WALL})`, others: 1, schema, value: '0.5' });
        expectNoDanglingReference(text);
      }

      const report = analyzeConversionLoss(store, 'IFC4X3', schema);
      expect(report.hasBlocking).toBe(false);
      expect(report.entries.find((entry) => entry.sourceType === 'IFCQUANTITYNUMBER')).toMatchObject({ kind: 'lossy', expressIds: [10, 20, 30] });
      expect(report.entries.find((entry) => entry.sourceType === 'IFCPHYSICALCOMPLEXQUANTITY')?.expressIds).toEqual([31]);
    });
  }

  it('names the quantity, its value, its set and its element when comments stand before them', async () => {
    const commented = CONVERTED.replaceAll("NUMBER('", "NUMBER(/*n*/'").replace('0.5', '/*v*/0.5').replaceAll("$,'Qto_", "$,/*s*/'Qto_").replaceAll("IFCWALL('", "IFCWALL(/*g*/'");
    const { stats } = new StepExporter(await parse(commented)).export({ schema: 'IFC4' });
    expect(stats.warnings).toContain(`Quantity 'Ratio' in 'Qto_Mixed' of #8 (${WALL}) and 1 more: 0.5 was left out, because IFC4 has no IfcQuantityNumber.`);
    expect(stats.warnings).toContain(`Quantity 'Only' in 'Qto_Only' of #8 (${WALL}): 3 was left out, because IFC4 has no IfcQuantityNumber.`);
  });

  it('a merge names a quantity added in the session, and keeps it when the merged file is IFC4X3', async () => {
    const store = await parse(file('IFC4', wall('IFC4')));
    const view = viewOf(store);
    view.setQuantity(8, 'Qto_New', 'Ratio', 0.5, QuantityType.Number);
    const merged = new MergedExporter([{ id: 'm', name: 'm', dataStore: store, mutationView: view }]);

    const older = await merged.exportAsync({ schema: 'IFC4' });
    expect(decode(older.content)).not.toContain('IFCQUANTITYNUMBER');
    expect(older.stats.warnings.filter((line) => line.includes("Quantity 'Ratio' in 'Qto_New'"))).toEqual([
      `m: Quantity 'Ratio' in 'Qto_New' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
    ]);

    const newer = await merged.exportAsync({ schema: 'IFC4X3' });
    expect(decode(newer.content)).toContain("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)");
    expect(newer.stats.warnings.some((line) => line.includes('IfcQuantityNumber'))).toBe(false);
  });

  it('names each model with one line per left-out quantity when two models share a wall (#15066)', async () => {
    const storeA = await parse(file('IFC4', wall('IFC4')));
    const storeB = await parse(file('IFC4', wall('IFC4')));
    const viewA = viewOf(storeA);
    const viewB = viewOf(storeB);
    viewA.setQuantity(8, 'Qto_New', 'Ratio', 0.5, QuantityType.Number);
    viewB.setQuantity(8, 'Qto_New', 'Ratio', 0.5, QuantityType.Number);

    const { stats } = await new MergedExporter([
      { id: 'a', name: 'a', dataStore: storeA, mutationView: viewA },
      { id: 'b', name: 'b', dataStore: storeB, mutationView: viewB },
    ]).exportAsync({ schema: 'IFC4' });

    expect(stats.warnings.filter((line) => line.includes('IfcQuantityNumber'))).toEqual([
      `a: Quantity 'Ratio' in 'Qto_New' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
      `b: Quantity 'Ratio' in 'Qto_New' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
    ]);

    // Same-named models receive qualified labels, matching other merge warnings.
    const sameName = await new MergedExporter([
      { id: 'a', name: 'Same', dataStore: storeA, mutationView: viewA },
      { id: 'b', name: 'Same', dataStore: storeB, mutationView: viewB },
    ]).exportAsync({ schema: 'IFC4' });

    expect(sameName.stats.warnings.filter((line) => line.includes('IfcQuantityNumber'))).toEqual([
      `Same (a): Quantity 'Ratio' in 'Qto_New' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
      `Same (b): Quantity 'Ratio' in 'Qto_New' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
    ]);
  });

  it('names each model and keeps one line per in-file quantity left out in sync and async merges (#15066)', async () => {
    const withInFile = file('IFC4X3', `${wall('IFC4X3')}
#10=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#11=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_File',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);`);
    const storeA = await parse(withInFile);
    const storeB = await parse(withInFile.replace('0OSuGGYUFyIf0LtE29OSuL', '1OSuGGYUFyIf0LtE29OSuL').replace('0OSuGGYUFyIf0LtE29OSuM', '1OSuGGYUFyIf0LtE29OSuM'));
    const merged = new MergedExporter([
      { id: 'a', name: 'a', dataStore: storeA },
      { id: 'b', name: 'b', dataStore: storeB },
    ]);

    for (const { stats } of [merged.export({ schema: 'IFC4' }), await merged.exportAsync({ schema: 'IFC4' })]) {
      expect(stats.warnings.filter((line) => line.includes('IfcQuantityNumber'))).toEqual([
        `a: Quantity 'Ratio' in 'Qto_File' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
        `a: Quantity 'Ratio' in 'Qto_File' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
        `b: Quantity 'Ratio' in 'Qto_File' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
        `b: Quantity 'Ratio' in 'Qto_File' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
      ]);
    }
  });

  it('uses the model id when a model name is empty or only spaces, for one and two models (#15066)', async () => {
    const withInFile = file('IFC4X3', `${wall('IFC4X3')}
#10=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_File',$,$,(#10));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);`);
    const storeA = await parse(withInFile);
    const storeB = await parse(withInFile.replace('0OSuGGYUFyIf0LtE29OSuL', '1OSuGGYUFyIf0LtE29OSuL').replace('0OSuGGYUFyIf0LtE29OSuM', '1OSuGGYUFyIf0LtE29OSuM'));

    for (const blank of ['', '   ']) {
      const single = await new MergedExporter([{ id: 'a', name: blank, dataStore: storeA }]).exportAsync({ schema: 'IFC4' });
      expect(single.stats.warnings.filter((line) => line.includes('IfcQuantityNumber'))).toEqual([
        `a: Quantity 'Ratio' in 'Qto_File' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
      ]);
    }

    const pair = await new MergedExporter([
      { id: 'a', name: '', dataStore: storeA },
      { id: 'b', name: '  ', dataStore: storeB },
    ]).exportAsync({ schema: 'IFC4' });
    expect(pair.stats.warnings.filter((line) => line.includes('IfcQuantityNumber'))).toEqual([
      `a: Quantity 'Ratio' in 'Qto_File' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
      `b: Quantity 'Ratio' in 'Qto_File' of #8 (${WALL}): 0.5 was left out, because IFC4 has no IfcQuantityNumber.`,
    ]);
  });
});

it('#14777 a quantity without an owner keeps the holder or its own record number', async () => {
  const store = await parse(file('IFC4X3', `#10=IFCQUANTITYNUMBER('Single',$,$,0.25,$);
#20=IFCQUANTITYNUMBER('Inside',$,$,0.75,$);
#21=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuN',$,'Area',$,$,(#20));`));
  const { stats } = new StepExporter(store).export({ schema: 'IFC4' });
  expect(stats.warningDetails).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'quantityAlone', params: { name: 'Single', value: '0.25', id: 10, schema: 'IFC4' } }),
    expect.objectContaining({ code: 'quantityHeld', params: { name: 'Inside', value: '0.75', holder: "'Area'", schema: 'IFC4' } }),
  ]));
});
