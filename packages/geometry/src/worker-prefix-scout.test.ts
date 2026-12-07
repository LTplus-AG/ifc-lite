/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { hasStepPrefix, selectScoutJobs, trimToStepRecord } from './worker-prefix-scout.js';
import { hasWarmGeometryWorker, prewarmGeometryWorkers, releaseWarmGeometryWorkers, startPrefixGeometryScout } from './scout.js';
import { standbyPool, takeWarmGeometryWorker } from './warm-geometry-standby.js';

describe('worker-prefix-scout helpers', () => {
  it('recognises STEP prefixes with BOM, leading whitespace, and comments', () => {
    const enc = new TextEncoder();
    expect(hasStepPrefix(enc.encode('ISO-10303-21;\nHEADER;'))).toBe(true);
    expect(hasStepPrefix(enc.encode('  /* comment */ ISO 10303-21;\n'))).toBe(true);
    expect(hasStepPrefix(new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('ISO-10303-21;')]))).toBe(true);
    expect(hasStepPrefix(enc.encode('<html>not step</html>'))).toBe(false);
    expect(hasStepPrefix(enc.encode('PK\x03\x04zip'))).toBe(false);
  });

  it('trims truncated buffers back to the last complete STEP record line', () => {
    const enc = new TextEncoder();
    const truncated = enc.encode('#1=IFCWALL(1);\n#2=IFCSLAB(2);\n#3=IFCBEAM(partial');
    const trimmed = trimToStepRecord(truncated);
    expect(new TextDecoder().decode(trimmed)).toBe('#1=IFCWALL(1);\n#2=IFCSLAB(2);\n');
  });

  it('trims CRLF STEP records cleanly', () => {
    const enc = new TextEncoder();
    const truncated = enc.encode('#1=IFCWALL(1);\r\n#2=IFCBEAM(cut');
    const trimmed = trimToStepRecord(truncated);
    expect(new TextDecoder().decode(trimmed)).toBe('#1=IFCWALL(1);\r\n');
  });

  it('selects evenly-strided void-free jobs up to maxJobs and backfills skipped slots', () => {
    // 6 jobs: ids 10..60, where 10 and 30 are void hosts
    const jobs = new Uint32Array([
      10, 0, 10,
      20, 10, 10,
      30, 20, 10,
      40, 30, 10,
      50, 40, 10,
      60, 50, 10,
    ]);
    const picked = selectScoutJobs(jobs, new Set([10, 30]), 3);
    const ids = [picked[0], picked[3], picked[6]];
    expect(picked.length).toBe(9);
    expect(ids.every((id) => id !== 10 && id !== 30)).toBe(true);
    expect(new Set(ids).size).toBe(3);
  });

  it('returns empty array when every job is a void host', () => {
    const jobs = new Uint32Array([10, 0, 5, 20, 5, 5]);
    expect(selectScoutJobs(jobs, new Set([10, 20]), 4).length).toBe(0);
  });

  it('filters standby workers by wasmUrl and terminates workers on cancel/release', async () => {
    let terminated = 0;
    const makeStub = () => ({ onmessage: null, onerror: null, postMessage() {}, terminate() { terminated++; } }) as unknown as Worker;
    releaseWarmGeometryWorkers();
    standbyPool.push({ worker: makeStub(), wasmUrl: '/custom.wasm', wasmInitialized: true, jitWarming: false, jitWarmed: true, ready: true });
    expect(hasWarmGeometryWorker()).toBe(true);
    expect(takeWarmGeometryWorker(true, undefined)).toBeNull();
    expect(takeWarmGeometryWorker(true, '/custom.wasm')).not.toBeNull();
    expect(hasWarmGeometryWorker()).toBe(false);

    standbyPool.push({ worker: makeStub(), wasmUrl: undefined, wasmInitialized: true, jitWarming: false, jitWarmed: false, ready: true });
    releaseWarmGeometryWorkers();
    expect(terminated).toBe(1);

    const handle = startPrefixGeometryScout(new Blob([]), { timeoutMs: 50 });
    expect(await handle.promise).toBeNull();

    // Cancel with an acquired pooled worker: handlers cleared and worker terminated exactly once.
    const origWorker = globalThis.Worker;
    let cancelTerminations = 0;
    const cancelStub = {
      onmessage: null as ((e: MessageEvent) => void) | null,
      onerror: null as ((e: ErrorEvent) => void) | null,
      postMessage() {},
      terminate() { cancelTerminations++; },
    };
    globalThis.Worker = class {} as unknown as typeof Worker;
    try {
      standbyPool.push({ worker: cancelStub as unknown as Worker, wasmUrl: '/cancel.wasm', wasmInitialized: true, jitWarming: false, jitWarmed: true, ready: true });
      const active = startPrefixGeometryScout(new Blob(['ISO-10303-21;\nEND-ISO-10303-21;']), { wasmUrl: '/cancel.wasm', timeoutMs: 5_000 });
      active.cancel();
      active.cancel();
      expect(await active.promise).toBeNull();
      expect(cancelStub.onmessage).toBeNull();
      expect(cancelStub.onerror).toBeNull();
      expect(cancelTerminations).toBe(1);
    } finally {
      globalThis.Worker = origWorker;
      releaseWarmGeometryWorkers();
    }
  });

  it('prewarms per-wasmUrl standby workers even when default-URL slots are full', async () => {
    const emptyWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const fakeModule = await WebAssembly.compile(emptyWasm);
    const posted: unknown[][] = [];
    const origWorker = globalThis.Worker;
    const g = globalThis as unknown as { __ifcLiteWasmBoot?: { url?: string; promise?: Promise<WebAssembly.Module | null> } };
    const origBoot = g.__ifcLiteWasmBoot;
    const customUrl = 'https://example.test/custom.wasm';
    class StubWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      messages: unknown[] = [];
      constructor() { posted.push(this.messages); }
      postMessage(msg: unknown) { this.messages.push(msg); }
      terminate() {}
    }
    try {
      releaseWarmGeometryWorkers();
      // Fill 4 default-URL workers first.
      for (let i = 0; i < 4; i++) {
        standbyPool.push({
          worker: new StubWorker() as unknown as Worker,
          wasmUrl: undefined,
          wasmInitialized: true,
          jitWarming: false,
          jitWarmed: i === 0,
          ready: true,
        });
      }
      posted.length = 0;
      globalThis.Worker = StubWorker as unknown as typeof Worker;
      g.__ifcLiteWasmBoot = { url: customUrl, promise: Promise.resolve(fakeModule) };

      const count = await prewarmGeometryWorkers(2, customUrl);
      expect(count).toBe(2);
      expect(posted.length).toBe(2);
      expect(posted[0].some((m) => (m as { type?: string }).type === 'warmup-inline')).toBe(true);
      expect(posted[1].some((m) => (m as { type?: string }).type === 'warmup-inline')).toBe(false);

      // Both custom-URL workers can be claimed while the 4 default-URL workers stay pooled.
      expect(takeWarmGeometryWorker(false, customUrl)).not.toBeNull();
      expect(takeWarmGeometryWorker(false, customUrl)).not.toBeNull();
      expect(takeWarmGeometryWorker(false, customUrl)).toBeNull();
      expect(standbyPool.length).toBe(4);
    } finally {
      releaseWarmGeometryWorkers();
      globalThis.Worker = origWorker;
      if (origBoot === undefined) delete g.__ifcLiteWasmBoot;
      else g.__ifcLiteWasmBoot = origBoot;
    }
  });
});
