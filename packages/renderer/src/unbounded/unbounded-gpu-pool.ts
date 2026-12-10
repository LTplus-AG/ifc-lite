/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed-page GPU buffer pool & queue-backpressured uploader for unbounded IFC streaming.
 *
 * Prevents Dawn/D3D12 heap fragmentation caused by rapid per-tile buffer
 * create/destroy churn:
 *   - Allocates fixed-size `GPUBuffer` arenas (<= 64 MiB slabs up to a hard
 *     <= 512 MiB ceiling) partitioned into uniform 64 KiB pages managed by an
 *     integer free-list.
 *   - Uploads are chunked to `<= 4 MiB` per `queue.writeBuffer` call and gated
 *     on an in-flight byte credit counter released via `onSubmittedWorkDone`
 *     so Dawn's staging ring never spikes RAM or VRAM.
 *   - Freed pages enter a retiring state until `onSubmittedWorkDone` resolves
 *     so an in-flight render pass never reads overwritten memory.
 */

export const GPU_PAGE_BYTES = 64 * 1024; // 64 KiB pages (1,024 pages per 64 MiB slab)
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
  /** Page state: 0 = free, 1 = allocated, 2 = retiring (waiting for GPU). */
  state: Uint8Array;
}

export class UnboundedGpuPagePool {
  private readonly device: GPUDevice;
  private readonly maxBytes: number;
  private readonly slabMaxBytes: number;
  private readonly usage: GPUBufferUsageFlags;
  private readonly label: string;
  private readonly slabs: ArenaSlab[] = [];
  private allocatedBytes = 0;
  private livePayloadBytes = 0;
  private retiringPayloadBytes = 0;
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
    const clamped = Math.min(maxBytes, 512 * 1024 * 1024);
    this.maxBytes = Math.max(GPU_PAGE_BYTES, Math.floor(clamped / GPU_PAGE_BYTES) * GPU_PAGE_BYTES);
    this.slabMaxBytes = Math.max(GPU_PAGE_BYTES, Math.floor(Math.min(ARENA_SLAB_BYTES, deviceMax) / GPU_PAGE_BYTES) * GPU_PAGE_BYTES);
    this.usage = usage | GPUBufferUsage.COPY_DST;
    this.label = label;
    if (ARENA_SLAB_BYTES > deviceMax) {
      console.warn(`[unbounded-gpu-pool] device maxBufferSize=${deviceMax} < slab=${ARENA_SLAB_BYTES}; clamping slabs to ${this.slabMaxBytes}`);
    }
  }

  get capacityBytes(): number {
    return this.allocatedBytes;
  }

  get usedBytes(): number {
    return this.livePayloadBytes;
  }

  get retiringBytes(): number {
    return this.retiringPayloadBytes;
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

  /** Allocate a contiguous run of 64 KiB pages for `byteLength`, or `null` if pool is full. */
  allocate(byteLength: number): GpuPageSlice | null {
    if (this.destroyed || byteLength <= 0) return null;
    const aligned = Math.ceil(byteLength / 4) * 4;
    const pagesNeeded = Math.max(1, Math.ceil(aligned / GPU_PAGE_BYTES));

    const found = this.findFreeRun(pagesNeeded);
    if (found) return this.claim(found.slabIndex, found.startPage, pagesNeeded, aligned);

    const remaining = this.maxBytes - this.allocatedBytes;
    const deviceMax = this.device.limits?.maxBufferSize ?? ARENA_SLAB_BYTES;
    const slabSize = Math.min(
      Math.max(this.slabMaxBytes, pagesNeeded * GPU_PAGE_BYTES),
      remaining,
      deviceMax,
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
    const sliceCap = slice.pageCount * GPU_PAGE_BYTES;
    if (destRelOffset < 0 || destRelOffset + alignedTotal > sliceCap) {
      throw new RangeError(
        `[unbounded-gpu-pool] upload (${destRelOffset} + ${alignedTotal} B) exceeds slice capacity (${sliceCap} B)`,
      );
    }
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
    const releaseCredits = () => {
      this.inFlightUploadBytes = Math.max(0, this.inFlightUploadBytes - alignedTotal);
    };
    const done = this.device.queue.onSubmittedWorkDone?.();
    if (done) void done.then(releaseCredits, releaseCredits);
    else releaseCredits();
  }

  /** Immediately free a slice that was never written or submitted to the GPU (atomic rollback only). */
  releaseUnused(slice: GpuPageSlice): void {
    if (this.destroyed) return;
    const slab = this.slabs[slice.slabIndex];
    if (!slab) return;
    let releasedPages = 0;
    for (let i = 0; i < slice.pageCount; i++) {
      if (slab.state[slice.startPage + i] === 1) {
        slab.state[slice.startPage + i] = 0;
        releasedPages++;
      }
    }
    this.livePayloadBytes = Math.max(0, this.livePayloadBytes - releasedPages * GPU_PAGE_BYTES);
  }

  /** Release a slice back to the free-list AFTER the GPU finishes any pending submission. */
  release(slice: GpuPageSlice): void {
    if (this.destroyed) return;
    const slab = this.slabs[slice.slabIndex];
    if (!slab) return;
    let releasedPages = 0;
    for (let i = 0; i < slice.pageCount; i++) {
      if (slab.state[slice.startPage + i] === 1) {
        slab.state[slice.startPage + i] = 2; // retiring
        releasedPages++;
      }
    }
    if (releasedPages === 0) return;
    const bytes = releasedPages * GPU_PAGE_BYTES;
    this.livePayloadBytes = Math.max(0, this.livePayloadBytes - bytes);
    this.retiringPayloadBytes += bytes;
    const finalize = () => {
      if (this.destroyed) return;
      let finalized = 0;
      for (let i = 0; i < slice.pageCount; i++) {
        if (slab.state[slice.startPage + i] === 2) {
          slab.state[slice.startPage + i] = 0;
          finalized++;
        }
      }
      this.retiringPayloadBytes = Math.max(0, this.retiringPayloadBytes - finalized * GPU_PAGE_BYTES);
    };
    const done = this.device.queue.onSubmittedWorkDone?.();
    if (done) void done.then(finalize, finalize);
    else finalize();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const s of this.slabs) s.buffer.destroy();
    this.slabs.length = 0;
    this.allocatedBytes = 0;
    this.livePayloadBytes = 0;
    this.retiringPayloadBytes = 0;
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
