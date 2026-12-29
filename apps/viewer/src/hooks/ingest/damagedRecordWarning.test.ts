/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A damaged record is left out of the model, and the user must be told. When
 * the geometry workers index the file, the parser scans nothing itself, so what
 * the engine finds has to pass through every hand-over in between.
 *
 * Tests that write the engine's messages by hand can not see that the engine
 * uses another field name than the host reads. Here the real engine and the
 * worker's own code answer the host; only the thread is missing.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { IfcParser } from '@ifc-lite/parser';
import { IfcAPI, initSync } from '@ifc-lite/wasm';
import { CoordinateHandler } from '../../../../../packages/geometry/src/coordinate-handler.js';
import { processParallel } from '../../../../../packages/geometry/src/geometry-parallel.js';
import type { GeometryWorkerRequest } from '../../../../../packages/geometry/src/geometry-worker-protocol.js';
import { WorkerPrepass } from '../../../../../packages/geometry/src/worker-prepass.js';
import { forwardEntityIndexTo } from '../entityIndexHandoff.js';
import { createStepScanOutcome } from './stepScanOutcome.js';

const wasmPath = fileURLToPath(new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const skip = existsSync(wasmPath) ? false : 'Run pnpm build to supply the real WASM engine.';
const engine = skip ? undefined : new WebAssembly.Module(readFileSync(wasmPath));
if (engine) initSync({ module: engine });

const HEADER = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n"
  + "FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);\n";
const MB = 1024 * 1024;
/** From 8 MB on the host lets its workers scan the file in pieces. */
const LARGE = 9 * MB;
/** A record without its semicolon. */
const DAMAGED = "#900000=IFCWALL('0Wall90000000000000000',$,'W',$,$,$,$,$,$)\n";

/** A file of about `size` bytes, with a damaged record at each of the places `damagedAt`. */
function model(size: number, damagedAt: number[]): SharedArrayBuffer {
  const parts = [HEADER];
  let length = HEADER.length;
  const add = (part: string) => { parts.push(part); length += part.length; };
  const waiting = [...damagedAt];
  for (let id = 2; length < size; id++) {
    if (length >= waiting[0]) { waiting.shift(); add(DAMAGED); }
    add(`#${id}=IFCCARTESIANPOINT((${id}.,${id}.,${id}.));\n`);
  }
  add('ENDSEC;\nEND-ISO-10303-21;\n');
  const bytes = new TextEncoder().encode(parts.join(''));
  const shared = new SharedArrayBuffer(bytes.length);
  new Uint8Array(shared).set(bytes);
  return shared;
}

/** The kinds of scan the host asked for. */
let asked: string[];
/** The worker whose code runs now: its messages go to the host. */
let running: EngineWorker | undefined;
let api: IfcAPI;

/** A geometry worker that scans with the real engine and leaves out all that comes after. */
class EngineWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private ended = false;
  private readonly prepass = new WorkerPrepass();

  terminate(): void { this.ended = true; }

  postMessage(message: GeometryWorkerRequest): void {
    if (message.type !== 'scan-shard' && message.type !== 'prepass-streaming') return;
    asked.push(message.type);
    queueMicrotask(() => {
      if (this.ended) return;
      running = this;
      try {
        if (message.type === 'scan-shard') this.prepass.scan(api, message);
        else this.prepass.stream(api, message);
      } finally { running = undefined; }
    });
  }
}

const realGlobals = { Worker: Reflect.get(globalThis, 'Worker'), self: Reflect.get(globalThis, 'self') };
beforeEach(() => {
  asked = [];
  if (skip) return;
  api = new IfcAPI();
  Reflect.set(globalThis, 'Worker', EngineWorker);
  Reflect.set(globalThis, 'self', { postMessage: (data: unknown) => running?.onmessage?.({ data }) });
});
afterEach(() => {
  if (skip) return;
  Reflect.set(globalThis, 'Worker', realGlobals.Worker);
  Reflect.set(globalThis, 'self', realGlobals.self);
  api.free();
});

/** What the user is told after a load of `source` whose index comes from `workers` geometry workers. */
async function warnings(t: TestContext, source: SharedArrayBuffer, workers: number): Promise<string[]> {
  for (const level of ['log', 'warn'] as const) t.mock.method(console, level, () => {});
  const handoff = forwardEntityIndexTo(() => null);
  const stop = new AbortController();
  const load = processParallel(new Uint8Array(source), new CoordinateHandler(), undefined, source, {
    workerCountOverride: workers,
    workerWasm: engine,
    signal: stop.signal,
    onEntityIndex: (...index) => { handoff(...index); stop.abort(); }, // these workers do nothing more
  });
  for await (const _event of load) { /* only the index counts */ }
  const preScannedEntityIndex = handoff.getLatest();
  assert.ok(preScannedEntityIndex, 'the geometry workers handed over an index');

  const outcome = createStepScanOutcome('m.ifc');
  const store = await new IfcParser().parseColumnar(source, { preScannedEntityIndex, onDiagnostic: outcome.onDiagnostic });
  const seen: string[] = [];
  outcome.settle(store, message => seen.push(message));
  return seen;
}

function assertWarnsOnce(seen: string[]): void {
  assert.equal(seen.length, 1);
  assert.match(seen[0], /^m\.ifc loaded with missing records: /);
}

test('read whole: a damaged record warns the user once', { skip }, async t => {
  assertWarnsOnce(await warnings(t, model(20_000, [10_000, 15_000]), 1));
  assert.deepEqual(asked, ['prepass-streaming']);
});

test('read whole: a sound file loads without a warning', { skip }, async t => {
  assert.deepEqual(await warnings(t, model(20_000, []), 1), []);
  assert.deepEqual(asked, ['prepass-streaming']);
});

test('read in pieces: a damaged record in either piece warns the user once', { skip }, async t => {
  for (const damagedAt of [[MB], [7 * MB], [MB, 7 * MB]]) {
    asked = [];
    assertWarnsOnce(await warnings(t, model(LARGE, damagedAt), 2));
    assert.deepEqual(asked, ['scan-shard', 'scan-shard']);
  }
});

test('read in pieces: a sound file loads without a warning', { skip }, async t => {
  assert.deepEqual(await warnings(t, model(LARGE, []), 2), []);
  assert.deepEqual(asked, ['scan-shard', 'scan-shard']);
});
