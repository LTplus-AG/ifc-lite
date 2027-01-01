/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import type { IfcAPI } from '@ifc-lite/wasm';
import { scanFileShard } from './shard-file-scan.js';
import { assembleBlockedSource } from './shard-stitch-index.js';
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

function unpackU32Slices(packed: Uint32Array): Uint32Array[] {
  const out: Uint32Array[] = [];
  let pos = 0;
  while (pos < packed.length) {
    const len = packed[pos++];
    out.push(packed.slice(pos, pos + len));
    pos += len;
  }
  return out;
}

function makeMockApi(handlers: {
  stage0?: (slices: Uint32Array[]) => Uint32Array;
  stage1?: (slices: Uint32Array[]) => Record<string, unknown>;
  stage2?: (slices: Uint32Array[], scalars: Float64Array) => Record<string, unknown>;
  stage3?: (slices: Uint32Array[], scalars: Float64Array) => Record<string, unknown>;
} = {}) {
  const markedAbsent: number[][] = [];
  const installedIds: number[][] = [];
  const stageCalls: Record<number, Array<{ slices: Uint32Array[]; scalars: Float64Array }>> = { 0: [], 1: [], 2: [], 3: [], 4: [] };
  let beginHeader: Uint8Array | null = null;
  let ended = 0;
  const api = {
    sparseBegin: vi.fn((header: Uint8Array) => { beginHeader = header; }),
    sparseEnd: vi.fn(() => { ended++; }),
    sparseInstall: vi.fn((ids: Uint32Array) => { installedIds.push(Array.from(ids)); }),
    sparseMarkAbsent: vi.fn((ids: Uint32Array) => { markedAbsent.push(Array.from(ids)); }),
    sparseExpand: vi.fn((_ids: Uint32Array, _maxDepth: number) => new Uint32Array(0)),
    sparsePrepass: vi.fn((stage: number, packed: Uint32Array, scalars: Float64Array) => {
      const slices = unpackU32Slices(packed);
      stageCalls[stage].push({ slices, scalars });
      if (stage === 0) return handlers.stage0 ? handlers.stage0(slices) : new Uint32Array(0);
      if (stage === 1) {
        return handlers.stage1 ? handlers.stage1(slices) : {
          meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
          sparseFacts: { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
          rtcSampleCount: 50,
          rtcResolved: true,
          misses: new Uint32Array(0),
        };
      }
      if (stage === 2) {
        return handlers.stage2 ? handlers.stage2(slices, scalars) : {
          styles: { type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) },
          columns: { type: 'prepass-columns', referencedRepmaps: new Uint32Array(0), instantiatedTypeIds: new Uint32Array(0), mliElementIds: new Uint32Array(0), mliAxis: new Uint32Array(0), mliLayerCounts: new Uint32Array(0), mliDirectionSense: new Float64Array(0), mliOffset: new Float64Array(0), mliLayerMaterialIds: new Uint32Array(0), mliLayerThicknesses: new Float64Array(0) },
          misses: new Uint32Array(0),
        };
      }
      if (stage === 4) return undefined;
      return handlers.stage3 ? handlers.stage3(slices, scalars) : {
        typeJobIds: new Uint32Array(0),
        omittedTypeRecords: 0,
        misses: new Uint32Array(0),
      };
    }),
  };
  return { api: api as unknown as IfcAPI, raw: api, stageCalls, markedAbsent, installedIds, getBeginHeader: () => beginHeader, getEnded: () => ended };
}

