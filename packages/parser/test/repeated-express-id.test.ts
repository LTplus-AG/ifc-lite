/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '../src/index.js';
import { plainStepModelBytes } from '../src/step-input.js';

const HEADER = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('minimal.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
].join('\n');

const BASE_RECORDS = [
  "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#20),#2);",
  '#2=IFCUNITASSIGNMENT((#10));',
  '#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
  '#21=IFCAXIS2PLACEMENT3D(#22,$,$);',
  '#22=IFCCARTESIANPOINT((0.,0.,0.));',
  '#31=IFCLOCALPLACEMENT($,#21);',
  '#41=IFCPRODUCTDEFINITIONSHAPE($,$,(#42));',
  "#42=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#43));",
  '#43=IFCEXTRUDEDAREASOLID(#44,#21,#47,1.);',
  '#44=IFCRECTANGLEPROFILEDEF(.AREA.,$,#45,1.,1.);',
  '#45=IFCAXIS2PLACEMENT2D(#46,$);',
  '#46=IFCCARTESIANPOINT((0.,0.));',
  '#47=IFCDIRECTION((0.,0.,1.));',
];

const WALL_50 = "#50=IFCWALL('0000000000000000000050',$,'First',$,$,#31,#41,$,$);";
const SLAB_50 = "#50=IFCSLAB('0000000000000000000051',$,'Last',$,$,#31,#41,$,$);";
const PROP_50 = "#50=IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(200.),$);";
const PROP_51 = "#51=IFCPROPERTYSINGLEVALUE('Height',$,IFCREAL(300.),$);";

