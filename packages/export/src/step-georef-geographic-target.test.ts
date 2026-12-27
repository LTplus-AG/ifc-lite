/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edits of a file whose IfcMapConversion targets an IfcGeographicCRS. A CRS
 * edit there could only reach an IfcProjectedCRS the conversion does not
 * reference (a new one, or an unrelated one in the file), so the export is
 * refused; an edit of the position alone is written as usual.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { leftOutDetail } from './export-warning-details.js';
import { isGeorefRefusal } from './step-coordinate-options.js';
import { StepExporter, type StepExportOptions } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Project',$,$,$,$,(#20),#30);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#2));
#70=IFCGEOGRAPHICCRS('EPSG:4326','WGS 84','WGS84',$,$,$);
#72=IFCMAPCONVERSION(#20,#70,8.54,47.37,400.,1.,0.,1.);
ENDSEC;
END-ISO-10303-21;
`;
/** An IfcProjectedCRS the conversion does not reference. */
const WITH_UNRELATED = SOURCE.replace('#72=', "#69=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,#2);\n#72=");
const REFUSAL = "Georeferencing was not exported: Cannot write the IfcProjectedCRS edit: the file's IfcMapConversion targets another coordinate reference system (such as an IfcGeographicCRS), which this export cannot edit or replace. Nothing was written.";

type GeorefMutations = NonNullable<StepExportOptions['georefMutations']>;
const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

async function exported(georefMutations: GeorefMutations, prepare?: (editor: StoreEditor) => void, options: Partial<StepExportOptions> = {}, source = SOURCE): Promise<string> {
  const store = await parse(source);
  const view = new MutablePropertyView(null, 'model');
  prepare?.(new StoreEditor(store, view));
  return new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4X3', georefMutations, ...options }).content);
}

describe('a map conversion onto an IfcGeographicCRS', () => {
  const position = { eastings: 2600000, northings: 1200000, orthogonalHeight: 400 };
  for (const [file, source] of [['no other CRS', SOURCE], ['an unrelated IfcProjectedCRS', WITH_UNRELATED]]) for (const [name, edit, options] of [
    ['a new CRS and position', { projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' }, mapConversion: position }],
    ['a height reference alone', { projectedCRS: { verticalDatum: 'EPSG:5728' } }],
    ['a planned edit', { projectedCRS: { name: 'EPSG:2056' }, mapConversion: position, sourceCrs: [20] }],
    ['a delta export', { projectedCRS: { name: 'EPSG:2056' } }, { deltaOnly: true }],
  ] as Array<[string, GeorefMutations, Partial<StepExportOptions>?]>) {
    it(`refuses the export with ${file} in the file: ${name}`, async () => {
      const error = await exported(edit, undefined, options, source).then((text) => `wrote ${/#\d+=IFCPROJECTEDCRS.*/.exec(text)?.[0]}`, (e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(REFUSAL);
      expect(leftOutDetail('line', error)).toEqual([{ code: 'georefDifferentTarget', message: 'line', editsLeftOut: true }]);
      expect(isGeorefRefusal(error)).toBe(true);
    });
  }

  it('still writes a position edit, which needs no IfcProjectedCRS', async () => {
    const text = await exported({ mapConversion: { eastings: 8.55 } });
    expect(text).toMatch(/#72=IFCMAPCONVERSION\(#20,#70,8\.55,47\.37,400\.,/);
    expect(text).not.toContain('IFCPROJECTEDCRS');
  });

  it('still writes a position edit beside an unrelated IfcProjectedCRS, and leaves that one alone', async () => {
    const text = await exported({ mapConversion: { eastings: 8.55 } }, undefined, {}, WITH_UNRELATED);
    expect(text).toMatch(/#72=IFCMAPCONVERSION\(#20,#70,8\.55,47\.37,400\.,/);
    expect(text).toContain("#69=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,#2);");
  });

  it('writes the CRS edit once the geographic CRS is deleted: the conversion takes the new one', async () => {
    const text = await exported({ projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' }, mapConversion: position }, (editor) => {
      expect(editor.removeEntity(70)).toBe(true);
    });
    const georef = extractGeoreferencingOnDemand(await parse(text));
    expect(georef?.projectedCRS?.name).toBe('EPSG:2056');
    expect(georef?.mapConversion).toMatchObject({ ...position, targetCRS: georef?.projectedCRS?.id });
  });

  // #14602: the reader takes the file's first CRS for such a conversion, which hides that the file links none.
  const dangling = (target: string, more = '') => WITH_UNRELATED.replace('#72=IFCMAPCONVERSION(#20,#70,', `${more}#72=IFCMAPCONVERSION(#20,${target},`);
  for (const target of ['$', '#999']) {
    it(`links a conversion whose TargetCRS is ${target} to the only CRS, which the edit changes`, async () => {
      const text = await exported({ projectedCRS: { name: 'EPSG:2056' } }, undefined, {}, dangling(target));
      expect(text).toMatch(/#69=IFCPROJECTEDCRS\('EPSG:2056',/);
      expect(text).toMatch(/#72=IFCMAPCONVERSION\(#20,#69,8\.54,47\.37,/);
    });
  }

  // Both STEP writers apply positional edits last, so the link would be replaced by the edit again.
  for (const target of [null, '#999']) {
    it(`refuses a CRS edit when the session set TargetCRS to ${target} by position, and links it when by name`, async () => {
      const source = dangling('#69'), edit = { projectedCRS: { name: 'EPSG:2056' } };
      const error = await exported(edit, (editor) => editor.setPositionalAttribute(72, 1, target), {}, source).then((text) => text, (e: unknown) => e);
      expect(isGeorefRefusal(error)).toBe(true);
      expect((error as Error).message).toContain('an edit by position');
      expect(leftOutDetail('line', error)).toEqual([{ code: 'georefPositionalTarget', message: 'line', editsLeftOut: true }]);
      const text = await exported(edit, (editor) => editor.setAttribute(72, 'TargetCRS', target ?? '$'), {}, source);
      expect(text).toMatch(/#72=IFCMAPCONVERSION\(#20,#69,8\.54,47\.37,/);
      // A position edit needs no CRS, and a live target set by position is edited as usual.
      expect(await exported({ mapConversion: { eastings: 8.55 } }, (editor) => editor.setPositionalAttribute(72, 1, target), {}, source)).toContain(`#72=IFCMAPCONVERSION(#20,${target ?? '$'},8.55,`);
      expect(await exported(edit, (editor) => editor.setPositionalAttribute(72, 1, '#69'), {}, source)).toMatch(/#69=IFCPROJECTEDCRS\('EPSG:2056',/);
    });
  }

  it('refuses a CRS edit when the conversion has no live target and the file has several CRS', async () => {
    const source = dangling('$', "#71=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#2);\n");
    const error = await exported({ projectedCRS: { verticalDatum: 'EPSG:5728' } }, undefined, {}, source).then(() => null, (e: unknown) => e);
    expect(isGeorefRefusal(error)).toBe(true);
    expect((error as Error).message).toContain('has several IfcProjectedCRS');
    expect(leftOutDetail('line', error)).toEqual([{ code: 'georefAmbiguousTarget', message: 'line', editsLeftOut: true }]);
    // Which CRS it is does not matter for a position edit.
    expect(await exported({ mapConversion: { eastings: 8.55 } }, undefined, {}, source)).toMatch(/#72=IFCMAPCONVERSION\(#20,\$,8\.55,/);
  });

  it('a merged export leaves the edit out and says why', async () => {
    const store = await parse(SOURCE);
    const result = await new MergedExporter([{ id: 'a', name: 'a.ifc', dataStore: store, georefMutations: { projectedCRS: { name: 'EPSG:2056' }, mapConversion: position } }])
      .exportAsync({ schema: 'IFC4X3' });
    expect(result.stats.warnings?.some((warning) => warning.includes(REFUSAL))).toBe(true);
    expect(result.stats.warningDetails).toContainEqual(expect.objectContaining({
      code: 'georefDifferentTarget', model: 'a.ifc', editsLeftOut: true,
    }));
    expect(new TextDecoder().decode(result.content)).not.toContain('EPSG:2056');
  });
});
