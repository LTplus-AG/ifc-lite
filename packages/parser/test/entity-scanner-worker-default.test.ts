/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pins the main-thread default worker-scan path for `scanIfcEntities` and
 * `IfcParser.parseColumnar`, `disableWorkerScan`, and fallback reporting when
 * the inline scan worker is missing or fails to start.
 *
 * Installs a global `Worker` / `Blob` / `URL`, so it lives in its own file and
 * restores all three in `afterEach`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser, scanIfcEntities, type EntityScanReport, type WasmScanApi } from '../src/index.js';

const IFC_SOURCE = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0Project',$,'Project',$,$,$,$,(#2),#3);",
  "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#4,$);",
  '#3=IFCUNITASSIGNMENT((#5));',
  '#4=IFCAXIS2PLACEMENT3D(#6,$,$);',
  '#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#6=IFCCARTESIANPOINT((0.,0.,0.));',
  "#7=IFCWALL('0Wall',$,'Wall',$,$,$,$,$,.NOTDEFINED.);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

function encodeSource(): ArrayBuffer {
  const bytes = new TextEncoder().encode(IFC_SOURCE);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function entitySpan(expressId: number): { start: number; length: number; line: number } {
  const start = IFC_SOURCE.indexOf(`#${expressId}=`);
  if (start < 0) throw new Error(`Fixture entity #${expressId} not found`);
  const end = IFC_SOURCE.indexOf(';', start) + 1;
  const line = IFC_SOURCE.slice(0, start).split('\n').length;
  return { start, length: end - start, line };
}

const globals = globalThis as Record<string, unknown>;
const originalWorker = globals.Worker;
const originalBlob = globals.Blob;
const originalURL = globals.URL;

afterEach(() => {
  vi.restoreAllMocks();
  globals.Worker = originalWorker;
  globals.Blob = originalBlob;
  if (originalURL === undefined) {
    delete globals.URL;
  } else {
    globals.URL = originalURL;
  }
});

function installFakeWorker(mode: 'succeed' | 'throw' | 'onerror'): { constructions: () => number } {
  let count = 0;
  globals.Blob = class {
    constructor(_parts: unknown[], _opts: unknown) {}
  };
  globals.URL = {
    createObjectURL: () => 'blob:fake-scan-worker',
  };

  const p1 = entitySpan(1);
  const p7 = entitySpan(7);

  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor(_url: string) {
      count++;
      if (mode === 'throw') {
        throw new Error('CSP blocked blob worker');
      }
    }
    postMessage(_msg: unknown) {
      if (mode === 'onerror') {
        this.onerror?.({ message: 'worker script failed' });
        return;
      }
      this.onmessage?.({
        data: {
          ids: new Uint32Array([1, 7]).buffer,
          offsets: new Uint32Array([p1.start, p7.start]).buffer,
          lengths: new Uint32Array([p1.length, p7.length]).buffer,
          lines: new Uint32Array([p1.line, p7.line]).buffer,
          typeIndices: new Uint16Array([0, 1]),
          typeStrings: ['IFCPROJECT', 'IFCWALL'],
          count: 2,
          oversizedIds: 0,
          malformedRecords: 0,
        },
      });
    }
    terminate() {}
  }

  globals.Worker = FakeWorker;
  return { constructions: () => count };
}

describe('default scan-worker path on main-thread entry points', () => {
  it('scanIfcEntities uses the scan worker by default and reports scanPath: worker', async () => {
    const { constructions } = installFakeWorker('succeed');

    const result = await scanIfcEntities(encodeSource());

    expect(constructions()).toBe(1);
    expect(result.scanPath).toBe('worker');
    expect(result.report.scanPath).toBe('worker');
    expect(result.entityRefs.map((r) => `${r.expressId}:${r.type}`)).toEqual([
      '1:IFCPROJECT',
      '7:IFCWALL',
    ]);
  });

  it('IfcParser.parseColumnar uses the scan worker by default and reports scanPath: worker', async () => {
    const { constructions } = installFakeWorker('succeed');
    const reports: EntityScanReport[] = [];

    const store = await new IfcParser().parseColumnar(encodeSource(), {
      onScanReport: (report) => reports.push(report),
    });

    expect(constructions()).toBe(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.scanPath).toBe('worker');
    expect(store.entityIndex.byType.get('IFCWALL')).toEqual([7]);
  });

  it('disableWorkerScan skips constructing the scan worker for both scanIfcEntities and IfcParser', async () => {
    const { constructions } = installFakeWorker('succeed');
    const reports: EntityScanReport[] = [];

    const scanResult = await scanIfcEntities(encodeSource(), { disableWorkerScan: true });
    await new IfcParser().parseColumnar(encodeSource(), {
      disableWorkerScan: true,
      onScanReport: (report) => reports.push(report),
    });

    expect(constructions()).toBe(0);
    expect(scanResult.scanPath).toBe('tokenizer');
    expect(reports).toHaveLength(1);
    expect(reports[0]?.scanPath).toBe('tokenizer');
  });

  it('reports and falls back to wasm or tokenizer when the scan worker throws or errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    installFakeWorker('throw');
    const diagnostics: string[] = [];
    const tokenizerResult = await scanIfcEntities(encodeSource(), {
      onDiagnostic: (msg) => diagnostics.push(msg),
    });
    expect(tokenizerResult.scanPath).toBe('tokenizer');
    expect(tokenizerResult.report.scanPath).toBe('tokenizer');
    expect(tokenizerResult.processed).toBe(7);
    expect(warnSpy).toHaveBeenCalledWith(
      '[IfcParser] Worker scan failed, falling back to main thread:',
      expect.any(Error),
    );
    expect(diagnostics.some((d) => d.includes('scan complete: entities=7'))).toBe(true);

    installFakeWorker('onerror');
    const wall = entitySpan(7);
    const wasmApi: WasmScanApi = {
      scanEntitiesFastBytes: () => [
        { expressId: 7, type: 'IFCWALL', byteOffset: wall.start, byteLength: wall.length, lineNumber: wall.line },
      ],
    };
    const reports: EntityScanReport[] = [];
    const store = await new IfcParser().parseColumnar(encodeSource(), {
      wasmApi,
      onScanReport: (report) => reports.push(report),
    });

    expect(reports).toHaveLength(1);
    expect(reports[0]?.scanPath).toBe('wasm');
    expect(store.entityIndex.byType.get('IFCWALL')).toEqual([7]);
    const workerFallbacks = warnSpy.mock.calls.filter(
      ([msg]) => msg === '[IfcParser] Worker scan failed, falling back to main thread:',
    );
    expect(workerFallbacks).toHaveLength(2);
    expect(String(workerFallbacks[0]?.[1])).toContain('CSP blocked blob worker');
    expect(String(workerFallbacks[1]?.[1])).toContain('worker script failed');
  });

  it('falls back cleanly and reports scanPath when Worker is missing', async () => {
    delete globals.Worker;
    const reports: EntityScanReport[] = [];

    const scanResult = await scanIfcEntities(encodeSource());
    expect(scanResult.scanPath).toBe('tokenizer');
    expect(scanResult.report.scanPath).toBe('tokenizer');
    expect(scanResult.processed).toBe(7);

    const store = await new IfcParser().parseColumnar(encodeSource(), {
      onScanReport: (report) => reports.push(report),
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]?.scanPath).toBe('tokenizer');
    expect(store.entityIndex.byType.get('IFCWALL')).toEqual([7]);
  });
});