function buildStepText(records: string[]): string {
  return `${HEADER}\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

function buildStep(records: string[]): Uint8Array {
  return new TextEncoder().encode(buildStepText(records));
}

function buildPreScanned(text: string): { ids: number[]; starts: number[]; lengths: number[]; types: string[] } {
  const ids: number[] = [];
  const starts: number[] = [];
  const lengths: number[] = [];
  const types: string[] = [];
  for (const match of text.matchAll(/^#(\d+)=([A-Z0-9_]+)\([^;]*;/gm)) {
    ids.push(Number(match[1]));
    starts.push(match.index);
    lengths.push(match[0].length);
    types.push(match[2]);
  }
  return { ids, starts, lengths, types };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('repeated STEP express ids keep only the last record and warn on load (#15456)', () => {
  it('drops the earlier wall #50, keeps only slab #50, and reports via onDiagnostic and console.warn', async () => {
    const bytes = buildStep([...BASE_RECORDS, WALL_50, SLAB_50]);
    const diagnostics: string[] = [];
    const warns: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
      warns.push(parts.map(String).join(' '));
    });

    const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
      disableWorkerScan: true,
      onDiagnostic: (m) => diagnostics.push(m),
    });

    expect(store.entityIndex.byType.get('IFCWALL')).toBeUndefined();
    expect(store.entityIndex.byType.get('IFCSLAB')).toEqual([50]);
    expect(store.entityCount).toBe(BASE_RECORDS.length + 1);
    expect(store.entities.getTypeName(50)).toBe('IfcSlab');
    expect(store.entities.getName(50)).toBe('Last');
    expect(store.entities.getGlobalId(50)).toBe('0000000000000000000051');

    const rowsFor50: number[] = [];
    for (let i = 0; i < store.entities.count; i++) {
      if (store.entities.expressId[i] === 50) rowsFor50.push(i);
    }
    expect(rowsFor50).toHaveLength(1);

    const scanDiag = diagnostics.filter((m) => m.startsWith('scan:') && m.includes('#50'));
    expect(scanDiag).toHaveLength(1);
    expect(scanDiag[0]).toContain('more than once');
    expect(scanDiag[0]).toContain('dropped');
    expect(warns.some((w) => w.includes('#50') && w.includes('more than once'))).toBe(true);
  });

  it('handles unsorted non-adjacent duplicates and multiple repeated ids', async () => {
    const wall60 = "#60=IFCWALL('0000000000000000000060',$,'Early60',$,$,#31,#41,$,$);";
    const beam60 = "#60=IFCBEAM('0000000000000000000061',$,'Late60',$,$,#31,#41,$,$);";
    const bytes = buildStep([WALL_50, wall60, ...BASE_RECORDS, beam60, SLAB_50]);
    const diagnostics: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
      disableWorkerScan: true,
      onDiagnostic: (m) => diagnostics.push(m),
    });

    expect(store.entityIndex.byType.get('IFCWALL')).toBeUndefined();
    expect(store.entityIndex.byType.get('IFCSLAB')).toEqual([50]);
    expect(store.entityIndex.byType.get('IFCBEAM')).toEqual([60]);
    expect(store.entities.getName(50)).toBe('Last');
    expect(store.entities.getName(60)).toBe('Late60');
    expect(store.entityCount).toBe(BASE_RECORDS.length + 2);

    const scanDiag = diagnostics.filter((m) => m.startsWith('scan:') && m.includes('more than once'));
    expect(scanDiag).toHaveLength(1);
    expect(scanDiag[0]).toContain('#50');
    expect(scanDiag[0]).toContain('#60');
  });

  it('deduplicates preScannedEntityIndex with lazyIndexes enabled', async () => {
    const text = buildStepText([...BASE_RECORDS, WALL_50, SLAB_50]);
    const bytes = new TextEncoder().encode(text);
    const { ids, starts, lengths } = buildPreScanned(text);

    const diagnostics: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
      disableWorkerScan: true,
      lazyIndexes: true,
      preScannedEntityIndex: {
        ids: Uint32Array.from(ids),
        starts: Uint32Array.from(starts),
        lengths: Uint32Array.from(lengths),
        oversizedIdCount: 0,
        malformedRecordCount: 0,
      },
      onDiagnostic: (m) => diagnostics.push(m),
    });

    expect(store.entityIndex.byType.get('IFCWALL')).toBeUndefined();
    expect(store.entityIndex.byType.get('IFCSLAB')).toEqual([50]);
    expect(store.entities.getTypeName(50)).toBe('IfcSlab');
    expect(diagnostics.some((m) => m.startsWith('scan:') && m.includes('#50'))).toBe(true);
  });

  it.each([false, true] as const)(
    'aligns preScannedEntityIndex lookup with source order when equal ids have reversed starts (withTypes=%s)',
    async (withTypes) => {
      const text = buildStepText([...BASE_RECORDS, WALL_50, SLAB_50]);
      const bytes = new TextEncoder().encode(text);
      const { ids, starts, lengths, types } = buildPreScanned(text);
      const n = ids.length;
      const slabStart = starts[n - 1];
      // Put the later SLAB #50 before the earlier WALL #50 so equal ids have descending starts.
      [starts[n - 2], starts[n - 1]] = [starts[n - 1], starts[n - 2]];
      [lengths[n - 2], lengths[n - 1]] = [lengths[n - 1], lengths[n - 2]];
      [types[n - 2], types[n - 1]] = [types[n - 1], types[n - 2]];

      const typeStrings: string[] = [];
      const typeMap = new Map<string, number>();
      const typeIndices = Uint16Array.from(types, (t) => {
        let idx = typeMap.get(t);
        if (idx === undefined) {
          idx = typeStrings.length;
          typeStrings.push(t);
          typeMap.set(t, idx);
        }
        return idx;
      });

      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
        disableWorkerScan: true,
        lazyIndexes: true,
        preScannedEntityIndex: {
          ids: Uint32Array.from(ids),
          starts: Uint32Array.from(starts),
          lengths: Uint32Array.from(lengths),
          ...(withTypes ? { typeIndices, typeStrings } : {}),
          oversizedIdCount: 0,
          malformedRecordCount: 0,
        },
      });

      expect(store.entityIndex.byType.get('IFCWALL')).toBeUndefined();
      expect(store.entityIndex.byType.get('IFCSLAB')).toEqual([50]);
      expect(store.entities.getTypeName(50)).toBe('IfcSlab');
      expect(store.entityIndex.byId.get(50)?.type.toUpperCase()).toBe('IFCSLAB');
      expect(store.entityIndex.byId.get(50)?.byteOffset).toBe(slabStart);
      expect(store.getEntity(50)?.type.toUpperCase()).toBe('IFCSLAB');
    },
  );

  it.each(['scan', 'preScanned'] as const)(
    'groups cross-partition repeat (wall -> property atom) in deferred index when deferPropertyAtomIndex=true (%s)',
    async (mode) => {
      const text = buildStepText([...BASE_RECORDS, WALL_50, PROP_50]);
      const bytes = new TextEncoder().encode(text);
      const pre = buildPreScanned(text);
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
        disableWorkerScan: true,
        deferPropertyAtomIndex: true,
        ...(mode === 'preScanned' ? {
          preScannedEntityIndex: {
            ids: Uint32Array.from(pre.ids),
            starts: Uint32Array.from(pre.starts),
            lengths: Uint32Array.from(pre.lengths),
            oversizedIdCount: 0,
            malformedRecordCount: 0,
          },
        } : {}),
      });

      expect(store.entityIndex.byType.get('IFCWALL')).toBeUndefined();
      expect(store.entityIndex.byId.get(50)).toBeUndefined();
      expect(store.deferredEntityIndex?.get(50)?.type.toUpperCase()).toBe('IFCPROPERTYSINGLEVALUE');
      expect(store.getEntity(50)?.type.toUpperCase()).toBe('IFCPROPERTYSINGLEVALUE');
    },
  );

  it.each(['scan', 'preScanned'] as const)(
    'groups cross-partition repeat (property atom -> wall) in primary index when deferPropertyAtomIndex=true (%s)',
    async (mode) => {
      const text = buildStepText([...BASE_RECORDS, PROP_50, WALL_50, PROP_51]);
      const bytes = new TextEncoder().encode(text);
      const pre = buildPreScanned(text);
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
        disableWorkerScan: true,
        deferPropertyAtomIndex: true,
        ...(mode === 'preScanned' ? {
          preScannedEntityIndex: {
            ids: Uint32Array.from(pre.ids),
            starts: Uint32Array.from(pre.starts),
            lengths: Uint32Array.from(pre.lengths),
            oversizedIdCount: 0,
            malformedRecordCount: 0,
          },
        } : {}),
      });

      expect(store.entityIndex.byType.get('IFCWALL')).toEqual([50]);
      expect(store.entityIndex.byId.get(50)?.type.toUpperCase()).toBe('IFCWALL');
      expect(store.deferredEntityIndex?.has(50)).toBe(false);
      expect(store.deferredEntityIndex?.get(51)?.type.toUpperCase()).toBe('IFCPROPERTYSINGLEVALUE');
      expect(store.getEntity(50)?.type.toUpperCase()).toBe('IFCWALL');
      expect(store.entities.getTypeName(50)).toBe('IfcWall');
      expect(store.entities.getName(50)).toBe('First');
    },
  );

  it('rejects repeated express ids in plainStepModelBytes so direct CLI exports route through the parser', async () => {
    const repeated = buildStep([...BASE_RECORDS, WALL_50, SLAB_50]);
    expect(await plainStepModelBytes(repeated)).toBeUndefined();

    const nonAdjacentRepeated = buildStep([...BASE_RECORDS, WALL_50, PROP_51, SLAB_50]);
    expect(await plainStepModelBytes(nonAdjacentRepeated)).toBeUndefined();

    const repeatFromPrefixAfterOutOfOrder = buildStep([
      ...BASE_RECORDS.slice(0, 3),
      PROP_51,
      ...BASE_RECORDS.slice(3),
      BASE_RECORDS[2],
    ]);
    expect(await plainStepModelBytes(repeatFromPrefixAfterOutOfOrder)).toBeUndefined();

    const clean = buildStep([...BASE_RECORDS, SLAB_50]);
    expect(await plainStepModelBytes(clean)).toEqual(clean);
  });

  it('keeps unordered unique express ids eligible for plainStepModelBytes', async () => {
    const unorderedUnique = buildStep([
      ...BASE_RECORDS.slice(0, 3),
      SLAB_50,
      ...BASE_RECORDS.slice(3),
      PROP_51,
    ]);
    expect(await plainStepModelBytes(unorderedUnique)).toEqual(unorderedUnique);
  });

  it('emits no repeated-id diagnostic or warning for a clean model with unique ids', async () => {
    const bytes = buildStep([...BASE_RECORDS, SLAB_50]);
    const diagnostics: string[] = [];
    const warns: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
      warns.push(parts.map(String).join(' '));
    });

    const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
      disableWorkerScan: true,
      onDiagnostic: (m) => diagnostics.push(m),
    });

    expect(store.entityIndex.byType.get('IFCSLAB')).toEqual([50]);
    expect(diagnostics.filter((m) => m.includes('more than once'))).toEqual([]);
    expect(warns.filter((w) => w.includes('more than once'))).toEqual([]);
  });
});
