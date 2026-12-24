/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed-page GPU buffer pool & queue-backpressured uploader for unbounded IFC streaming.
 *
 * Prevents Dawn/D3D12 heap fragmentation caused by rapid per-tile buffer
 * create/destroy churn:
 *   - Allocates fixed-size `GPUBuffer` arenas (<= 64 MiB slabs up to a hard
 *     <= 512 MiB ceiling) partitioned into uniform pages (`GPU_PAGE_BYTES`).
 *     A slice always takes whole pages.
 *   - Uploads are split into `<= 4 MiB` chunks and strictly gated on a 32 MiB
 *     in-flight byte credit ceiling; excess chunks are queued and drained as
 *     `onSubmittedWorkDone` returns credits (supporting single uploads > 32 MiB
 *     without exceeding 32 MiB in flight).
 *   - Freed pages enter a retiring state until `onSubmittedWorkDone` resolves
 *     so an in-flight render pass never reads overwritten memory.
 */

/**
 * The least a slice takes. A streamed model has thousands of small slices: a shared
 * shape takes two and each group of its instances two more, mostly far below 4 KiB.
 * Must be a multiple of 4, for the offsets of vertex and index buffers.
 */
export const GPU_PAGE_BYTES = 1024;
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
  freePages: number;
  /** No free run of `n` pages starts before page `from[n]`. Longer runs start looking at the last entry. */
  from: Uint32Array;
  /** Page state: 0 = free, 1 = allocated, 2 = retiring (waiting for GPU). */
  state: Uint8Array;
}

interface QueuedChunk {
  slice: GpuPageSlice;
  byteOffset: number;
  data: Uint8Array<ArrayBuffer>;
}

/** Which pages of a pool would be free. Changes nothing in the pool. */
export class FreePages {
  /** `used` has one entry per page of each slab: 1 when it is taken. `unallocated` are the lengths of slabs that can still be added. `count` pages are free in all. */
  constructor(private readonly used: Uint8Array[], private readonly unallocated: readonly number[], private count: number) {}

  /** Count a taken slice as free, or as taken again. */
  set({ slabIndex, startPage, pageCount }: GpuPageSlice, free: boolean): void {
    this.used[slabIndex]?.fill(free ? 0 : 1, startPage, startPage + pageCount);
    this.count += free ? pageCount : -pageCount;
  }

  /** Whether `allocate` finds a place for slices of these numbers of pages, in this order. */
  canHold(slices: readonly number[]): boolean {
    if (slices.reduce((sum, pages) => sum + pages, 0) > this.count) return false;
    const shortest = slices.reduce((least, pages) => Math.min(least, pages), Infinity), runs: number[] = [];
    for (const pages of this.used) {
      for (let start = pages.indexOf(0), end: number; start >= 0; start = pages.indexOf(0, end)) {
        end = pages.indexOf(1, start);
        if (end < 0) end = pages.length;
        if (end - start >= shortest) runs.push(end - start);
      }
    }
    runs.push(...this.unallocated);
    /** For each length the first run that may still hold it. */
    const from = new Map<number, number>();
    return slices.every((pages) => {
      let at = from.get(pages) ?? 0;
      while (at < runs.length && runs[at]! < pages) at++;
      from.set(pages, at);
      if (at === runs.length) return false;
      runs[at]! -= pages;
      return true;
    });
  }
}

/** Run lengths a slab remembers. Almost all slices of shapes and instance groups are shorter. */
const REMEMBERED_PAGES = 16;

export function pageRoundedBytes(byteLength: number): number {
  if (!Number.isFinite(byteLength)) return Infinity;
  const aligned = Math.ceil(byteLength / 4) * 4;
  return Math.max(1, Math.ceil(aligned / GPU_PAGE_BYTES)) * GPU_PAGE_BYTES;
}

export class UnboundedGpuPagePool {
  private readonly device: GPUDevice;
  private readonly maxBytes: number;
  private readonly slabMaxBytes: number;
  private readonly usage: GPUBufferUsageFlags;
  private readonly label: string;
  private readonly onSliceDrained?: () => void;
  private readonly slabs: ArenaSlab[] = [];
  private readonly pendingChunks: QueuedChunk[] = [];
  private readonly pendingSliceCounts = new Map<GpuPageSlice, number>();
  private allocatedBytes = 0;
  private livePayloadBytes = 0;
  private retiringPayloadBytes = 0;
  private inFlightUploadBytes = 0;
  private deferredUploadBytes = 0;
  private destroyed = false;

