/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { asSourceBytes, CompactEntityIndexBuilder, IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StyleFlatten } from './schema-style-flatten.js';
import { StructuralAxes } from './schema-converter-structural-axes.js';
import { StructuralDiagnostics } from './schema-converter-structural-diagnostics.js';
import { internalPropertySetIds } from './step-internal-pset-ids.js';
import { getPropertyIdsInSet, type PropertySetContext } from './step-property-set-readers.js';
import { StepExporter } from './step-exporter.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import * as recordFrame from './step-record-frame.js';

// #13370: ISO 10303-21 allows a comment on either side of an entity's `=`.
const HEADS = ['#7 /* id */=', '#7=/* type */'];
const decode = (content: string | Uint8Array): string => typeof content === 'string' ? content : new TextDecoder().decode(content);

// Project, length unit #2 (given per case), assignment and model context.
const project = (unit: string): string => `#1=IFCPROJECT('2iFPi1Pg90_94gtQu544_Z',$,'Project',$,$,$,$,(#10),#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,${unit},.METRE.);
#5=IFCUNITASSIGNMENT((#2));
#6=IFCCARTESIANPOINT((0.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#6,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);
`;

async function parse(data: string): Promise<IfcDataStore> {
  const text = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;`;
  const bytes = new TextEncoder().encode(text);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}

describe.each(HEADS)('record head %s (#13370)', (head) => {
  it('flattens styles through a commented head', () => {
    const styles = StyleFlatten.fromRecords([head.replace('#7', '#2') + 'IFCPRESENTATIONSTYLEASSIGNMENT((#3,#4));']);
    expect(styles.apply(`${head}IFCSTYLEDITEM(#9,(#2),$);`)).toBe(`${head}IFCSTYLEDITEM(#9,(#3,#4),$);`);
  });

  it('keeps the trivia before the ; of a flattened record', () => {
    const styles = StyleFlatten.fromRecords(['#2=IFCPRESENTATIONSTYLEASSIGNMENT((#3,#4));']);
    expect(styles.apply(`${head}IFCSTYLEDITEM(#9,(#2),$) /* end */;`)).toBe(`${head}IFCSTYLEDITEM(#9,(#3,#4),$) /* end */;`);
  });

  it('names internal property sets from the first argument alone, whatever the later slots hold', async () => {
    const store = await parse(`${head}IFCWALL('0XciGbSFPUkgAKmWK4M6tc',$,$,$,$,$,$,$,1.E);`);
    const ctx = { dataStore: store, mutationView: null, isReadableSourceRef: () => true } as unknown as PropertySetContext;
    expect(internalPropertySetIds(ctx, 7, 'IfcLite_StoreyAttachment')).not.toBeNull();
  });

  it('reads a structural member axis through a commented head', () => {
    const axes = new StructuralAxes();
    axes.note('#80=IFCDIRECTION((0.,1.,0.));');
    axes.note("#90=IFCRELASSOCIATESPROFILEPROPERTIES('3Npn749xX3h8J7ezZM_AKg',#1,$,$,(#7),#81,$,#80);");
    expect(axes.axis(`${head}IFCSTRUCTURALCURVEMEMBER('0XciGbSFPUkgAKmWK4M6tc',#1,$,$,$,$,$,.RIGID_JOINED_MEMBER.);`)).toBe('#80');
  });

  it('reports a structural assignment through a commented head', () => {
    const diagnostics = new StructuralDiagnostics();
    diagnostics.inspect(7, `${head}IFCRELCONNECTSSTRUCTURALELEMENT('g',$,$,$,#2,#3);`, 'IFC2X3', 'IFC4');
    expect(diagnostics.warnings().join('\n')).toContain('IfcRelAssignsToProduct');
  });

  it('names internal property sets from a commented owner head', async () => {
    const store = await parse(`${head}IFCWALL('0XciGbSFPUkgAKmWK4M6tc',$,$,$,$,$,$,$,$);`);
    const ctx = { dataStore: store, mutationView: null, isReadableSourceRef: () => true } as unknown as PropertySetContext;
    expect(internalPropertySetIds(ctx, 7, 'IfcLite_StoreyAttachment')).not.toBeNull();
  });

  it('scales a map conversion with a commented head to metres', async () => {
    const store = await parse(`${project('.MILLI.')}#37=IFCPROJECTEDCRS('EPSG:32760',$,$,$,$,$,#2);
${head.replace('#7', '#38')}IFCMAPCONVERSION(#10,#37,729011225.8823584,9063960607.644705,3000.,0.,1.,$);`);
    const { content } = new StepExporter(store).export({ schema: 'IFC4X3', normalizeMapUnitsToMetres: true });
    expect(decode(content).split('\n').find(line => line.includes('IFCMAPCONVERSION'))).toContain(',729011.22588235');
  });

  it('normalizes a commented projected CRS head', async () => {
    const store = await parse(`${project('$')}${head.replace('#7', '#37')}IFCPROJECTEDCRS('EPSG:32633','Description','WGS84','EVRS2007','Transverse Mercator','33N',$);
#38=IFCMAPCONVERSION(#10,#37,504895.063,4509260.698,722.154,1.,0.,$);`);
    const { content } = new StepExporter(store).export({ schema: 'IFC4X3', normalizeVerticalDatumToEgm2008: true });
    expect(decode(content)).toContain("'EPSG:3855'");
  });

  it('renumbers an edited type-owned quantity set with a commented head', async () => {
    const store = await parse(`${project('$')}#30=IFCQUANTITYLENGTH('Length',$,$,2.,$);
${head.replace('#7', '#40')}IFCELEMENTQUANTITY('1ZpSdZsUv4MeR6CJtu81O_',$,'Qto_T',$,$,(#30));
#60=IFCWALLTYPE('02noD_fgv7DRHMvfv0SV01',$,'T',$,$,(#40),$,$,$,.SOLIDWALL.);`);
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
    view.setQuantityExtractor((id: number) => extractQuantitiesOnDemand(store, id));
    view.setQuantity(60, 'Qto_T', 'Length', 3, QuantityType.Length);
    const out = decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
    const set = /^#60=IFCWALLTYPE\([^)]*\(#(\d+)\)/m.exec(out)?.[1];
    expect(set).toBeDefined();
    expect(set).not.toBe('40');
    expect(out).toMatch(new RegExp(`^#${set}=IFCELEMENTQUANTITY\\(`, 'm'));
    expect(out).not.toMatch(/^#40\b/m);
  });
});

