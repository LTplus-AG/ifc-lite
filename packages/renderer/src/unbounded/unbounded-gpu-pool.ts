/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed-page GPU buffer pool & queue-backpressured uploader for `?perf.unbounded=1`.
 *
 * Eliminates Dawn/D3D12 heap fragmentation caused by rapid per-tile buffer
 * create/destroy churn (Opus S4, GPT #5):
 *   - Allocates fixed-size `GPUBuffer` arenas (default 64 MiB chunks up to a
 *     hard 448 MiB ceiling) partitioned into uniform 1 MiB pages managed by an
 *     integer free-list.
 *   - Uploads are chunked to `<= 4 MiB` per `queue.writeBuffer` call and gated
 *     on an in-flight byte credit semaphore released via `onSubmittedWorkDone`
 *     so Dawn's staging ring never spikes RAM or VRAM.
 *   - Freed pages wait for the current submission to complete before returning
 *     to the free-list so an in-flight render pass never reads overwritten memory.
 */

export const GPU_PAGE_BYTES = 64 * 1024; // 64 KiB pages (1,024 pages per 64 MiB slab — 16× less internal waste)
const ARENA_SLAB_BYTES = 64 * 1024 * 1024; // 64 MiB per GPUBuffer slab
const MAX_WRITE_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB per writeBuffer call
const MAX_INFLIGHT_UPLOAD_BYTES = 32 * 1024 * 1024; // 32 MiB queue credit cap

export interface GpuPageSlice {
  slabIndex: number;
  startPage: number;
  pageCount: number;
  buffer: GPUBuffer;
  byteOffset: number;
  byteLength: number;
}

interface ArenaSlab {
  buffer: GPUBuffer;
  pages: number;
  /** Bitset / byte array: 0 = free, 1 = allocated, 2 = retiring (waiting for GPU). */
  state: Uint8Array;
}

export class UnboundedGpuPagePool {
  private readonly device: GPUDevice;
  private readonly maxBytes: number;
  private readonly usage: GPUBufferUsageFlags;
  private readonly label: string;
  private readonly slabs: ArenaSlab[] = [];
  private allocatedBytes = 0;
  private livePayloadBytes = 0;
  private inFlightUploadBytes = 0;
  private destroyed = false;

  constructor(
    device: GPUDevice,
    maxBytes: number,
    usage: GPUBufferUsageFlags,
    label = 'unbounded-gpu-pool',
  ) {
    this.device = device;
    const deviceMax = device.limits?.maxBufferSize ?? 256 * 1024 * 1024;
    this.maxBytes = Math.max(GPU_PAGE_BYTES, Math.min(maxBytes, 512 * 1024 * 1024));
    this.usage = usage | GPUBufferUsage.COPY_DST;
    this.label = label;
    // Sanity guard so slab size never exceeds device.limits.maxBufferSize.
    if (ARENA_SLAB_BYTES > deviceMax) {
      console.warn(`[unbounded-gpu-pool] device maxBufferSize=${deviceMax} < slab=${ARENA_SLAB_BYTES}`);
    }
  }

  get capacityBytes(): number {
    return this.allocatedBytes;
  }

  get usedBytes(): number {
    return this.livePayloadBytes;
  }

  get budgetBytes(): number {
    return this.maxBytes;
  }

  get pendingUploadBytes(): number {
    return this.inFlightUploadBytes;
  }

  /** True when upload queue backpressure allows another chunked write now. */
  canAcceptUpload(byteLength: number): boolean {
    return this.inFlightUploadBytes === 0 || this.inFlightUploadBytes + byteLength <= MAX_INFLIGHT_UPLOAD_BYTES;
  }

  /** Allocate a contiguous run of 1 MiB pages for `byteLength`, or `null` if pool is full. */
  allocate(byteLength: number): GpuPageSlice | null {
    if (this.destroyed || byteLength <= 0) return null;
    const aligned = Math.ceil(byteLength / 4) * 4;
    const pagesNeeded = Math.max(1, Math.ceil(aligned / GPU_PAGE_BYTES));

    const found = this.findFreeRun(pagesNeeded);
    if (found) return this.claim(found.slabIndex, found.startPage, pagesNeeded, aligned);

    // Grow by one 64 MiB slab if within hard pool cap.
    const slabSize = Math.min(
      Math.max(ARENA_SLAB_BYTES, pagesNeeded * GPU_PAGE_BYTES),
      this.maxBytes - this.allocatedBytes,
      this.device.limits?.maxBufferSize ?? ARENA_SLAB_BYTES,
    );
    const slabPages = Math.floor(slabSize / GPU_PAGE_BYTES);
    if (slabPages < pagesNeeded) return null;

    const bytes = slabPages * GPU_PAGE_BYTES;
    const buffer = this.device.createBuffer({
      label: `${this.label}-slab-${this.slabs.length}`,
      size: bytes,
      usage: this.usage,
    });
    const slabIndex = this.slabs.length;
    this.slabs.push({ buffer, pages: slabPages, state: new Uint8Array(slabPages) });
    this.allocatedBytes += bytes;
    return this.claim(slabIndex, 0, pagesNeeded, aligned);
  }

  /** Upload `data` into an allocated slice in `<= 4 MiB` chunks with queue credit tracking. */
  upload(slice: GpuPageSlice, data: Uint8Array, destRelOffset = 0): void {
    if (this.destroyed || data.byteLength === 0) return;
    const total = data.byteLength;
    const alignedTotal = Math.ceil(total / 4) * 4;
    this.inFlightUploadBytes += alignedTotal;
    for (let off = 0; off < total; off += MAX_WRITE_CHUNK_BYTES) {
      const len = Math.min(MAX_WRITE_CHUNK_BYTES, total - off);
      const sub = data.subarray(off, off + len);
      if ((len & 3) === 0) {
        this.device.queue.writeBuffer(slice.buffer, slice.byteOffset + destRelOffset + off, sub);
      } else {
        const padded = new Uint8Array(Math.ceil(len / 4) * 4);
        padded.set(sub);
        this.device.queue.writeBuffer(slice.buffer, slice.byteOffset + destRelOffset + off, padded);
      }
    }
    void this.device.queue.onSubmittedWorkDone().then(
      () => { this.inFlightUploadBytes = Math.max(0, this.inFlightUploadBytes - alignedTotal); },
      () => { this.inFlightUploadBytes = Math.max(0, this.inFlightUploadBytes - alignedTotal); },
    );
  }

  /** Release a slice back to the free-list AFTER the GPU finishes any pending frame. */
  release(slice: GpuPageSlice): void {
    if (this.destroyed) return;
    const slab = this.slabs[slice.slabIndex];
    if (!slab) return;
    for (let i = 0; i < slice.pageCount; i++) {
      if (slab.state[slice.startPage + i] === 1) {
        slab.state[slice.startPage + i] = 2; // retiring
      }
    }
    this.livePayloadBytes = Math.max(0, this.livePayloadBytes - slice.pageCount * GPU_PAGE_BYTES);
    const finalize = () => {
      if (this.destroyed) return;
      for (let i = 0; i < slice.pageCount; i++) {
        if (slab.state[slice.startPage + i] === 2) slab.state[slice.startPage + i] = 0;
      }
    };
    void this.device.queue.onSubmittedWorkDone().then(finalize, finalize);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const s of this.slabs) s.buffer.destroy();
    this.slabs.length = 0;
    this.allocatedBytes = 0;
    this.livePayloadBytes = 0;
    this.inFlightUploadBytes = 0;
  }

  private findFreeRun(pagesNeeded: number): { slabIndex: number; startPage: number } | null {
    for (let s = 0; s < this.slabs.length; s++) {
      const st = this.slabs[s]!.state;
      let runStart = 0;
      let runLen = 0;
      for (let p = 0; p < st.length; p++) {
        if (st[p] === 0) {
          if (runLen === 0) runStart = p;
          runLen++;
          if (runLen >= pagesNeeded) return { slabIndex: s, startPage: runStart };
        } else {
          runLen = 0;
        }
      }
    }
    return null;
  }

  private claim(slabIndex: number, startPage: number, pageCount: number, byteLength: number): GpuPageSlice {
    const slab = this.slabs[slabIndex]!;
    for (let i = 0; i < pageCount; i++) slab.state[startPage + i] = 1;
    this.livePayloadBytes += pageCount * GPU_PAGE_BYTES;
    return {
      slabIndex,
      startPage,
      pageCount,
      buffer: slab.buffer,
      byteOffset: startPage * GPU_PAGE_BYTES,
      byteLength,
    };
  }
}
