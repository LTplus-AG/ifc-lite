/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12692: the IFC2X3 pre-check of an IFC4 face set agrees with the export the caller runs. Only a whole,
 * unedited StepExporter export converts the set (#12565); a merged, partial or edited one refuses it.
 */
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';
import { analyzeConversionLoss } from './schema-conversion-loss-report.js';

const model = (schema: string, data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);

const CONTEXT = `#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#2),#5);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCUNITASSIGNMENT((#6));
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`;
// The face set precedes its point list, so the export's first refusal names the face set, not the point list.
const CUBE = `${CONTEXT}
#10=IFCTRIANGULATEDFACESET(#11,(((0.,0.,1.))),.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8)),$);
#11=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.)));
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#10));`;
const OTHER = CONTEXT.replace("'0YvctVUKr0kugbFTf53O9L',$,'P'", "'1YvctVUKr0kugbFTf53O9L',$,'Q'");
const REFUSED = /=IFCTRIANGULATEDFACESET\(/;

const faceSet = (store: IfcDataStore, sourcePrePasses?: boolean) => {
  const report = analyzeConversionLoss(store, 'IFC4', 'IFC2X3', { sourcePrePasses });
  return { report, entry: report.entries.find((e) => e.sourceType === 'IFCTRIANGULATEDFACESET') };
};

describe('the IFC2X3 pre-check of an IFC4 face set agrees with the export (#12692)', () => {
  it.each([
    ['a merge', async (store: IfcDataStore) => {
      const merge = new MergedExporter([
        { id: 'a', name: 'A', dataStore: await parse(model('IFC4', OTHER)) },
        { id: 'b', name: 'B', dataStore: store },
      ]);
      return () => merge.export({ schema: 'IFC2X3' });
    }],
    ['a partial export', (store: IfcDataStore) =>
      () => new StepExporter(store).export({ schema: 'IFC2X3', subsetEntityIds: new Set(store.entityIndex.byId.keys()) })],
    ['an edited export', async (store: IfcDataStore) => {
      const view = new MutablePropertyView(store.properties, 'm');
      new StoreEditor(store, view).setAttribute(1, 'Name', 'Edited');
      return () => new StepExporter(store, view).export({ schema: 'IFC2X3' });
    }],
  ])('%s converts no face set: the preview blocks it and the export refuses it', async (_, exporter) => {
    const store = await parse(model('IFC4', CUBE));
    const { report, entry } = faceSet(store, false);
    expect(report.hasBlocking).toBe(true);
    expect(entry).toMatchObject({ kind: 'blocked', expressIds: [10] });
    expect(report.describe().join('\n')).toContain('IFCTRIANGULATEDFACESET');
    expect(await exporter(store)).toThrow(REFUSED);
  });

  // The whole, unedited export that converts the set is pinned in schema-converter-tessellation.test.ts.
  it('control: the default and sourcePrePasses: true preview the conversion', async () => {
    const store = await parse(model('IFC4', CUBE));
    for (const preview of [faceSet(store), faceSet(store, true)]) {
      expect(preview.report.hasBlocking).toBe(false);
      expect(preview.entry).toMatchObject({ kind: 'lossy', targetType: 'IFCFACETEDBREP', droppedAttributes: ['Normals'], expressIds: [10] });
    }
  });
});