  constructor(
    device: GPUDevice,
    maxBytes: number,
    usage: GPUBufferUsageFlags,
    label = 'unbounded-gpu-pool',
    onSliceDrained?: () => void,
  ) {
    this.device = device;
    this.onSliceDrained = onSliceDrained;
    const rawDeviceMax = device.limits?.maxBufferSize;
    const deviceMax = typeof rawDeviceMax === 'number' && Number.isFinite(rawDeviceMax) && rawDeviceMax > 0
      ? rawDeviceMax
      : 256 * 1024 * 1024;
    const safeMax = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : GPU_PAGE_BYTES;
    const clamped = Math.min(safeMax, 512 * 1024 * 1024);
    this.maxBytes = Math.max(GPU_PAGE_BYTES, Math.floor(clamped / GPU_PAGE_BYTES) * GPU_PAGE_BYTES);
    this.slabMaxBytes = Math.max(GPU_PAGE_BYTES, Math.floor(Math.min(ARENA_SLAB_BYTES, deviceMax) / GPU_PAGE_BYTES) * GPU_PAGE_BYTES);
    this.usage = usage | GPUBufferUsage.COPY_DST;
    this.label = label;
    if (ARENA_SLAB_BYTES > deviceMax) {
      console.warn(`[unbounded-gpu-pool] device maxBufferSize=${deviceMax} < slab=${ARENA_SLAB_BYTES}; clamping slabs to ${this.slabMaxBytes}`);
    }
  }

  get capacityBytes(): number { return this.allocatedBytes; }
  get usedBytes(): number { return this.livePayloadBytes; }
  get retiringBytes(): number { return this.retiringPayloadBytes; }
  get budgetBytes(): number { return this.maxBytes; }
  get slabCapBytes(): number { return this.slabMaxBytes; }
  get pendingUploadBytes(): number { return this.inFlightUploadBytes; }
  get queuedUploadBytes(): number { return this.deferredUploadBytes; }
  /** True while `slice` still has queued chunks not yet written via `queue.writeBuffer`. */
  hasPendingUpload(slice: GpuPageSlice): boolean { return (this.pendingSliceCounts.get(slice) ?? 0) > 0; }

  /** True when remaining upload credit budget can submit `byteLength` immediately without queuing. */
  canAcceptUpload(byteLength: number): boolean {
    if (!Number.isFinite(byteLength)) return false;
    if (byteLength <= 0) return true;
    const aligned = Math.ceil(byteLength / 4) * 4;
    return this.inFlightUploadBytes + this.deferredUploadBytes + aligned <= MAX_INFLIGHT_UPLOAD_BYTES;
  }

  /** Allocate a contiguous run of pages for `byteLength`, or `null` if pool is full, invalid, or exceeds slab cap. */
  allocate(byteLength: number): GpuPageSlice | null {
    if (this.destroyed || !Number.isFinite(byteLength) || byteLength <= 0) return null;
    const aligned = Math.ceil(byteLength / 4) * 4;
    const pagesNeeded = Math.max(1, Math.ceil(aligned / GPU_PAGE_BYTES));
    if (pagesNeeded * GPU_PAGE_BYTES > this.slabMaxBytes) return null;

    const found = this.findFreeRun(pagesNeeded);
    if (found) return this.claim(found.slabIndex, found.startPage, pagesNeeded, aligned);

    const remaining = this.maxBytes - this.allocatedBytes;
    const slabSize = Math.min(this.slabMaxBytes, remaining);
    const slabPages = Math.floor(slabSize / GPU_PAGE_BYTES);
    if (slabPages < pagesNeeded) return null;

    const bytes = slabPages * GPU_PAGE_BYTES;
    const buffer = this.device.createBuffer({
      label: `${this.label}-slab-${this.slabs.length}`,
      size: bytes,
      usage: this.usage,
    });
    const slabIndex = this.slabs.length;
    this.slabs.push({ buffer, freePages: slabPages, from: new Uint32Array(REMEMBERED_PAGES + 1), state: new Uint8Array(slabPages) });
    this.allocatedBytes += bytes;
    return this.claim(slabIndex, 0, pagesNeeded, aligned);
  }

