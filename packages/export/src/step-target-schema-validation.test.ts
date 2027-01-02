/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { IfcParser, parseSourceHeader, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter, StepExporter, exportToStep, MergedExporter, exportIfcxToStep } from './index.js';

const enc = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);
const schemaLine = (step: string): string => step.split('\n').find((l) => l.startsWith('FILE_SCHEMA(')) ?? '';

const WALL_2X3 = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$);";
const WALL_4 = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,.STANDARD.);";
const sampleIfc4 = new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);
const sampleIfc2x3 = new URL('../../georef-check/fixtures/clean-ifc2x3-epset.ifc', import.meta.url);
const sampleIfcx = new URL('../../../apps/viewer/public/samples/hello-wall.ifcx', import.meta.url);
const INVALID: readonly unknown[] = ['BOGUS_SCHEMA', '', '   ', 'IFC4FOO', 'IFC4_BOGUS', 'IFCX', 'IFC4X4_DEV_20250101', 'ıfc4', null, 42];

const model = (token: string, body: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n`
  + `FILE_NAME('m.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');\n`
  + `FILE_SCHEMA(('${token}'));\nENDSEC;\nDATA;\n#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;

const parseText = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(enc(text), { disableWorkerScan: true });
const parseFile = (url: URL): Promise<IfcDataStore> => {
  const b = readFileSync(url);
  return new IfcParser().parseColumnar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), { disableWorkerScan: true });
};