it.each(['/**/', '/* owner\n GlobalId */'])('preserves internal property set and relationship ids past %s (#13370)', async trivia => {
  const store = await parse(`#7/**/=IFCWALL(${trivia}'0XciGbSFPUkgAKmWK4M6tc',$,$,$,$,$,$,$,$);`);
  function exportIds() {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(7, 'IfcLite_StoreyAttachment', 'TopBinding', 'above');
    const out = decode(new StepExporter(store, view).export({ schema: 'IFC4X3', applyMutations: true }).content);
    return [...out.matchAll(/#\d+=IFC(?:PROPERTYSET|RELDEFINESBYPROPERTIES)\('([^']+)'/g)].map(match => match[1]);
  }
  const ids = exportIds();
  expect(ids).toHaveLength(2);
  expect(exportIds()).toEqual(ids);
});

it('reads property ids in a set whose text contains an undoubled apostrophe and semicolon (#13370 code review 2)', () => {
  const bytes = new TextEncoder().encode("#5=IFCPROPERTYSET('g',$,'Wall's; spec',$,(#1,#2));");
  const builder = new CompactEntityIndexBuilder(1);
  builder.add(5, 'IFCPROPERTYSET', 0, bytes.byteLength);
  const store = {
    fileSize: bytes.byteLength,
    schemaVersion: 'IFC4',
    entityCount: 1,
    parseTime: 0,
    source: asSourceBytes(bytes),
    entityIndex: { byId: builder.build(), byType: new Map([['IFCPROPERTYSET', [5]]]) },
  } as unknown as IfcDataStore;
  const ctx = {
    dataStore: store,
    mutationView: null,
    isReadableSourceRef: () => true,
  } as unknown as PropertySetContext;
  expect(getPropertyIdsInSet(ctx, 5)).toEqual([1, 2]);
});

it('keeps public skipStepTrivia and literalClosedCleanly to two arguments (#13370 code review round 2 finding 6)', () => {
  expect(skipStepTrivia.length).toBe(2);
  expect(Reflect.apply(skipStepTrivia, undefined, ['/* c */ x', 0, 0])).toBe(8);
  if ('literalClosedCleanly' in recordFrame && typeof recordFrame.literalClosedCleanly === 'function') {
    expect(recordFrame.literalClosedCleanly.length).toBe(2);
    expect(Reflect.apply(recordFrame.literalClosedCleanly, undefined, ["'a' /* c */ ,", 3, 0])).toBe(1);
  }
});
