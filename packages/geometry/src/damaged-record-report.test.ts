/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A record that the engine drops as damaged must be in the parser's report when
 * the parser is handed the engine's index and scans nothing itself, for a file
 * read whole and in pieces.
 *
 * Nothing the engine says is written by hand here: tests that do so use the
 * names the host reads, and can not see that the engine sends other ones. The
 * real wasm and the worker's own code answer the host; only the thread is
 * missing. Skips when the wasm is not built (`bash scripts/build-wasm.sh`).
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { IfcAPI } from '@ifc-lite/wasm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { scanIfcEntities } from '../../parser/src/entity-scanner.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { processParallel } from './geometry-parallel.js';
import type { ProcessParallelOptions } from './geometry-parallel-options.js';
import type { GeometryWorkerRequest } from './geometry-worker-protocol.js';
import { collectMeshesViaPrePass } from './geometry-wasm-streaming.js';
import { WorkerPrepass } from './worker-prepass.js';

const WASM = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const built = existsSync(WASM);

const HEADER = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n"
  + "FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const MB = 1024 * 1024;
const SMALL = 50_000;
/** From 8 MB on, and with two workers, the host has a file read in pieces. */
const LARGE = 9 * MB;
/** A record without its semicolon. */
const DAMAGED = "#900000=IFCDOOR('damaged',$)\n";
/**
 * Whole, but a piece that begins inside its text takes that for damaged records. To such a piece the end of the text
 * begins another one; the apostrophe in the comment ends that, or the pieces do not fit and the file is read whole.
 */
const LONG_TEXT = `#900001=IFCDOOR('${'#77=IFCDOOR($) '.repeat(20_000)}'/*'*/,$);\n`;

/** A file of about `size` bytes with `extra` behind the first record that ends at `place` or later. */
function model(size: number, extra = '', place = 0): SharedArrayBuffer {
  const parts = [HEADER];
  let length = HEADER.length;
  let left = extra;
  for (let id = 1; length < size; id++) {
    const record = `#${id}=IFCORGANIZATION($,'${'x'.repeat(1000)}',$,$,$);\n`;
    parts.push(record);
    length += record.length;
    if (left && length >= place) {
      parts.push(left);
      length += left.length;
      left = '';
    }
  }
  parts.push('ENDSEC;\nEND-ISO-10303-21;\n');
  const bytes = new TextEncoder().encode(parts.join(''));
  const shared = new SharedArrayBuffer(bytes.length);
  new Uint8Array(shared).set(bytes);
  return shared;
}

let api: IfcAPI;
/* Route replies to the worker currently running the scan. */
let reply: ((data: unknown) => void) | undefined;
/** The kinds of scan that the host has asked for. */
let asked: string[];

/** A worker that scans with the real engine and leaves out everything that comes after. */
class RealScanWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private ended = false;
  private readonly prepass = new WorkerPrepass();

  terminate(): void {
    this.ended = true;
  }

  postMessage(message: GeometryWorkerRequest): void {
    if (message.type !== 'scan-shard' && message.type !== 'prepass-streaming') return;
    asked.push(message.type);
    queueMicrotask(() => {
      if (this.ended) return;
      reply = data => this.onmessage?.({ data });
      try {
        if (message.type === 'scan-shard') this.prepass.scan(api, message);
        else this.prepass.stream(api, message);
      } finally {
        reply = undefined;
      }
    });
  }
}

type HandedOver = Parameters<NonNullable<ProcessParallelOptions['onEntityIndex']>>;

/** What the host hands to the parser. */
async function handOver(shared: SharedArrayBuffer, workers: number): Promise<HandedOver> {
  const stop = new AbortController();
  let arrived: (given: HandedOver) => void;
  const index = new Promise<HandedOver>((resolve) => { arrived = resolve; });
  const load = processParallel(new Uint8Array(shared), new CoordinateHandler(), undefined, shared, {
    workerCountOverride: workers,
    signal: stop.signal,
    onEntityIndex: (...given) => arrived(given),
  });
  const ended = (async (): Promise<never> => {
    for await (const _event of load) { /* only the index counts */ }
    throw new Error('the load has ended without an index');
  })();
  try {
    return await Promise.race([index, ended]);
  } finally {
    // The rest of the load would wait for answers that these workers do not give.
    ended.catch(() => undefined);
    stop.abort();
  }
}