describe('TS STEP and merged target schema validation', () => {
  it('rejects invalid and blank explicit targets before progress or output', async () => {
    const stores = await Promise.all([
      parseText(model('IFC2X3', WALL_2X3)), parseText(model('IFC4', WALL_4)),
      parseFile(sampleIfc4), parseFile(sampleIfc2x3),
    ]);
    for (const store of stores) {
      const step = new StepExporter(store);
      const merged = new MergedExporter([{ id: 'm', name: 'M', dataStore: store }]);
      for (const bad of INVALID) {
        const progress = vi.fn();
        expect(() => step.export({ schema: bad as never, preserveSource: true })).toThrow(/unsupported target schema/);
        await expect(step.exportAsync({ schema: bad as never, onProgress: progress })).rejects.toThrow(/unsupported target schema/);
        expect(() => step.exportPropertiesOnly({ schema: bad as never })).toThrow(/unsupported target schema/);
        expect(() => exportToStep(store, { schema: bad as never })).toThrow(/unsupported target schema/);
        expect(() => merged.export({ schema: bad as never, onProgress: progress })).toThrow(/unsupported target schema/);
        await expect(merged.exportAsync({ schema: bad as never, onProgress: progress })).rejects.toThrow(/unsupported target schema/);
        await expect(merged.exportBlobAsync({ schema: bad as never, onProgress: progress })).rejects.toThrow(/unsupported target schema/);
        expect(progress).not.toHaveBeenCalled();
      }
    }
  });

  it('preserves exact source FILE_SCHEMA and untouched DATA on implicit re-export', async () => {
    for (const [token, wall, stepImplicitWritable] of [
      ['IFC2X3_TC1', WALL_2X3, true], ['IFC4_ADD2_TC1', WALL_4, true], ['IFC4X3', WALL_4, true],
      ['IFC4X3_ADD2', WALL_4, true], ['IFC4X4_DEV_20250101', WALL_4, false], ['IFC5', WALL_4, true], ['CUSTOM_VENDOR_SCHEMA', WALL_4, false],
    ] as const) {
      const store = await parseText(model(token, wall));
      const want = `FILE_SCHEMA(('${token}'));`;
      if (stepImplicitWritable) {
        const stepOut = dec(new StepExporter(store).export({ schema: undefined }).content);
        expect(schemaLine(stepOut)).toBe(want);
        expect(stepOut).toContain(wall);
      } else {
        expect(() => new StepExporter(store).export({ schema: undefined })).toThrow(/schema/i);
      }
      for (const out of [
        exportToStep(store),
        dec(new MergedExporter([{ id: 'm', name: 'M', dataStore: store }]).export({ schema: undefined as never }).content),
      ]) {
        expect(schemaLine(out)).toBe(want);
        expect(out).toContain(wall);
      }
    }
  });

  it('supports valid target families, revision aliases, IFC5, IFC 4.4 draft, and exportIfcxToStep contracts', async () => {
    const [s2x3, s4, sDraft] = await Promise.all([
      parseText(model('IFC2X3', WALL_2X3)), parseFile(sampleIfc4), parseText(model('IFC4X4_DEV_20250101', WALL_4)),
    ]);
    for (const [target, want] of [
      ['IFC4', "FILE_SCHEMA(('IFC4'));"], [' ifc4 ', "FILE_SCHEMA(('IFC4'));"],
      ['IFC4X1', "FILE_SCHEMA(('IFC4X1'));"], ['IFC4X3', "FILE_SCHEMA(('IFC4X3_ADD2'));"],
      ['ifc4x3_add2', "FILE_SCHEMA(('IFC4X3_ADD2'));"], ['IFC5', "FILE_SCHEMA(('IFC5'));"],
    ] as const) {
      expect(schemaLine(exportToStep(s2x3, { schema: target as never }))).toBe(want);
      expect(schemaLine(dec(new MergedExporter([{ id: 'm', name: 'M', dataStore: s2x3 }]).export({ schema: target as never }).content))).toBe(want);
    }
    expect(schemaLine(exportToStep(s4, { schema: 'ifc2x3_tc1' as never }))).toBe("FILE_SCHEMA(('IFC2X3_TC1'));");
    expect(schemaLine(exportToStep(sDraft, { schema: 'IFC4X3_ADD2' }))).toBe("FILE_SCHEMA(('IFC4X4_DEV_20250101'));");
    expect(schemaLine(exportToStep(sDraft, { schema: 'IFC4' }))).toBe("FILE_SCHEMA(('IFC4'));");

    const ifcxBytes = readFileSync(sampleIfcx);
    for (const bad of ['BOGUS_SCHEMA', '', '   ', 'IFC5', 'IFCX']) {
      expect(() => exportIfcxToStep(ifcxBytes, { schema: bad as never })).toThrow(/unsupported target schema/);
    }
    expect(parseSourceHeader(exportIfcxToStep(ifcxBytes).content)?.schemaIdentifiers[0]).toBe('IFC4');
    const revision = exportIfcxToStep(ifcxBytes, { schema: 'IFC4_ADD2_TC1' });
    expect(revision.targetSchema).toBe('IFC4');
    expect(parseSourceHeader(revision.content)?.schemaIdentifiers[0]).toBe('IFC4_ADD2_TC1');
    for (const bad of ['IFC4X3_ADD2', 'IFC2X3', 'IFC5', 'bad', '', ' ']) {
      expect(() => exportIfcxToStep(ifcxBytes, { nativeSchema: bad as never })).toThrow(/unsupported target schema/);
      expect(() => exportIfcxToStep('invalid json', { schema: 'IFC4', nativeSchema: bad as never })).toThrow(/unsupported target schema/);
    }
    expect(schemaLine(dec(new MergedExporter([{ id: 'm', name: 'M', dataStore: s2x3 }])
      .export({ schema: 'IFC4X3_ADD2' }).content))).toBe("FILE_SCHEMA(('IFC4X3_ADD2'));");
  });

  it('rejects competing IFCX target options before reading the document (#14370)', () => {
    for (const schema of ['IFC4', 'IFC4_ADD2_TC1', 'IFC2X3'] as const) {
      expect(() => exportIfcxToStep('invalid json', { schema, nativeSchema: 'IFC4' }))
        .toThrow(/cannot specify both schema and nativeSchema/i);
    }
  });

  it('round-trips explicit IFC4X1 and IFC4X2 targets through preserved IFCX (#14370)', async () => {
    const source = readFileSync(sampleIfcx);
    for (const token of ['IFC4X1', 'IFC4X2', 'IFC4X2_ADD1'] as const) {
      const native = exportIfcxToStep(source, { schema: token });
      const fallback = exportIfcxToStep(source, { nativeSchema: token });
      expect(parseSourceHeader(fallback.content)?.schemaIdentifiers[0]).toBe(token);
      expect(parseSourceHeader(native.content)?.schemaIdentifiers[0]).toBe(token);
      const store = await parseText(dec(native.content));
      const preserved = new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false });
      const restored = exportIfcxToStep(preserved.content, { nativeSchema: 'IFC4' });
      expect(restored.targetSchema).toBe('IFC4');
      expect(parseSourceHeader(restored.content)?.schemaIdentifiers[0]).toBe(token);
      expect(() => exportIfcxToStep(preserved.content, { schema: 'IFC4X3' })).toThrow(/provenance/);
    }
  });

  it('reconciles valid IFC4X3 concrete facility downgrades while refusing invalid targets before output', async () => {
    for (const [facility, predefined] of [
      ['IFCBRIDGE', '.GIRDER.'], ['IFCROAD', '.USERDEFINED.'], ['IFCRAILWAY', '.NOTDEFINED.'], ['IFCMARINEFACILITY', '.QUAY.'],
    ] as const) {
      const store = await parseText(model('IFC4X3_ADD2', `#2=${facility}('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,${predefined});`));
      for (const bad of ['BOGUS_SCHEMA', '', '   ']) {
        expect(() => new StepExporter(store).export({ schema: bad as never })).toThrow(/unsupported target schema/);
        expect(() => new MergedExporter([{ id: 'm', name: 'M', dataStore: store }]).export({ schema: bad as never })).toThrow(/unsupported target schema/);
      }
      for (const target of ['IFC4', 'IFC2X3'] as const) {
        const stepOut = dec(new StepExporter(store).export({ schema: target }).content);
        expect(schemaLine(stepOut)).toBe(`FILE_SCHEMA(('${target}'));`);
        expect(stepOut).toContain("#2=IFCBUILDING('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,$,$,$);");
        const mergedOut = dec(new MergedExporter([{ id: 'm', name: 'M', dataStore: store }]).export({ schema: target }).content);
        expect(mergedOut).toContain("=IFCBUILDING('3wkd_mjInDCfOthy7w_A6V',#1,'Span',$,'Obj',$,$,'Long',.ELEMENT.,$,$,$);");
      }
    }
  });
});
