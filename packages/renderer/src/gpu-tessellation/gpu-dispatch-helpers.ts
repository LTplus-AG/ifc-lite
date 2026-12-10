/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Low-level WebGPU compute buffer, timestamp query, binding-limit, and error-scope helpers. */

import { GPU_TESS_WORKGROUP, MAX_WG_X } from './types.js';

export function dispatchGrid(items: number): [number, number] {
  const groups = Math.ceil(Math.max(items, 1) / GPU_TESS_WORKGROUP);
  const wx = Math.min(groups, MAX_WG_X);
  return [wx, Math.ceil(groups / wx)];
}

export function createGpuDataBuffer(device: GPUDevice, data: ArrayBufferView | ArrayBuffer, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
  const size = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
  const buf = device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST });
  try {
    if (data.byteLength > 0) {
      const src = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (src.byteLength % 4 === 0) device.queue.writeBuffer(buf, 0, src);
      else { const padded = new Uint8Array(Math.ceil(src.byteLength / 4) * 4); padded.set(src); device.queue.writeBuffer(buf, 0, padded); }
    }
    return buf;
  } catch (error) { buf.destroy(); throw error; }
}

export function createGpuTimestampPair(device: GPUDevice, enabled?: boolean): { querySet: GPUQuerySet; resolveBuf: GPUBuffer; readBuf: GPUBuffer } | null {
  if (!enabled || !device.features?.has('timestamp-query')) return null;
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  let resolveBuf: GPUBuffer | undefined;
  try {
    resolveBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const readBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    return { querySet, resolveBuf, readBuf };
  } catch (error) { resolveBuf?.destroy(); querySet.destroy(); throw error; }
}

export function destroyGpuTimestampPair(ts: { querySet: GPUQuerySet; resolveBuf: GPUBuffer; readBuf: GPUBuffer } | null | undefined): void {
  if (!ts) return; ts.querySet.destroy(); ts.resolveBuf.destroy(); ts.readBuf.destroy();
}

export async function readGpuTimestampMs(ts: { querySet: GPUQuerySet; resolveBuf: GPUBuffer; readBuf: GPUBuffer } | null): Promise<number | null> {
  if (!ts) return null;
  try {
    await ts.readBuf.mapAsync(GPUMapMode.READ);
    const big = new BigUint64Array(ts.readBuf.getMappedRange().slice(0));
    ts.readBuf.unmap();
    return big[1]! >= big[0]! ? Number(big[1]! - big[0]!) / 1e6 : 0;
  } catch (error) {
    // swallow-ok: device loss or destroyed timestamp readback buffer returns null instead of an unhandled rejection
    void error; return null;
  } finally { destroyGpuTimestampPair(ts); }
}

export function assertStorageBindingLimit(device: GPUDevice, bytes: number, label: string): void {
  const maxBind = device.limits?.maxStorageBufferBindingSize;
  if (typeof maxBind === 'number' && maxBind > 0 && bytes > maxBind) throw new RangeError(`${label} (${bytes} B) exceeds device maxStorageBufferBindingSize (${maxBind} B)`);
}

/**
 * Wrap GPU resource creation + submit in `out-of-memory`, `internal`, and `validation` error scopes.
 * On async WebGPU error, `onAsyncError` runs automatically before `ready` resolves with the error.
 */
export function withGpuErrorScopes<T>(
  device: GPUDevice,
  work: () => T,
  onAsyncError?: (value: T) => void,
): { value: T; ready: Promise<GPUError | null> } {
  const hasScopes = typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function';
  if (hasScopes) {
    device.pushErrorScope('out-of-memory');
    device.pushErrorScope('internal');
    device.pushErrorScope('validation');
  }
  let value: T;
  try {
    value = work();
  } catch (error) {
    if (hasScopes) {
      const drop = (err: unknown) => { /* swallow-ok: synchronous dispatch error takes precedence */ void err; return null; };
      void device.popErrorScope().catch(drop);
      void device.popErrorScope().catch(drop);
      void device.popErrorScope().catch(drop);
    }
    throw error;
  }
  if (!hasScopes) return { value, ready: Promise.resolve(null) };
  const toGpuErr = (err: unknown): GPUError => ({ message: err instanceof Error ? err.message : String(err) });
  const valP = device.popErrorScope().catch(toGpuErr);
  const intP = device.popErrorScope().catch(toGpuErr);
  const oomP = device.popErrorScope().catch(toGpuErr);
  const ready = Promise.all([oomP, intP, valP]).then(([oom, internal, val]) => {
    const err = oom ?? internal ?? val ?? null;
    if (err) onAsyncError?.(value);
    return err;
  });
  return { value, ready };
}