/** The parser's report on a file whose index comes from the host. */
async function reportOn(shared: SharedArrayBuffer, workers: number) {
  const [ids, starts, lengths, oversizedIdCount, malformedRecordCount] = await handOver(shared, workers);
  const lines: string[] = [];
  const { report } = await scanIfcEntities(shared, {
    disableWorkerScan: true,
    preScannedEntityIndex: { ids, starts, lengths, oversizedIdCount, malformedRecordCount },
    onDiagnostic: (line) => lines.push(line),
  });
  expect(report.scanPath).toBe('pre-scanned');
  // The viewer warns its user of a line that begins like this, and of no other one about damage.
  const warned = lines.some((line) => line.startsWith('scan: dropped '));
  return { damaged: report.malformedRecordDetected === true, warned };
}

describe.skipIf(!built)('a damaged record in the report of a parser that is handed the index', () => {
  beforeAll(async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(WASM) });
    api = new wasm.IfcAPI();
  });
  afterAll(() => api?.free());

  beforeEach(() => {
    asked = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
    vi.stubGlobal('Worker', RealScanWorker);
    vi.stubGlobal('self', { postMessage: (data: unknown) => reply?.(data) });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([false, true])('zero length conversion with a scheduled, unshaped wall = %s (#16104)', wall => {
    const bytes = new TextEncoder().encode(HEADER + `
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCUNITASSIGNMENT((#800));
#9=IFCPROJECT('0000000000000000000009',$,'Project',$,$,$,$,$,#8);
#800=IFCCONVERSIONBASEDUNIT(#803,.LENGTHUNIT.,'CUSTOM',#801);
#801=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#7);
#803=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
${wall ? "#100=IFCWALL('0000000000000000000100',$,'No shape',$,$,$,$,$,.NOTDEFINED.);" : ''}
ENDSEC;
END-ISO-10303-21;`);
    const bridge = { getApi: () => api, retireTrappedApi: () => false };
    const result = collectMeshesViaPrePass(bridge as never, new CoordinateHandler(), bytes);
    expect(result.meshes).toEqual([]);
    // WASM schedules IfcWall even without a shape. A bare project has no jobs.
    expect(vi.mocked(console.warn).mock.calls.map(String)).toEqual(wall
      ? [expect.stringMatching(/length unit.*no geometry/i)] : []);
  });

  it.each([
    ['', /empty/i],
    ['<html>not a model</html>', /IFC.*STEP/],
    ['PK\x03\x04', /IFCZIP.*unwrap/i],
  ] as const)('warns once after an empty scan of a wrong container in the real worker pre-pass (#16104) %s', (text, reason) => {
    const sharedBuffer = new TextEncoder().encode(text).buffer;
    new WorkerPrepass().stream(api, { type: 'prepass-streaming', sharedBuffer });
    expect(vi.mocked(console.warn).mock.calls.map(String)).toEqual([expect.stringMatching(reason)]);
  });

  it.each([250, 300])('keeps empty STEP quiet after %i leading spaces (#16104)', spaces => {
    const sharedBuffer = new TextEncoder().encode(' '.repeat(spaces) + HEADER + 'ENDSEC;\nEND-ISO-10303-21;').buffer;
    new WorkerPrepass().stream(api, { type: 'prepass-streaming', sharedBuffer });
    expect(console.warn).not.toHaveBeenCalled();
  });

  describe('a file read whole', () => {
    it.each([
      ['with a damaged record', model(SMALL, DAMAGED, SMALL / 2), true],
      ['without damage', model(SMALL), false],
    ])('%s', async (_name, shared, damaged) => {
      expect(await reportOn(shared, 1)).toEqual({ damaged, warned: damaged });
      expect(asked).toEqual(['prepass-streaming']);
    });
  });

  describe('a file read in two pieces', () => {
    it.each<[string, string, number, boolean]>([
      ['with a damaged record in the first', DAMAGED, 2 * MB, true],
      ['with a damaged record in the second', DAMAGED, 7 * MB, true],
      ['without damage', '', 0, false],
      ['without damage, the second begins inside a long text', LONG_TEXT, LARGE / 2 - 100_000, false],
    ])('%s', async (_name, extra, place, damaged) => {
      expect(await reportOn(model(LARGE, extra, place), 2)).toEqual({ damaged, warned: damaged });
      expect(asked).toEqual(['scan-shard', 'scan-shard']);
    });
  });
});