  /** Cancel any stale queued writes for `slice` and upload a full replacement payload. */
  replaceSliceUpload(slice: GpuPageSlice, data: Uint8Array): void {
    this.cancelQueuedForSlice(slice);
    this.upload(slice, data, 0);
  }

  /**
   * Upload `data` into an allocated slice in `<= 4 MiB` chunks while strictly
   * enforcing the 32 MiB in-flight credit ceiling (deferring excess chunks until
   * `onSubmittedWorkDone` returns credits).
   */
  upload(slice: GpuPageSlice, data: Uint8Array, destRelOffset = 0): void {
    if (this.destroyed || data.byteLength === 0) return;
    const total = data.byteLength;
    const alignedTotal = Math.ceil(total / 4) * 4;
    const sliceCap = slice.pageCount * GPU_PAGE_BYTES;
    if (!Number.isFinite(destRelOffset) || destRelOffset < 0 || destRelOffset + alignedTotal > sliceCap) {
      throw new RangeError(
        `[unbounded-gpu-pool] upload (${destRelOffset} + ${alignedTotal} B) exceeds slice capacity (${sliceCap} B)`,
      );
    }

    for (let off = 0; off < total; off += MAX_WRITE_CHUNK_BYTES) {
      const len = Math.min(MAX_WRITE_CHUNK_BYTES, total - off);
      const alignedLen = Math.ceil(len / 4) * 4;
      const sub = data.subarray(off, off + len);
      const byteOffset = slice.byteOffset + destRelOffset + off;
      const canSubmitNow = this.pendingChunks.length === 0
        && this.inFlightUploadBytes + alignedLen <= MAX_INFLIGHT_UPLOAD_BYTES;
      if (canSubmitNow) {
        if ((len & 3) === 0) {
          this.submitChunk(slice.buffer, byteOffset, sub, alignedLen);
        } else {
          const padded = new Uint8Array(alignedLen);
          padded.set(sub);
          this.submitChunk(slice.buffer, byteOffset, padded, alignedLen);
        }
      } else {
        const owned = new Uint8Array(alignedLen);
        owned.set(sub);
        this.pendingChunks.push({ slice, byteOffset, data: owned });
        this.pendingSliceCounts.set(slice, (this.pendingSliceCounts.get(slice) ?? 0) + 1);
        this.deferredUploadBytes += alignedLen;
      }
    }
    this.drainPendingUploads();
  }

  private submitChunk(buffer: GPUBuffer, byteOffset: number, payload: Uint8Array, alignedLen: number): void {
    this.inFlightUploadBytes += alignedLen;
    this.device.queue.writeBuffer(buffer, byteOffset, payload as Uint8Array<ArrayBuffer>);
    const releaseCredits = () => {
      this.inFlightUploadBytes = Math.max(0, this.inFlightUploadBytes - alignedLen);
      if (!this.destroyed) this.drainPendingUploads();
    };
    const done = this.device.queue.onSubmittedWorkDone?.();
    if (done) void done.then(releaseCredits, releaseCredits);
    else this.inFlightUploadBytes = Math.max(0, this.inFlightUploadBytes - alignedLen);
  }

  private drainPendingUploads(): void {
    while (!this.destroyed && this.pendingChunks.length > 0) {
      const head = this.pendingChunks[0]!;
      const len = head.data.byteLength;
      if (this.inFlightUploadBytes > 0 && this.inFlightUploadBytes + len > MAX_INFLIGHT_UPLOAD_BYTES) {
        break;
      }
      this.pendingChunks.shift();
      this.deferredUploadBytes = Math.max(0, this.deferredUploadBytes - len);
      const rem = (this.pendingSliceCounts.get(head.slice) ?? 1) - 1;
      if (rem > 0) this.pendingSliceCounts.set(head.slice, rem);
      else this.pendingSliceCounts.delete(head.slice);
      this.submitChunk(head.slice.buffer, head.byteOffset, head.data, len);
      if (rem <= 0) this.onSliceDrained?.();
    }
  }