describe('runSparsePrepass', () => {
  it('normalizes mixed-case STEP keywords, copies SAB header, includes IfcSite in RTC without double-emitting jobs, and respects disabledTypes', () => {
    // Mixed-case typeStrings as emitted by EntityScanner verbatim:
    // #1 IfcProject (code=2), #2 IfcSite (code=3 | 0x80 to test no double-push), #3 IfcWall (0x80, disabled),
    // #4 IfcSlab (0x80), #6 IfcRepresentationMap (0), #7 IfcWallType (0x40).
    const fixture = buildSourceAndIndex('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n', [
      { id: 1, text: '#1=IfcProject();\n', cls: 2, type: 'IfcProject' },
      { id: 2, text: '#2=IfcSite();\n', cls: 3 | 0x80, type: 'IfcSite' },
      { id: 3, text: '#3=IfcWall();\n', cls: 0x80, type: 'IfcWall' },
      { id: 4, text: '#4=IfcSlab();\n', cls: 0x80, type: 'IfcSlab' },
      { id: 6, text: '#6=IfcRepresentationMap();\n', cls: 0, type: 'IfcRepresentationMap' },
      { id: 7, text: '#7=IfcWallType();\n', cls: 0x40, type: 'IfcWallType' },
    ]);

    const { api, stageCalls, getBeginHeader, getEnded } = makeMockApi();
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

    // Stage 1 receives mixed-case IfcProject closure root, IfcSite record root + RTC candidate.
    const stage1Slices = stageCalls[1][0].slices;
    expect(Array.from(stage1Slices[0])).toEqual([1, 1, 1, 2, 6, 6, 0]); // hasProject, projectId, hasSite, siteId, total, unique, allowFallback
    expect(Array.from(stage1Slices[1])).toEqual([2, 3, 4]); // rtcCandidates includes IfcSite (#2) and disabled IfcWall (#3)
    expect(Array.from(stage1Slices[2])).toEqual([1]); // closureRoots
    expect(Array.from(stage1Slices[3])).toEqual([2]); // recordRoots
    expect(events.find((e) => e.type === 'sparse-facts')?.unsupported).toBeUndefined();

    // Stage 3 runs because mixed-case IfcRepresentationMap set hasRepresentationMap=true.
    expect(stageCalls[3]).toHaveLength(1);

    // Jobs contain IfcSite (#2) ONCE (no double-push) and IfcSlab (#4), with disabled IfcWall (#3) excluded.
    const jobEvents = events.filter((e) => e.type === 'jobs');
    const emittedIds: number[] = [];
    for (const je of jobEvents) {
      const arr = je.jobs as Uint32Array;
      for (let i = 0; i < arr.length; i += 3) emittedIds.push(arr[i]);
    }
    expect(emittedIds).toEqual([2, 4]);

    // Mixed-case IfcAnnotationFillArea fails closed immediately without emitting meta/styles/jobs/complete.
    const fillFixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', [
      { id: 1, text: '#1=IfcProject();\n', cls: 2, type: 'IfcProject' },
      { id: 5, text: '#5=IfcAnnotationFillArea();\n', cls: 0, type: 'IfcAnnotationFillArea' },
    ]);
    const fillMock = makeMockApi();
    const fillEvents: Record<string, unknown>[] = [];
    runSparsePrepass(fillMock.api, { type: 'prepass-streaming-sparse', ...fillFixture }, (evt) => fillEvents.push(evt));
    expect(fillMock.stageCalls[1]).toHaveLength(0);
    expect(fillEvents.map((e) => e.type)).toEqual(['sparse-facts']);
    expect(fillEvents[0].unsupported).toBe('annotation fill areas');
  });

  it('names every later IfcProject to Stage 1, so a file that mixes units goes to the whole-file pre-pass (#14634)', () => {
    const wall = { cls: 0x80, type: 'IFCWALL' }, project = { cls: 2, type: 'IFCPROJECT' };
    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', [
      { id: 1, text: '#1=IFCPROJECT();\n', ...project },
      { id: 2, text: '#2=IFCWALL();\n', ...wall },
      { id: 9, text: '#9=IFCPROJECT();\n', ...project },
      { id: 4, text: '#4=IFCWALL();\n', ...wall },
      { id: 6, text: '#6=IFCPROJECT();\n', ...project },
    ]);
    const facts = { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) };
    const { api, stageCalls } = makeMockApi({
      stage1: ([header]) => ({
        meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
        sparseFacts: header.length > 7 ? { ...facts, unsupported: 'projects in different units' } : facts,
        rtcSampleCount: 2, rtcResolved: false, misses: new Uint32Array(0),
      }),
    });
    const events: Record<string, unknown>[] = [];
    runSparsePrepass(api, { type: 'prepass-streaming-sparse', ...fixture }, (event) => events.push(event));

    // hasProject, projectId, hasSite, siteId, total, unique, allowFallback, then the later projects in file order.
    expect(Array.from(stageCalls[1][0].slices[0])).toEqual([1, 1, 0, 0, 5, 5, 0, 9, 6]);
    expect(events.map((event) => event.type)).toEqual(['sparse-facts']);
    expect(events[0].unsupported).toBe('projects in different units');
  });

  it.each([
    { disabledTypes: [], expectedJobIds: [5] },
    { disabledTypes: ['IFCWALLTYPE'], expectedJobIds: [] },
  ])('#13010 filters uninstantiated File-backed wall types in Stage 3 with disabledTypes=$disabledTypes', async ({ disabledTypes, expectedJobIds }) => {
    const fixture = buildSourceAndIndex('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n', [
      { id: 1, text: '#1=IFCCARTESIANPOINT((0.,0.,0.));\n', cls: 0, type: 'IFCCARTESIANPOINT' },
      { id: 2, text: '#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n', cls: 0, type: 'IFCAXIS2PLACEMENT3D' },
      { id: 3, text: "#3=IFCSHAPEREPRESENTATION($,'Body','Point',(#1));\n", cls: 0, type: 'IFCSHAPEREPRESENTATION' },
      { id: 4, text: '#4=IFCREPRESENTATIONMAP(#2,#3);\n', cls: 0, type: 'IFCREPRESENTATIONMAP' },
      { id: 5, text: "#5=IFCWALLTYPE('0000000000000000000005',$,'Wall',$,$,$,(#4),$,$,.NOTDEFINED.);\n", cls: 0x40, type: 'IFCWALLTYPE' },
    ]);
    const file = new File([new Uint8Array(fixture.source).slice(), 'ENDSEC;\nEND-ISO-10303-21;\n'], 'wall-type.ifc');
    const shard = await scanFileShard({
      scanEntityIndexShard: () => ({
        ids: fixture.fileIds, starts: fixture.fileStarts, lengths: fixture.fileLengths,
        classes: fixture.fileClasses, typeIndices: fixture.fileTypeIndices, typeStrings: fixture.typeStrings,
        oversizedIdStarts: new Uint32Array(0), handoff: -1,
      }),
    }, file, 0, file.size);
    if (!shard) throw new Error('The wall type fixture did not produce a File shard');
    const { blockedSource } = await assembleBlockedSource([shard], file.size);

    const { api, stageCalls } = makeMockApi({
      // With no instances or mapped items, the resolver emits each candidate.
      stage3: ([candidates]) => ({
        typeJobIds: candidates, omittedTypeRecords: 0, misses: new Uint32Array(0),
      }),
    });
    const events: Record<string, unknown>[] = [];
    runSparsePrepass(api, {
      type: 'prepass-streaming-sparse',
      ...fixture,
      source: blockedSource,
      disabledTypes,
    }, (event) => events.push(event));

    const jobs = events.filter((event) => event.type === 'jobs').map((event) => [...(event.jobs as Uint32Array)]);
    const [start, length] = [fixture.fileStarts[4], fixture.fileLengths[4]];
    expect(jobs).toEqual(expectedJobIds.map((id) => [id, start, start + length]));
    expect(stageCalls[3].flatMap(({ slices }) => [...slices[0]])).toEqual(expectedJobIds);
    expect(events.at(-1)).toEqual({ type: 'complete', totalJobs: expectedJobIds.length, omittedTypeRecords: 0 });
  });

  it('retries Stage 1, 2, and 3 after marking dangling absent references', () => {
    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', [
      { id: 1, text: '#1=IFCPROJECT();\n', cls: 2, type: 'IFCPROJECT' },
      { id: 2, text: '#2=IFCREPRESENTATIONMAP();\n', cls: 0, type: 'IFCREPRESENTATIONMAP' },
      { id: 3, text: '#3=IFCWALLTYPE();\n', cls: 0x40, type: 'IFCWALLTYPE' },
    ]);

    let s1Calls = 0, s2Calls = 0, s3Calls = 0;
    const { api, stageCalls, markedAbsent } = makeMockApi({
      stage1: () => {
        s1Calls++;
        return {
          meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
          sparseFacts: { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
          rtcSampleCount: 50,
          rtcResolved: s1Calls > 1,
          // First call reports only a dangling ID (#9999 not in index) so known.length === 0 && absent.length === 1.
          misses: s1Calls === 1 ? Uint32Array.of(9999) : new Uint32Array(0),
        };
      },
      stage2: () => {
        s2Calls++;
        return {
          styles: { type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) },
          columns: { type: 'prepass-columns', referencedRepmaps: new Uint32Array(0), instantiatedTypeIds: new Uint32Array(0), mliElementIds: new Uint32Array(0), mliAxis: new Uint32Array(0), mliLayerCounts: new Uint32Array(0), mliDirectionSense: new Float64Array(0), mliOffset: new Float64Array(0), mliLayerMaterialIds: new Uint32Array(0), mliLayerThicknesses: new Float64Array(0) },
          misses: s2Calls === 1 ? Uint32Array.of(8888) : new Uint32Array(0),
        };
      },
      stage3: () => {
        s3Calls++;
        return {
          typeJobIds: new Uint32Array(0),
          omittedTypeRecords: s3Calls >= 2 ? 1 : 0,
          misses: s3Calls === 1 ? Uint32Array.of(7777) : new Uint32Array(0),
        };
      },
    });

    const events: Record<string, unknown>[] = [];
    runSparsePrepass(api, { type: 'prepass-streaming-sparse', ...fixture }, (evt) => events.push(evt));

    // Each stage marks its absent dangling ID and retries so Rust reaches its misses.is_empty() diagnostics path.
    expect(markedAbsent).toEqual([[9999], [8888], [7777]]);
    expect(s1Calls).toBe(2);
    expect(stageCalls[1].map(({ slices }) => slices[0][6])).toEqual([0, 0]);
    expect(s2Calls).toBe(2);
    expect(s3Calls).toBe(2);
    expect(events.find((e) => e.type === 'complete')?.omittedTypeRecords).toBe(1);
  });

  it('#13010: zero RTC samples request whole-file placement bounds before later stages', () => {
    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', [
      { id: 1, text: '#1=IFCPROJECT();\n', cls: 2, type: 'IFCPROJECT' },
    ]);
    const reason = 'placement-bounds RTC fallback requires whole-file scan';
    const { api, stageCalls } = makeMockApi({
      stage1: ([header]) => ({
        sparseFacts: header[6] ? { unsupported: reason } : {},
        rtcSampleCount: 0, rtcResolved: false, misses: new Uint32Array(0),
      }),
    });
    const events: Record<string, unknown>[] = [];
    runSparsePrepass(api, { type: 'prepass-streaming-sparse', ...fixture }, (event) => events.push(event));
    expect(stageCalls[1].map(({ slices }) => slices[0][6])).toEqual([0, 1]);
    expect(stageCalls[2]).toHaveLength(0);
    expect(stageCalls[3]).toHaveLength(0);
    expect(events).toMatchObject([{ type: 'sparse-facts', unsupported: reason }]);
  });

  it('#13010: never reads RTC candidates beyond the 8192-row budget', () => {
    const records = Array.from({ length: 8400 }, (_, i) => ({
      id: i + 1, text: `#${i + 1}=IFCWALL();\n`, type: 'IFCWALL', cls: 0x80,
    }));
    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', records);
    const { api, stageCalls } = makeMockApi({
      stage1: () => ({ sparseFacts: {}, rtcSampleCount: 1, rtcResolved: false, misses: new Uint32Array(0) }),
    });
    const events: Record<string, unknown>[] = [];
    runSparsePrepass(api, { type: 'prepass-streaming-sparse', ...fixture }, (event) => events.push(event));
    expect(stageCalls[1].at(-1)?.slices[1]).toHaveLength(8192);
    expect(events).toMatchObject([{ type: 'sparse-facts', unsupported: 'sparse pre-pass RTC sample budget exhausted' }]);
  });

  it('refuses oversized (> 2 MiB) STEP headers via unsupportedReason instead of silently truncating', () => {
    const oversizedStart = 2 * 1024 * 1024 + 64;
    const sab = new SharedArrayBuffer(oversizedStart + 32);
    const { api, getBeginHeader } = makeMockApi();
    const events: Record<string, unknown>[] = [];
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
    }, (evt) => events.push(evt));

    expect(getBeginHeader()?.byteLength).toBe(0);
    expect(events.map((e) => e.type)).toEqual(['sparse-facts']);
    expect(events[0].unsupported).toBe('oversized header');
  });

  it('aborts fail-closed without emitting meta/styles/jobs or expanding extra RTC batches on Stage 1 refusal or retry-budget exhaustion across Stages 1-3', () => {
    // 1) Stage 1 refusal with > 64 geometry jobs must NOT expand extra RTC batches or emit placeholder meta.
    const manyRecords: Array<{ id: number; text: string; cls: number; type: string }> = [
      { id: 1, text: '#1=IFCPROJECT();\n', cls: 2, type: 'IFCPROJECT' },
    ];
    for (let i = 0; i < 80; i++) {
      manyRecords.push({ id: 100 + i, text: `#${100 + i}=IFCWALL();\n`, cls: 0x80, type: 'IFCWALL' });
    }
    const manyFixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', manyRecords);
    const s1Refuse = makeMockApi({
      stage1: () => ({
        meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
        sparseFacts: { type: 'sparse-facts', unsupported: 'missing IfcProject id requires whole-file unit resolution', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
        rtcSampleCount: 0,
        rtcResolved: false,
        misses: new Uint32Array(0),
      }),
    });
    const s1RefuseEvents: Record<string, unknown>[] = [];
    runSparsePrepass(s1Refuse.api, { type: 'prepass-streaming-sparse', ...manyFixture }, (evt) => s1RefuseEvents.push(evt));
    expect(s1Refuse.stageCalls[1]).toHaveLength(1);
    expect(s1Refuse.stageCalls[2]).toHaveLength(0);
    expect(s1RefuseEvents.map((e) => e.type)).toEqual(['sparse-facts']);
    expect(s1RefuseEvents[0].unsupported).toContain('missing IfcProject id');

    // 2) Persistent known misses exhausting MAX_STAGE_RETRIES in Stage 1, Stage 2, and Stage 3 each fail closed.
    const retryFixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', [
      { id: 1, text: '#1=IFCPROJECT();\n', cls: 2, type: 'IFCPROJECT' },
      { id: 2, text: '#2=IFCREPRESENTATIONMAP();\n', cls: 0, type: 'IFCREPRESENTATIONMAP' },
      { id: 3, text: '#3=IFCWALLTYPE();\n', cls: 0x40, type: 'IFCWALLTYPE' },
      { id: 4, text: '#4=IFCWALL();\n', cls: 0x80, type: 'IFCWALL' },
    ]);
    for (const stage of [1, 2, 3] as const) {
      const mock = makeMockApi({
        ...(stage === 1 ? {
          stage1: () => ({
            meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
            sparseFacts: { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
            rtcSampleCount: 50, rtcResolved: false, misses: Uint32Array.of(4),
          }),
        } : {}),
        ...(stage === 2 ? {
          stage2: () => ({
            styles: { type: 'styles', styleIds: new Uint32Array(0), styleColors: new Uint8Array(0), voidKeys: new Uint32Array(0), voidCounts: new Uint32Array(0), voidValues: new Uint32Array(0) },
            columns: { type: 'prepass-columns', referencedRepmaps: new Uint32Array(0), instantiatedTypeIds: new Uint32Array(0), mliElementIds: new Uint32Array(0), mliAxis: new Uint32Array(0), mliLayerCounts: new Uint32Array(0), mliDirectionSense: new Float64Array(0), mliOffset: new Float64Array(0), mliLayerMaterialIds: new Uint32Array(0), mliLayerThicknesses: new Uint32Array(0) },
            misses: Uint32Array.of(4),
          }),
        } : {}),
        ...(stage === 3 ? {
          stage3: () => ({ typeJobIds: new Uint32Array(0), omittedTypeRecords: 0, misses: Uint32Array.of(4) }),
        } : {}),
      });
      const evts: Record<string, unknown>[] = [];
      runSparsePrepass(mock.api, { type: 'prepass-streaming-sparse', ...retryFixture }, (evt) => evts.push(evt));
      expect(evts.map((e) => e.type)).toEqual(['sparse-facts']);
      expect(evts[0].unsupported).toContain(`Stage ${stage} exceeded retry budget`);
      expect(mock.stageCalls[4]).toHaveLength(0);
    }
  });

  it('installs the forward closure of a Stage 1 miss, so a reference chain deeper than the retry budget resolves in one retry (#13010)', () => {
    // The RTC vertex probe stops at the first uninstalled record, so with only the missed id installed each
    // reference level (rep -> mapped item -> map -> brep -> ... -> each polyloop point) cost one retry.
    const depth = 24; // > MAX_STAGE_RETRIES (16)
    const records: Array<{ id: number; text: string; cls: number; type: string }> = [
      { id: 1, text: '#1=IFCPROJECT();\n', cls: 2, type: 'IFCPROJECT' },
      { id: 2, text: '#2=IFCWALL();\n', cls: 0x80, type: 'IFCWALL' },
    ];
    for (let i = 0; i < depth; i++) records.push({ id: 100 + i, text: `#${100 + i}=IFCCARTESIANPOINT();\n`, cls: 0, type: 'IFCCARTESIANPOINT' });
    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', records);
    const installed = new Set<number>();
    const firstMissing = (): number | undefined => { for (let i = 0; i < depth; i++) if (!installed.has(100 + i)) return 100 + i; return undefined; };
    const mock = makeMockApi({
      stage1: () => {
        const miss = firstMissing();
        return {
          meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
          sparseFacts: { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
          rtcSampleCount: 50, rtcResolved: miss === undefined, misses: miss === undefined ? new Uint32Array(0) : Uint32Array.of(miss),
        };
      },
    });
    mock.raw.sparseInstall.mockImplementation((spans: Uint32Array) => { for (let i = 0; i < spans.length; i += 3) installed.add(spans[i]); });
    // Each chain record references the next one; the closure walk returns what is still uninstalled.
    mock.raw.sparseExpand.mockImplementation((walk: Uint32Array) => Uint32Array.from(
      Array.from(walk, (id) => id + 1).filter((id) => id < 100 + depth && !installed.has(id)),
    ));
    const events: Record<string, unknown>[] = [];
    runSparsePrepass(mock.api, { type: 'prepass-streaming-sparse', ...fixture }, (evt) => events.push(evt));
    expect(events.find((e) => typeof e.unsupported === 'string')).toBeUndefined();
    expect(mock.stageCalls[1]).toHaveLength(2);
    expect(installed.size).toBeGreaterThanOrEqual(depth);
  });

  it('caps the Stage 1 closure reads per load, so a huge sampled closure falls back to one level per retry and refuses (#13010)', () => {
    const depth = 24;
    const huge = `#101=IFCCARTESIANPOINTLIST3D(${'0'.repeat(33 * 1024 * 1024)});\n`; // past the 32 MiB closure cap on its own
    const records: Array<{ id: number; text: string; cls: number; type: string }> = [
      { id: 1, text: '#1=IFCPROJECT();\n', cls: 2, type: 'IFCPROJECT' },
      { id: 2, text: '#2=IFCWALL();\n', cls: 0x80, type: 'IFCWALL' },
    ];
    for (let i = 0; i < depth; i++) records.push({ id: 100 + i, text: i === 1 ? huge : `#${100 + i}=IFCCARTESIANPOINT();\n`, cls: 0, type: 'IFCCARTESIANPOINT' });
    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', records);
    const installed = new Set<number>();
    const firstMissing = (): number | undefined => { for (let i = 0; i < depth; i++) if (!installed.has(100 + i)) return 100 + i; return undefined; };
    const mock = makeMockApi({
      stage1: () => {
        const miss = firstMissing();
        return {
          meta: { type: 'meta', unitScale: 1, planeAngleToRadians: 1, rtcOffset: new Float64Array(3), needsShift: false },
          sparseFacts: { type: 'sparse-facts', preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0) },
          rtcSampleCount: 50, rtcResolved: miss === undefined, misses: miss === undefined ? new Uint32Array(0) : Uint32Array.of(miss),
        };
      },
    });
    mock.raw.sparseInstall.mockImplementation((spans: Uint32Array) => { for (let i = 0; i < spans.length; i += 3) installed.add(spans[i]); });
    mock.raw.sparseExpand.mockImplementation((walk: Uint32Array) => Uint32Array.from(
      Array.from(walk, (id) => id + 1).filter((id) => id < 100 + depth && !installed.has(id)),
    ));
    const events: Record<string, unknown>[] = [];
    runSparsePrepass(mock.api, { type: 'prepass-streaming-sparse', ...fixture }, (evt) => events.push(evt));
    expect(events.map((e) => e.unsupported).filter(Boolean)).toEqual(['sparse pre-pass Stage 1 exceeded retry budget']);
    expect(installed.has(101)).toBe(true);
    expect(installed.has(100 + depth - 1)).toBe(false);
  });

  it('schedules bare CLASS_SITE (3) from Rust shard classifier unless IFCSITE is disabled while always passing sitePos to Stage 1', () => {
    const step = [
      'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n',
      '#1=IFCPROJECT(\'0\',$,\'P\',$,$,$,$,$,$);\n',
      '#2=IFCSITE(\'1\',$,\'S\',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n',
      '#3=IFCWALL(\'2\',$,\'W\',$,$,$,$,$);\n',
    ];
    const text = step.join('');
    const bytes = new TextEncoder().encode(text);
    const sab = new SharedArrayBuffer(bytes.byteLength);
    new Uint8Array(sab).set(bytes);
    const s1 = text.indexOf('#1='), s2 = text.indexOf('#2='), s3 = text.indexOf('#3=');
    const l1 = step[1].length, l2 = step[2].length, l3 = step[3].length;
    const baseMsg: GeometryWorkerPrePassSparseMessage = {
      type: 'prepass-streaming-sparse',
      source: sab,
      sortedIds: Uint32Array.of(1, 2, 3),
      sortedStarts: Uint32Array.of(s1, s2, s3),
      sortedLengths: Uint32Array.of(l1, l2, l3),
      fileIds: Uint32Array.of(1, 2, 3),
      fileStarts: Uint32Array.of(s1, s2, s3),
      fileLengths: Uint32Array.of(l1, l2, l3),
      // Rust's `classify_with_geometry` emits bare PREPASS_CLASS_SITE (3) without 0x80 for ALL IfcSite rows.
      fileClasses: Uint8Array.of(2, 3, 0x80),
      fileTypeIndices: Uint16Array.of(0, 1, 2),
      typeStrings: ['IFCPROJECT', 'IFCSITE', 'IFCWALL'],
      totalRecords: 3,
    };
    const collectJobs = (evts: Record<string, unknown>[]) => evts.filter((e) => e.type === 'jobs').flatMap((e) => {
      const arr = e.jobs as Uint32Array;
      const ids: number[] = [];
      for (let i = 0; i < arr.length; i += 3) ids.push(arr[i]);
      return ids;
    });

    // Default: bare CLASS_SITE (3) populates Stage 1 sitePos AND schedules IfcSite as a geometry job.
    const enabled = makeMockApi();
    const enabledEvents: Record<string, unknown>[] = [];
    runSparsePrepass(enabled.api, baseMsg, (evt) => enabledEvents.push(evt));
    expect(enabled.stageCalls[1][0].slices[0][2]).toBe(1);
    expect(enabled.stageCalls[1][0].slices[0][3]).toBe(2);
    expect(collectJobs(enabledEvents)).toEqual([2, 3]);
    expect(enabledEvents.find((e) => e.type === 'complete')?.totalJobs).toBe(2);

    // Disabled IFCSITE: still populates Stage 1 sitePos for building rotation/RTC, but omits job #2.
    const disabled = makeMockApi();
    const disabledEvents: Record<string, unknown>[] = [];
    runSparsePrepass(disabled.api, { ...baseMsg, disabledTypes: ['IFCSITE'] }, (evt) => disabledEvents.push(evt));
    expect(disabled.stageCalls[1][0].slices[0][2]).toBe(1);
    expect(disabled.stageCalls[1][0].slices[0][3]).toBe(2);
    expect(collectJobs(disabledEvents)).toEqual([3]);
    expect(disabledEvents.find((e) => e.type === 'complete')?.totalJobs).toBe(1);
  });

  it('emits per-job mapped-item affinity after the first wave while assigning 0 to unique non-mapped products', async () => {
    const records: Array<{ id: number; text: string; cls: number; type: string }> = [
      { id: 1, text: "#1=IFCPROJECT('0',$,'P',$,$,$,$,$,$);\n", cls: 2, type: 'IFCPROJECT' },
      { id: 10, text: '#10=IFCREPRESENTATIONMAP(#2,#3);\n', cls: 0, type: 'IFCREPRESENTATIONMAP' },
      { id: 11, text: '#11=IFCREPRESENTATIONMAP(#2,#4);\n', cls: 0, type: 'IFCREPRESENTATIONMAP' },
      { id: 20, text: '#20=IFCMAPPEDITEM(/* map */#10,#5);\n', cls: 11, type: 'IFCMAPPEDITEM' },
      { id: 21, text: '#21=IFCMAPPEDITEM(#10,#6);\n', cls: 11, type: 'IFCMAPPEDITEM' },
      { id: 22, text: '#22=IFCMAPPEDITEM(#11,#7);\n', cls: 11, type: 'IFCMAPPEDITEM' },
      { id: 30, text: "#30=IFCSHAPEREPRESENTATION(#8,'Body','MappedRepresentation',(#20));\n", cls: 0, type: 'IFCSHAPEREPRESENTATION' },
      { id: 31, text: "#31=IFCSHAPEREPRESENTATION(#8,'Body','MappedRepresentation',(#21));\n", cls: 0, type: 'IFCSHAPEREPRESENTATION' },
      { id: 32, text: "#32=IFCSHAPEREPRESENTATION(#8,'Body','MappedRepresentation',(#22));\n", cls: 0, type: 'IFCSHAPEREPRESENTATION' },
      { id: 33, text: "#33=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#99));\n", cls: 0, type: 'IFCSHAPEREPRESENTATION' },
      { id: 40, text: '#40=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));\n', cls: 0, type: 'IFCPRODUCTDEFINITIONSHAPE' },
      { id: 41, text: '#41=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));\n', cls: 0, type: 'IFCPRODUCTDEFINITIONSHAPE' },
      { id: 42, text: '#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#32));\n', cls: 0, type: 'IFCPRODUCTDEFINITIONSHAPE' },
      { id: 43, text: '#43=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));\n', cls: 0, type: 'IFCPRODUCTDEFINITIONSHAPE' },
    ];
    // 1024 first-wave filler jobs so post-wave chunks carry affinity keys.
    for (let i = 0; i < 1024; i++) {
      const id = 100 + i;
      records.push({ id, text: `#${id}=IFCWALL('g',$,'w',$,$,#9,#43,$);\n`, cls: 0x80, type: 'IFCWALL' });
    }
    // Wave 2 (1024 jobs: mapped + unmapped) + Wave 3 (5 jobs: STEP PAGE \S\' escapes, repMap #11, unique)
    // so we prove multiple post-wave chunks each get independent exact-sized ArrayBuffers (not shared subarray).
    for (let i = 0; i < 1024; i++) {
      const id = 2000 + i;
      const pds = i % 2 === 0 ? '#40' : '#43';
      records.push({ id, text: `#${id}=IFCFURNISHINGELEMENT('g',$,'W2',$,$,#9,${pds},$);\n`, cls: 0x80, type: 'IFCFURNISHINGELEMENT' });
    }
    records.push(
      { id: 4001, text: "#4001=IFCFURNISHINGELEMENT('g',$,'Para \\S\\' 5',$,$,#9,#40,$);\n", cls: 0x80, type: 'IFCFURNISHINGELEMENT' },
      { id: 4002, text: "#4002=IFCFURNISHINGELEMENT('g',$,'5\\S\\'',$,$,#9,#41,$);\n", cls: 0x80, type: 'IFCFURNISHINGELEMENT' },
      { id: 4003, text: "#4003=IFCFURNISHINGELEMENT('g',$,'Chair ''(#99)'' /* , */',$,$,#9,#41,$);\n", cls: 0x80, type: 'IFCFURNISHINGELEMENT' },
      { id: 4004, text: "#4004=IFCFURNISHINGELEMENT('g',$,'Table',$,$,#9,#42,$);\n", cls: 0x80, type: 'IFCFURNISHINGELEMENT' },
      { id: 4005, text: "#4005=IFCWALL('g',$,'Unique',$,$,#9,#43,$);\n", cls: 0x80, type: 'IFCWALL' },
    );

    const fixture = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', records);
    const mock = makeMockApi();
    const events: Record<string, unknown>[] = [];
    runSparsePrepass(mock.api, { type: 'prepass-streaming-sparse', ...fixture, chunkSize: 1024 }, (evt) => events.push(evt));

    const jobEvents = events.filter((e) => e.type === 'jobs');
    expect(jobEvents.length).toBe(3);
    expect(jobEvents[0].affinity).toBeUndefined(); // first wave spreads without affinity
    const wave2Aff = jobEvents[1].affinity as Uint32Array;
    const wave3Aff = jobEvents[2].affinity as Uint32Array;
    expect(wave2Aff).toBeInstanceOf(Uint32Array);
    expect(wave3Aff).toBeInstanceOf(Uint32Array);
    expect(wave2Aff.length).toBe(1024);
    expect(wave3Aff.length).toBe(5);
    expect(wave2Aff.buffer).not.toBe(wave3Aff.buffer); // independent buffers (never shared full backing subarray)
    expect(wave2Aff.buffer.byteLength).toBe(wave2Aff.byteLength);
    expect(wave3Aff.buffer.byteLength).toBe(wave3Aff.byteLength);
    expect(wave3Aff[0]).toBeGreaterThan(0);
    expect(wave3Aff[0]).toBe(wave3Aff[1]); // STEP PAGE \S\' and 5\S\' both resolve repMap #10
    expect(wave3Aff[1]).toBe(wave3Aff[2]); // ordinary doubled quote + comment matches repMap #10
    expect(wave3Aff[3]).toBeGreaterThan(0);
    expect(wave3Aff[3]).not.toBe(wave3Aff[0]); // #4004 maps to repMap #11
    expect(wave3Aff[4]).toBe(0); // #4005 is non-mapped -> unique locality queue

    // Auxiliary memory budget overflow gracefully returns null (falls back to ordinary locality).
    const mod = await import('./worker-sparse-affinity.js');
    const starts = fixture.fileStarts, lengths = fixture.fileLengths, ids = fixture.fileIds;
    const mappedRows: number[] = [], shapeRows: number[] = [], pdsRows: number[] = [], jobRows: number[] = [];
    for (let r = 0; r < records.length; r++) {
      const t = records[r].type;
      if (t === 'IFCMAPPEDITEM') mappedRows.push(r);
      else if (t === 'IFCSHAPEREPRESENTATION') shapeRows.push(r);
      else if (t === 'IFCPRODUCTDEFINITIONSHAPE') pdsRows.push(r);
      else if (records[r].cls === 0x80) jobRows.push(r);
    }
    const rawBytes = new Uint8Array(fixture.source);
    const rawSource = { read: (o: number, l: number) => rawBytes.subarray(o, o + l) };
    expect(mod.computeAllSparseJobAffinities(rawSource, ids, starts, lengths, mappedRows, shapeRows, pdsRows, jobRows, 1024, { maxRelationshipPairs: 2 })).toBeNull();
    expect(mod.computeAllSparseJobAffinities(rawSource, ids, starts, lengths, mappedRows, shapeRows, pdsRows, jobRows, 1024, { maxScratchBytes: 16 })).toBeNull();

    // Mapped-item table entries count toward maxRelationshipPairs even when downstream shape/PDS pairs alone stay under budget.
    const mappedOnlyRecs = [
      { id: 1, text: '#1=IFCMAPPEDITEM(#10,#100);\n', cls: 0x02, type: 'IFCMAPPEDITEM' },
      { id: 2, text: '#2=IFCMAPPEDITEM(#11,#100);\n', cls: 0x02, type: 'IFCMAPPEDITEM' },
      { id: 3, text: '#3=IFCMAPPEDITEM(#12,#100);\n', cls: 0x02, type: 'IFCMAPPEDITEM' },
      { id: 20, text: "#20=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#1));\n", cls: 0x02, type: 'IFCSHAPEREPRESENTATION' },
      { id: 30, text: '#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));\n', cls: 0x02, type: 'IFCPRODUCTDEFINITIONSHAPE' },
      { id: 40, text: "#40=IFCFURNISHINGELEMENT('g',$,'A',$,$,#9,#30,$);\n", cls: 0x80, type: 'IFCFURNISHINGELEMENT' },
    ];
    const smallFix = buildSourceAndIndex('ISO-10303-21;\nDATA;\n', mappedOnlyRecs);
    const smallBytes = new Uint8Array(smallFix.source);
    const smallSource = { read: (o: number, l: number) => smallBytes.subarray(o, o + l) };
    // 3 mapped items + 1 shape pair + 1 PDS pair = 5 total entries (only 2 downstream shape/PDS pairs).
    expect(mod.computeAllSparseJobAffinities(smallSource, smallFix.fileIds, smallFix.fileStarts, smallFix.fileLengths, [0, 1, 2], [3], [4], [5], 0, { maxRelationshipPairs: 4 })).toBeNull();
    expect(mod.computeAllSparseJobAffinities(smallSource, smallFix.fileIds, smallFix.fileStarts, smallFix.fileLengths, [0, 1, 2], [3], [4], [5], 0, { maxRelationshipPairs: 5 })).not.toBeNull();
  });
});
