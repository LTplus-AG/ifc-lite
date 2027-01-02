/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeAll, describe, expect, it } from 'vitest';
import type { BimContext } from '@ifc-lite/sdk';
import { acquireQuickJSModule } from './quickjs-module.js';
import { createSandbox } from './sandbox.js';

// Above vitest's 10 s default for hooks: this file alone, with V8 coverage on,
// took 6 to 8 s on hosted runners. Still finite, so a hung import fails.
const COLD_LOAD_HOOK_TIMEOUT_MS = 30_000;

const EXPORT_ONLY = {
  model: false,
  query: false,
  viewer: false,
  mutate: false,
  store: false,
  lens: false,
  export: true,
  files: false,
} as const;

function stubIfcSdk(ifcImpl: () => unknown): BimContext {
  return {
    export: {
      ifc: () => ifcImpl(),
    },
  } as unknown as BimContext;
}

describe('bim.export.ifc binary Uint8Array marshaling (#15615)', () => {
  // `createSandbox` loads the QuickJS WASM and the whole bridge on first use.
  // Load both once here, so the first case does not pay for them out of its
  // own 5 s. Each case still creates and disposes its own runtime.
  beforeAll(async () => {
    await Promise.all([acquireQuickJSModule(), import('./bridge.js')]);
  }, COLD_LOAD_HOOK_TIMEOUT_MS);

  it('marshals a host Uint8Array as a genuine QuickJS Uint8Array with byteLength and subarray()', async () => {
    const sandbox = await createSandbox(stubIfcSdk(() => new Uint8Array([73, 70, 67])), {
      permissions: EXPORT_ONLY,
    });
    try {
      const result = await sandbox.eval(`
        const r = bim.export.ifc();
        const sub = r.subarray(0, 2);
        ({
          isUint8Array: r instanceof Uint8Array,
          isArray: Array.isArray(r),
          isArrayBuffer: r.buffer instanceof ArrayBuffer,
          byteOffset: r.byteOffset,
          byteLength: r.byteLength,
          length: r.length,
          bytes: Array.from(r),
          subIsUint8Array: sub instanceof Uint8Array,
          subBytes: Array.from(sub),
        });
      `, { typescript: false });
      expect(result.value).toEqual({
        isUint8Array: true,
        isArray: false,
        isArrayBuffer: true,
        byteOffset: 0,
        byteLength: 3,
        length: 3,
        bytes: [73, 70, 67],
        subIsUint8Array: true,
        subBytes: [73, 70],
      });
    } finally {
      sandbox.dispose();
    }
  });

  it('decodes a returned or console.log()ged Uint8Array as a byte list instead of an indexed object', async () => {
    const sandbox = await createSandbox(stubIfcSdk(() => new Uint8Array([73, 70, 67])), {
      permissions: EXPORT_ONLY,
    });
    try {
      // Direct return as script's last expression + console.log(r)
      const direct = await sandbox.eval(`
        const r = bim.export.ifc();
        console.log(r);
        r;
      `, { typescript: false });
      expect(direct.value).toEqual([73, 70, 67]);
      expect(direct.logs[0]?.args).toEqual([[73, 70, 67]]);

      // Even if guest tampers with prototype and global Uint8Array, captured intrinsic brand check still decodes it as a list.
      const tampered = await sandbox.eval(`
        const r2 = bim.export.ifc();
        Object.setPrototypeOf(r2, null);
        globalThis.Uint8Array = () => ({});
        r2;
      `, { typescript: false });
      expect(tampered.value).toEqual([73, 70, 67]);
    } finally {
      sandbox.dispose();
    }

    // Respects maxDumpDepth identically to plain arrays (empty allowed at 0, non-empty rejected at 0).
    const sandboxDepth0 = await createSandbox(stubIfcSdk(() => new Uint8Array([73])), {
      permissions: EXPORT_ONLY,
      limits: { maxDumpDepth: 0 },
    });
    try {
      await expect(sandboxDepth0.eval('bim.export.ifc()', { typescript: false }))
        .rejects.toThrow(/depth limit 0/);
      expect((await sandboxDepth0.eval('new Uint8Array(0)', { typescript: false })).value).toEqual([]);
    } finally {
      sandboxDepth0.dispose();
    }
  });

  it('copies only the viewed bytes for subarrays, pooled Node Buffers, SharedArrayBuffer views, and empty Uint8Array(0)', async () => {
    const backing = new Uint8Array([99, 73, 70, 67, 88]);
    const slice = backing.subarray(1, 4);
    const sandboxSub = await createSandbox(stubIfcSdk(() => slice), { permissions: EXPORT_ONLY });
    try {
      const res = await sandboxSub.eval(`
        const r = bim.export.ifc();
        ({
          isUint8Array: r instanceof Uint8Array,
          byteLength: r.byteLength,
          bufferByteLength: r.buffer.byteLength,
          bytes: Array.from(r),
        });
      `, { typescript: false });
      expect(res.value).toEqual({
        isUint8Array: true,
        byteLength: 3,
        bufferByteLength: 3,
        bytes: [73, 70, 67],
      });
    } finally {
      sandboxSub.dispose();
    }

    // Pooled / sliced Node Buffer shares an 8 KiB slab pool; Buffer.prototype.slice() is non-copying,
    // so marshaling must copy exact bytes without exposing the 8 KiB host slab.
    const pooledBuffer = Buffer.from('xxIFCyy').subarray(2, 5);
    expect(pooledBuffer.buffer.byteLength).toBeGreaterThan(pooledBuffer.byteLength);
    const sandboxBuf = await createSandbox(stubIfcSdk(() => pooledBuffer), { permissions: EXPORT_ONLY });
    try {
      const res = await sandboxBuf.eval(`
        const r = bim.export.ifc();
        ({
          isUint8Array: r instanceof Uint8Array,
          byteLength: r.byteLength,
          bufferByteLength: r.buffer.byteLength,
          bytes: Array.from(r),
        });
      `, { typescript: false });
      expect(res.value).toEqual({
        isUint8Array: true,
        byteLength: 3,
        bufferByteLength: 3,
        bytes: [73, 70, 67],
      });
    } finally {
      sandboxBuf.dispose();
    }

    // SharedArrayBuffer-backed subarray copies cleanly into a standalone QuickJS ArrayBuffer.
    const sab = new SharedArrayBuffer(5);
    new Uint8Array(sab).set([99, 73, 70, 67, 88]);
    const sabSlice = new Uint8Array(sab, 1, 3);
    const sandboxSab = await createSandbox(stubIfcSdk(() => sabSlice), { permissions: EXPORT_ONLY });
    try {
      const res = await sandboxSab.eval(`
        const r = bim.export.ifc();
        ({
          isUint8Array: r instanceof Uint8Array,
          byteLength: r.byteLength,
          bufferByteLength: r.buffer.byteLength,
          bytes: Array.from(r),
        });
      `, { typescript: false });
      expect(res.value).toEqual({
        isUint8Array: true,
        byteLength: 3,
        bufferByteLength: 3,
        bytes: [73, 70, 67],
      });
    } finally {
      sandboxSab.dispose();
    }

    const sandboxEmpty = await createSandbox(stubIfcSdk(() => new Uint8Array(0)), { permissions: EXPORT_ONLY });
    try {
      const res = await sandboxEmpty.eval(`
        const r = bim.export.ifc();
        ({ isUint8Array: r instanceof Uint8Array, byteLength: r.byteLength, bytes: Array.from(r) });
      `, { typescript: false });
      expect(res.value).toEqual({ isUint8Array: true, byteLength: 0, bytes: [] });
    } finally {
      sandboxEmpty.dispose();
    }
  });

  it('preserves string returns and returns null for detached or non-binary values', async () => {
    const sandboxStr = await createSandbox(stubIfcSdk(() => 'ISO-10303-21;'), { permissions: EXPORT_ONLY });
    try {
      const res = await sandboxStr.eval('bim.export.ifc()', { typescript: false });
      expect(res.value).toBe('ISO-10303-21;');
    } finally {
      sandboxStr.dispose();
    }

    const detached = new Uint8Array([1, 2, 3]);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    const sandboxDetached = await createSandbox(stubIfcSdk(() => detached), { permissions: EXPORT_ONLY });
    try {
      const res = await sandboxDetached.eval('bim.export.ifc()', { typescript: false });
      expect(res.value).toBeNull();
    } finally {
      sandboxDetached.dispose();
    }

    const sandboxInvalid = await createSandbox(stubIfcSdk(() => 123), { permissions: EXPORT_ONLY });
    try {
      const res = await sandboxInvalid.eval('bim.export.ifc()', { typescript: false });
      expect(res.value).toBeNull();
    } finally {
      sandboxInvalid.dispose();
    }
  });

  it('marshals async Promise<Uint8Array> and stays immune to globalThis.Uint8Array tampering', async () => {
    const sandbox = await createSandbox(stubIfcSdk(() => Promise.resolve(new Uint8Array([65, 66, 67]))), {
      permissions: EXPORT_ONLY,
    });
    try {
      const res = await sandbox.eval(`
        const RealUint8Array = Uint8Array;
        globalThis.Uint8Array = function Tampered() { throw new Error('tampered'); };
        (async () => {
          const r = await bim.export.ifc();
          return {
            isRealUint8Array: r instanceof RealUint8Array,
            byteLength: r.byteLength,
            tail: Array.from(r.subarray(1)),
          };
        })();
      `, { typescript: false });
      expect(res.value).toEqual({
        type: 'fulfilled',
        value: {
          isRealUint8Array: true,
          byteLength: 3,
          tail: [66, 67],
        },
      });
    } finally {
      sandbox.dispose();
    }
  });
});