  private cancelQueuedForSlice(slice: GpuPageSlice): void {
    this.pendingSliceCounts.delete(slice);
    if (this.pendingChunks.length === 0) return;
    let writeIdx = 0;
    for (let i = 0; i < this.pendingChunks.length; i++) {
      const c = this.pendingChunks[i]!;
      if (c.slice === slice) {
        this.deferredUploadBytes = Math.max(0, this.deferredUploadBytes - c.data.byteLength);
      } else {
        this.pendingChunks[writeIdx++] = c;
      }
    }
    this.pendingChunks.length = writeIdx;
  }

  /** Immediately free a slice that was never written or submitted to the GPU (atomic rollback only). */
  releaseUnused(slice: GpuPageSlice): void {
    if (this.destroyed) return;
    this.cancelQueuedForSlice(slice);
    const slab = this.slabs[slice.slabIndex];
    if (!slab) return;
    this.livePayloadBytes = Math.max(0, this.livePayloadBytes - this.markFree(slab, slice, 1) * GPU_PAGE_BYTES);
  }

  /** Release a slice back to the free-list AFTER the GPU finishes any pending submission. */
  release(slice: GpuPageSlice): void {
    if (this.destroyed) return;
    this.cancelQueuedForSlice(slice);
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
      this.retiringPayloadBytes = Math.max(0, this.retiringPayloadBytes - this.markFree(slab, slice, 2) * GPU_PAGE_BYTES);
    };
    const done = this.device.queue.onSubmittedWorkDone?.();
    if (done) void done.then(finalize, finalize);
    else finalize();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pendingChunks.length = 0;
    this.pendingSliceCounts.clear();
    this.deferredUploadBytes = 0;
    for (const s of this.slabs) s.buffer.destroy();
    this.slabs.length = 0;
    this.allocatedBytes = 0;
    this.livePayloadBytes = 0;
    this.retiringPayloadBytes = 0;
    this.inFlightUploadBytes = 0;
  }

  /** A copy of the pages to plan with. All that is retiring counts as free. */
  freePages(): FreePages {
    const unallocated: number[] = [];
    const count = (this.maxBytes - this.livePayloadBytes) / GPU_PAGE_BYTES;
    for (let left = this.maxBytes - this.allocatedBytes; left >= GPU_PAGE_BYTES; left -= this.slabMaxBytes) unallocated.push(Math.min(this.slabMaxBytes, left) / GPU_PAGE_BYTES);
    // Native copies and searches: a pool has up to half a million pages, and each upload to a full one plans on such a copy.
    const used = this.slabs.map(({ state }) => {
      const pages = state.slice();
      for (let page = pages.indexOf(2); page >= 0; page = pages.indexOf(2, page + 1)) pages[page] = 0;
      return pages;
    });
    return new FreePages(used, unallocated, count);
  }

  private findFreeRun(pagesNeeded: number): { slabIndex: number; startPage: number } | null {
    const known = Math.min(pagesNeeded, REMEMBERED_PAGES);
    for (let slabIndex = 0; slabIndex < this.slabs.length; slabIndex++) {
      const { state, freePages, from } = this.slabs[slabIndex]!;
      if (freePages < pagesNeeded) continue;
      let first = state.length;
      for (let start = state.indexOf(0, from[known]); start >= 0;) {
        let end = start + 1;
        while (end - start < pagesNeeded && state[end] === 0) end++;
        if (end - start >= known) first = Math.min(first, start);
        if (end - start === pagesNeeded) {
          from[known] = first;
          return { slabIndex, startPage: start };
        }
        start = state.indexOf(0, end);
      }
      from[known] = first;
    }
    return null;
  }

  /** Free the pages of `slice` that are in `state`. Returns how many. */
  private markFree(slab: ArenaSlab, slice: GpuPageSlice, state: number): number {
    let freed = 0;
    for (let page = slice.startPage; page < slice.startPage + slice.pageCount; page++) {
      if (slab.state[page] !== state) continue;
      slab.state[page] = 0;
      freed++;
    }
    slab.freePages += freed;
    // A run that these pages complete may start before them.
    for (let n = 1; n <= REMEMBERED_PAGES; n++) slab.from[n] = Math.min(slab.from[n]!, Math.max(0, slice.startPage - n + 1));
    return freed;
  }

  private claim(slabIndex: number, startPage: number, pageCount: number, byteLength: number): GpuPageSlice {
    const slab = this.slabs[slabIndex]!;
    slab.state.fill(1, startPage, startPage + pageCount);
    slab.freePages -= pageCount;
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
