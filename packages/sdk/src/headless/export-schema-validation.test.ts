/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createBimContext, type BimBackend } from '../index.js';
import { openModel } from '../headless.js';

const sampleIfc4 = new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);
const sampleIfc2x3 = new URL('../../../georef-check/fixtures/clean-ifc2x3-epset.ifc', import.meta.url);
const stepText = (step: string | Uint8Array): string =>
  typeof step === 'string' ? step : new TextDecoder().decode(step);
const schemaLine = (step: string | Uint8Array): string =>
  stepText(step).split('\n').find((l) => l.startsWith('FILE_SCHEMA(')) ?? '';

describe('SDK bim.export.ifc runtime schema validation', () => {
  it('refuses invalid or blank explicit schemas before calling backend export or download', () => {
    const ifcSpy = vi.fn(() => 'ISO-10303-21;');
    const downloadSpy = vi.fn();
    const backend = { export: { ifc: ifcSpy, download: downloadSpy, csv: vi.fn(), json: vi.fn() } } as never as BimBackend;
    const bim = createBimContext({ backend });
    for (const bad of ['BOGUS_SCHEMA', '', '   ', 'IFC4FOO', 'IFCX', null]) {
      expect(() => bim.export.ifc(undefined, { schema: bad as never, filename: 'out.ifc' })).toThrow(/unsupported target schema/);
      expect(() => bim.export.ifc([{ modelId: 'm', expressId: 1 }], { schema: bad as never })).toThrow(/unsupported target schema/);
    }
    expect(ifcSpy).not.toHaveBeenCalled();
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  it('validates explicit schemas on full and filtered headless exports while preserving untouched original schemas', async () => {
    const draft = new TextEncoder().encode(
      "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('d.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n"
      + "FILE_SCHEMA(('IFC4X4_DEV_20250101'));\nENDSEC;\nDATA;\n#1=IFCWALL('3wkd_mjInDCfOthy7w_A6V',$,'Wall',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n",
    );
    const plainIfc4 = new TextEncoder().encode(
      "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('p.ifc','2026-01-01T00:00:00',(''),(''),'','','');\n"
      + "FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n"
      + "#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n"
      + "#2=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#1,'P',$,$,$,$,$,$);\n"
      + "#3=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,.STANDARD.);\n"
      + "ENDSEC;\nEND-ISO-10303-21;\n",
    );
    const [m4, m2x3, mDraft, mPlain] = await Promise.all([
      openModel(readFileSync(sampleIfc4), { disableWorkerScan: true }),
      openModel(readFileSync(sampleIfc2x3), { disableWorkerScan: true }),
      openModel(draft, { disableWorkerScan: true }),
      openModel(plainIfc4, { disableWorkerScan: true }),
    ]);
    try {
      const wallRefs = m4.bim.query().byType('IfcWall').toArray().map((e) => e.ref);
      for (const bad of ['BOGUS_SCHEMA', '', '   ', 'IFCX']) {
        expect(() => m4.bim.export.ifc(undefined, { schema: bad as never, includeMutations: false }))
          .toThrow(/unsupported target schema/);
        expect(() => m4.bim.export.ifc(wallRefs, { schema: bad as never, includeMutations: false }))
          .toThrow(/unsupported target schema/);
        expect(() => m4.bim.export.ifc(undefined, { schema: bad as never })).toThrow(/unsupported target schema/);
        expect(() => m4.bim.export.ifc(wallRefs, { schema: bad as never })).toThrow(/unsupported target schema/);
        expect(() => m2x3.bim.export.ifc(undefined, { schema: bad as never })).toThrow(/unsupported target schema/);
      }
      expect(schemaLine(m2x3.bim.export.ifc())).toBe("FILE_SCHEMA(('IFC2X3'));");
      expect(schemaLine(mDraft.bim.export.ifc())).toBe("FILE_SCHEMA(('IFC4X4_DEV_20250101'));");
      expect(schemaLine(m2x3.bim.export.ifc(undefined, { schema: 'IFC4X3_ADD2' as never }))).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
      expect(schemaLine(m4.bim.export.ifc(wallRefs, { schema: 'IFC4X3_ADD2' as never }))).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
      expect(schemaLine(m4.bim.export.ifc(undefined, { schema: 'IFC2X3' }))).toBe("FILE_SCHEMA(('IFC2X3'));");
      expect(schemaLine(m4.bim.export.ifc(undefined, { schema: 'IFC5' as never }))).toBe("FILE_SCHEMA(('IFC5'));");

      const [firstWall] = wallRefs;
      expect(firstWall).toBeDefined();
      m4.bim.mutate.setProperty(firstWall, 'Pset_ExportTest', 'Marker', 'PendingEdit14354');
      expect(() => m4.bim.export.ifc(undefined, { schema: 'BOGUS_SCHEMA' as never, includeMutations: false }))
        .toThrow(/unsupported target schema/);
      // Partial/visibleOnly IFC2X3 exports do not run the whole-model tessellation pre-pass (#12565/#12692).
      expect(() => m4.bim.export.ifc(wallRefs, { schema: 'IFC2X3', includeMutations: false }))
        .toThrow(/Cannot convert #410=IFCCARTESIANPOINTLIST3D\(.*to IFC2X3: IFCCARTESIANPOINTLIST3D has no representation in IFC2X3/);
      const clean4x3 = m4.bim.export.ifc(wallRefs, { schema: 'IFC4X3_ADD2' as never, includeMutations: false });
      expect(schemaLine(clean4x3)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
      expect(stepText(clean4x3)).not.toContain('PendingEdit14354');
      const mutated4x3 = m4.bim.export.ifc(wallRefs, { schema: 'IFC4X3_ADD2' as never });
      expect(schemaLine(mutated4x3)).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
      expect(stepText(mutated4x3)).toContain('PendingEdit14354');
      expect(stepText(m4.bim.export.ifc())).toContain('PendingEdit14354');

      const plainWallRefs = mPlain.bim.query().byType('IfcWall').toArray().map((e) => e.ref);
      const [plainWall] = plainWallRefs;
      expect(plainWall).toBeDefined();
      mPlain.bim.mutate.setProperty(plainWall, 'Pset_ExportTest', 'Marker', 'PendingEditPlain2x3');
      const cleanPlain2x3 = mPlain.bim.export.ifc(plainWallRefs, { schema: 'IFC2X3', includeMutations: false });
      expect(schemaLine(cleanPlain2x3)).toBe("FILE_SCHEMA(('IFC2X3'));");
      expect(stepText(cleanPlain2x3)).toContain('IFCWALL(');
      expect(stepText(cleanPlain2x3)).not.toContain('PendingEditPlain2x3');
      const mutatedPlain2x3 = mPlain.bim.export.ifc(plainWallRefs, { schema: 'IFC2X3' });
      expect(schemaLine(mutatedPlain2x3)).toBe("FILE_SCHEMA(('IFC2X3'));");
      expect(stepText(mutatedPlain2x3)).toContain('PendingEditPlain2x3');
    } finally {
      m4.close(); m2x3.close(); mDraft.close(); mPlain.close();
    }
  });
});
