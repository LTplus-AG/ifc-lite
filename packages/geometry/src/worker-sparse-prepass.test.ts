/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import type { IfcAPI } from '@ifc-lite/wasm';
import { runSparsePrepass, type GeometryWorkerPrePassSparseMessage } from './worker-sparse-prepass.js';

const encoder = new TextEncoder();

function buildSourceAndIndex(header: string, records: Array<{ id: number; text: string; cls: number; type: string }>) {
  const parts: Uint8Array[] = [encoder.encode(header)];
  let pos = parts[0].byteLength;
  const starts: number[] = [];
  const lengths: number[] = [];
  const typeStrings: string[] = [];
  const typeToIdx = new Map<string, number>();
  const typeIndices: number[] = [];

  for (const r of records) {
    const bytes = encoder.encode(r.text);
    starts.push(pos);
    lengths.push(bytes.byteLength);
    pos += bytes.byteLength;
    parts.push(bytes);
    let ti = typeToIdx.get(r.type);
    if (ti === undefined) {
      ti = typeStrings.length;
      typeStrings.push(r.type);
      typeToIdx.set(r.type, ti);
    }
    typeIndices.push(ti);
  }

  const sab = new SharedArrayBuffer(pos);
  const view = new Uint8Array(sab);
  let off = 0;
  for (const p of parts) { view.set(p, off); off += p.byteLength; }

  const order = records.map((_, i) => i).sort((a, b) => records[a].id - records[b].id);
  return {
    source: sab,
    sortedIds: Uint32Array.from(order.map((i) => records[i].id)),
    sortedStarts: Uint32Array.from(order.map((i) => starts[i])),
    sortedLengths: Uint32Array.from(order.map((i) => lengths[i])),
    fileIds: Uint32Array.from(records.map((r) => r.id)),
    fileStarts: Uint32Array.from(starts),
    fileLengths: Uint32Array.from(lengths),
    fileClasses: Uint8Array.from(records.map((r) => r.cls)),
    fileTypeIndices: Uint16Array.from(typeIndices),
    typeStrings,
    totalRecords: records.length,
  };
}

function makeMockApi(overrides: Partial<Record<string, unknown>> = {}) {
  const markedAbsent: number[][] = [];
  const installedIds: number[][] = [];
  let beginHeader: Uint8Array | null = null;
  let ended = 0;
  const api = {
    sparseBegin: vi.fn((header: Uint8Array) => { beginHeader = header; }),
    sparseEnd: vi.fn(() => { ended++; }),
    sparseInstall: vi.fn((ids: Uint32Array) => { installedIds.push(Array.from(ids)); }),
    sparseMarkAbsent: vi.fn((ids: Uint32Array) => { markedAbsent.push(Array.from(ids)); }),
    sparseExpand: vi.fn(() => new Uint32Array(0)),
    sparseExpandRecordAttrs: vi.fn(() => new Uint32Array(0)),
    sparsePrepassMetaAndFacts: vi.fn((..._args: unknown[]) => ({
      meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
      sparseFacts: { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
      rtcSampleCount: 1,
      rtcResolved: true,
      misses: new Uint32Array(0),
    })),
    sparsePrepassStylesAndColumns: vi.fn((..._args: unknown[]) => ({
      styles: { type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) },
      columns: { type: 'prepass-columns', referencedRepmaps: new Uint32Array(0), instantiatedTypeIds: new Uint32Array(0), mliElementIds: new Uint32Array(0), mliAxis: new Uint32Array(0), mliLayerCounts: new Uint32Array(0), mliDirectionSense: new Float64Array(0), mliOffset: new Float64Array(0), mliLayerMaterialIds: new Uint32Array(0), mliLayerThicknesses: new Float64Array(0) },
      misses: new Uint32Array(0),
    })),
    sparsePrepassTypeJobs: vi.fn((..._args: unknown[]) => ({
      typeJobIds: new Uint32Array(0),
      omittedTypeRecords: 0,
      misses: new Uint32Array(0),
    })),
    ...overrides,
  };
  return { api: api as unknown as IfcAPI, raw: api, markedAbsent, installedIds, getBeginHeader: () => beginHeader, getEnded: () => ended };
}

