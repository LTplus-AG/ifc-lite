/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { hasStepPrefix, selectScoutJobs, trimToStepRecord } from './worker-prefix-scout.js';
import { hasWarmGeometryWorker, releaseWarmGeometryWorkers, startPrefixGeometryScout } from './scout.js';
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
  });
});
