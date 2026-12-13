/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { StyleFlatten } from './schema-style-flatten.js';
import { StructuralAxes } from './schema-converter-structural-axes.js';
import { StructuralDiagnostics } from './schema-converter-structural-diagnostics.js';
import { internalPropertySetIds } from './step-internal-pset-ids.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { StepExporter } from './step-exporter.js';

// #13370: ISO 10303-21 allows a comment on either side of an entity's `=`.
const HEADS = ['#7 /* id */=', '#7=/* type */'];
const text = (content: string | Uint8Array): string => typeof content === 'string' ? content : new TextDecoder().decode(content);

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
    const store = await parse(`#1=IFCPROJECT('2iFPi1Pg90_94gtQu544_Z',$,'Project',$,$,$,$,(#10),#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#5=IFCUNITASSIGNMENT((#2));
#6=IFCCARTESIANPOINT((0.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#6,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);
#37=IFCPROJECTEDCRS('EPSG:32760',$,$,$,$,$,#2);
${head.replace('#7', '#38')}IFCMAPCONVERSION(#10,#37,729011225.8823584,9063960607.644705,3000.,0.,1.,$);`);
    const { content } = new StepExporter(store).export({ schema: 'IFC4X3', normalizeMapUnitsToMetres: true });
    expect(text(content).split('\n').find(line => line.includes('IFCMAPCONVERSION'))).toContain(',729011.22588235');
  });

  it('normalizes a commented projected CRS head', async () => {
    const store = await parse(`#1=IFCPROJECT('2iFPi1Pg90_94gtQu544_Z',$,'Project',$,$,$,$,(#10),#5);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCUNITASSIGNMENT((#2));
#6=IFCCARTESIANPOINT((0.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#6,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);
${head.replace('#7', '#37')}IFCPROJECTEDCRS('EPSG:32633','Description','WGS84','EVRS2007','Transverse Mercator','33N',$);
#38=IFCMAPCONVERSION(#10,#37,504895.063,4509260.698,722.154,1.,0.,$);`);
    const { content } = new StepExporter(store).export({ schema: 'IFC4X3', normalizeVerticalDatumToEgm2008: true });
    expect(text(content)).toContain("'EPSG:3855'");
  });
});