describe('runSparsePrepass', () => {
  it('normalizes mixed-case STEP keywords, copies SAB header, includes IfcSite in RTC without double-emitting jobs, and respects disabledTypes', () => {
    // Mixed-case typeStrings as emitted by EntityScanner verbatim:
    // #1 IfcProject (code=2), #2 IfcSite (code=3 | 0x80 to test no double-push), #3 IfcWall (0x80, disabled),
    // #4 IfcSlab (0x80), #5 IfcAnnotationFillArea (0), #6 IfcRepresentationMap (0), #7 IfcWallType (0x40).
    const fixture = buildSourceAndIndex('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n', [
      { id: 1, text: '#1=IfcProject();\n', cls: 2, type: 'IfcProject' },
      { id: 2, text: '#2=IfcSite();\n', cls: 3 | 0x80, type: 'IfcSite' },
      { id: 3, text: '#3=IfcWall();\n', cls: 0x80, type: 'IfcWall' },
      { id: 4, text: '#4=IfcSlab();\n', cls: 0x80, type: 'IfcSlab' },
      { id: 5, text: '#5=IfcAnnotationFillArea();\n', cls: 0, type: 'IfcAnnotationFillArea' },
      { id: 6, text: '#6=IfcRepresentationMap();\n', cls: 0, type: 'IfcRepresentationMap' },
      { id: 7, text: '#7=IfcWallType();\n', cls: 0x40, type: 'IfcWallType' },
    ]);

    const { api, raw, getBeginHeader, getEnded } = makeMockApi();
    const events: Record<string, unknown>[] = [];
    const msg: GeometryWorkerPrePassSparseMessage = {
      type: 'prepass-streaming-sparse',
      ...fixture,
      disabledTypes: ['IfcWall'],
    };

    runSparsePrepass(api, msg, (evt) => events.push(evt));

    // SAB-backed header view must be copied into an ArrayBuffer-backed Uint8Array before sparseBegin.
    expect(getBeginHeader()?.buffer).toBeInstanceOf(ArrayBuffer);
    expect(getEnded()).toBe(1);

    // Stage 1 receives mixed-case IfcProject closure root, IfcSite record root + RTC candidate, and annotation fill-area refusal.
    const stage1Args = raw.sparsePrepassMetaAndFacts.mock.calls[0];
    expect(stage1Args[0]).toBe(1); // projectId
    expect(stage1Args[1]).toBe(2); // siteId
    expect(Array.from(stage1Args[2] as Uint32Array)).toEqual([2, 3, 4]); // rtcCandidates includes IfcSite (#2) and disabled IfcWall (#3)
    expect(Array.from(stage1Args[3] as Uint32Array)).toEqual([1]); // closureRoots
    expect(Array.from(stage1Args[4] as Uint32Array)).toEqual([2]); // recordRoots
    expect(stage1Args[9]).toBe('annotation fill areas'); // unsupportedReason

    // Stage 3 runs because mixed-case IfcRepresentationMap set hasRepresentationMap=true.
    expect(raw.sparsePrepassTypeJobs).toHaveBeenCalledTimes(1);

    // Jobs contain IfcSite (#2) ONCE (no double-push) and IfcSlab (#4), with disabled IfcWall (#3) excluded.
    const jobEvents = events.filter((e) => e.type === 'jobs');
    const emittedIds: number[] = [];
    for (const je of jobEvents) {
      const arr = je.jobs as Uint32Array;
      for (let i = 0; i < arr.length; i += 3) emittedIds.push(arr[i]);
    }
    expect(emittedIds).toEqual([2, 4]);
  });

  it('retries Stage 1, 2, and 3 after marking dangling absent references and sets allowPlacementFallback when rtcSampleCount === 0', () => {
    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', [
      { id: 1, text: '#1=IFCPROJECT();\n', cls: 2, type: 'IFCPROJECT' },
      { id: 2, text: '#2=IFCREPRESENTATIONMAP();\n', cls: 0, type: 'IFCREPRESENTATIONMAP' },
      { id: 3, text: '#3=IFCWALLTYPE();\n', cls: 0x40, type: 'IFCWALLTYPE' },
    ]);

    let s1Calls = 0, s2Calls = 0, s3Calls = 0;
    const { api, raw, markedAbsent } = makeMockApi({
      sparsePrepassMetaAndFacts: vi.fn((...args: unknown[]) => {
        s1Calls++;
        const allowFallback = args[10] as boolean;
        return {
          meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
          sparseFacts: { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
          rtcSampleCount: 0,
          rtcResolved: allowFallback,
          // First call reports only a dangling ID (#9999 not in index) so known.length === 0 && absent.length === 1.
          misses: s1Calls === 1 ? Uint32Array.of(9999) : new Uint32Array(0),
        };
      }),
      sparsePrepassStylesAndColumns: vi.fn(() => {
        s2Calls++;
        return {
          styles: { type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) },
          columns: { type: 'prepass-columns', referencedRepmaps: new Uint32Array(0), instantiatedTypeIds: new Uint32Array(0), mliElementIds: new Uint32Array(0), mliAxis: new Uint32Array(0), mliLayerCounts: new Uint32Array(0), mliDirectionSense: new Float64Array(0), mliOffset: new Float64Array(0), mliLayerMaterialIds: new Uint32Array(0), mliLayerThicknesses: new Float64Array(0) },
          misses: s2Calls === 1 ? Uint32Array.of(8888) : new Uint32Array(0),
        };
      }),
      sparsePrepassTypeJobs: vi.fn(() => {
        s3Calls++;
        return {
          typeJobIds: new Uint32Array(0),
          omittedTypeRecords: s3Calls >= 2 ? 1 : 0,
          misses: s3Calls === 1 ? Uint32Array.of(7777) : new Uint32Array(0),
        };
      }),
    });

    const events: Record<string, unknown>[] = [];
    runSparsePrepass(api, { type: 'prepass-streaming-sparse', ...fixture }, (evt) => events.push(evt));

    // Each stage marks its absent dangling ID and retries so Rust reaches its misses.is_empty() diagnostics path.
    expect(markedAbsent).toEqual([[9999], [8888], [7777]]);
    expect(s1Calls).toBe(3); // call 1: dangling #9999 -> call 2: misses empty, rtcSampleCount=0 -> call 3: allowPlacementFallback=true
    expect(raw.sparsePrepassMetaAndFacts.mock.calls[2][10]).toBe(true);
    expect(s2Calls).toBe(2);
    expect(s3Calls).toBe(2);
    expect(events.find((e) => e.type === 'complete')?.omittedTypeRecords).toBe(1);
  });

  it('refuses oversized (> 2 MiB) STEP headers via unsupportedReason instead of silently truncating', () => {
    const oversizedStart = 2 * 1024 * 1024 + 64;
    const sab = new SharedArrayBuffer(oversizedStart + 32);
    const { api, raw, getBeginHeader } = makeMockApi();
    runSparsePrepass(api, {
      type: 'prepass-streaming-sparse',
      source: sab,
      sortedIds: Uint32Array.of(1),
      sortedStarts: Uint32Array.of(oversizedStart),
      sortedLengths: Uint32Array.of(16),
      fileIds: Uint32Array.of(1),
      fileStarts: Uint32Array.of(oversizedStart),
      fileLengths: Uint32Array.of(16),
      fileClasses: Uint8Array.of(2),
      fileTypeIndices: Uint16Array.of(0),
      typeStrings: ['IFCPROJECT'],
      totalRecords: 1,
    }, () => {});

    expect(getBeginHeader()?.byteLength).toBe(0);
    expect(raw.sparsePrepassMetaAndFacts.mock.calls[0][9]).toBe('oversized header');
  });
});
