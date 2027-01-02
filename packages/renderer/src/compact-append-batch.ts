/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Transactional per-page batching for `CompactGeometryStore.append()`:
 * validates payload bounds up front, pre-sizes new pages to final power-of-two
 * capacity, stages all existing-page growth copies in one encoder submit, and
 * uploads at most one vertex + one index `writeBuffer` per page before commit.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { COMPACT_RECORD_BYTES as RECORD_BYTES, compactRow, compactStep, type CompactRef } from '@ifc-lite/geometry/compact';
import { MAX_PAGE_VERTICES, padded as paddedCount } from './compact-lod.js';
import type { CompactPage, CompactStoreStats } from './compact-store.js';

export interface CompactAppendItem {
  readonly mesh: MeshData;
  readonly ref: CompactRef;
  readonly vertexStart: number;
  readonly vertexCount: number;
  readonly indexStart: number;
  readonly indexCount: number;
  readonly padded: number;
  readonly base: number;
  readonly indexStartInPage: number;
}

export interface CompactPagePlan {
  readonly key: string;
  readonly firstMesh: MeshData;
  readonly window: [number, number, number];
  readonly step: number;
  page: CompactPage | null;
  readonly startVertex: number;
  readonly startIndex: number;
  addedVertices: number;
  addedIndices: number;
  /** Non-null when every item's vertex records form one contiguous slice of one payload. */
  contiguousRecords: Uint8Array | null;
  contiguousStart: number;
  contiguousEnd: number;
  readonly items: CompactAppendItem[];
}

export interface CompactUploadScratch {
  indices: Uint16Array<ArrayBuffer>;
  vertices: Uint8Array<ArrayBuffer>;
}

interface PendingGrow {
  readonly page: CompactPage;
  readonly kind: 'vertex' | 'index';
  readonly old: GPUBuffer;
  readonly next: GPUBuffer;
  readonly usedBytes: number;
  readonly newCapacity: number;
  readonly deltaBytes: number;
}

export interface StagedCompactGrows {
  readonly grows: readonly PendingGrow[];
  readonly vertexTargets: ReadonlyMap<CompactPage, GPUBuffer>;
  readonly indexTargets: ReadonlyMap<CompactPage, GPUBuffer>;
}

/** Smallest power of two >= `n` (minimum 1). */
export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

function makePlan(
  key: string, firstMesh: MeshData, window: [number, number, number], step: number, page: CompactPage | null,
): CompactPagePlan {
  return {
    key, firstMesh, window, step, page,
    startVertex: page ? page.vertexCount : 0,
    startIndex: page ? page.indexCount : 0,
    addedVertices: 0, addedIndices: 0,
    contiguousRecords: null, contiguousStart: 0, contiguousEnd: 0,
    items: [],
  };
}

/** Plan and bounds-check per-page appends in encounter order without issuing GPU calls. */
export function planCompactAppend(
  meshes: readonly MeshData[],
  pages: ReadonlyMap<string, readonly CompactPage[]>,
  keyOf: (mesh: MeshData, ref: CompactRef) => string,
): CompactPagePlan[] {
  const plans: CompactPagePlan[] = [];
  const tailByKey = new Map<string, CompactPagePlan>();
  for (const mesh of meshes) {
    const ref = mesh.compact;
    if (!ref) continue;
    const { vertexStart, vertexCount, indexStart, indexCount, level } = compactRow(ref);
    const srcStart = vertexStart * RECORD_BYTES, srcEnd = srcStart + vertexCount * RECORD_BYTES;
    if (vertexStart < 0 || vertexCount < 0 || srcEnd > ref.payload.records.length) {
      throw new RangeError(`Compact vertex payload truncated: need [${srcStart}, ${srcEnd}), got ${ref.payload.records.length}.`);
    }
    if (indexStart < 0 || indexCount < 0 || indexStart + indexCount > ref.payload.indices.length) {
      throw new RangeError(`Compact index payload truncated: need [${indexStart}, ${indexStart + indexCount}), got ${ref.payload.indices.length}.`);
    }
    const step = compactStep(level);
    const w = ref.payload.windows, r = ref.row * 3;
    const window: [number, number, number] = [w[r], w[r + 1], w[r + 2]];
    const key = `${keyOf(mesh, ref)}~L${level}${ref.payload.normalModes ? '~N' : ''}`;
    const padded = paddedCount(indexCount);

    let plan = tailByKey.get(key);
    if (!plan) {
      const list = pages.get(key);
      const existing = list && list.length > 0 ? list[list.length - 1] : undefined;
      if (existing && existing.vertexCount + vertexCount <= MAX_PAGE_VERTICES) {
        plan = makePlan(key, mesh, window, step, existing);
        plans.push(plan);
        tailByKey.set(key, plan);
      }
    }
    if (!plan || plan.startVertex + plan.addedVertices + vertexCount > MAX_PAGE_VERTICES) {
      plan = makePlan(key, mesh, window, step, null);
      plans.push(plan);
      tailByKey.set(key, plan);
    }

    const base = plan.startVertex + plan.addedVertices;
    const indexStartInPage = plan.startIndex + plan.addedIndices;
    if (plan.items.length === 0) {
      plan.contiguousRecords = ref.payload.records;
      plan.contiguousStart = srcStart;
      plan.contiguousEnd = srcEnd;
    } else if (plan.contiguousRecords === ref.payload.records && plan.contiguousEnd === srcStart) {
      plan.contiguousEnd = srcEnd;
    } else {
      plan.contiguousRecords = null;
    }
    plan.items.push({ mesh, ref, vertexStart, vertexCount, indexStart, indexCount, padded, base, indexStartInPage });
    plan.addedVertices += vertexCount;
    plan.addedIndices += padded;
  }
  return plans;
}

/**
 * Allocate replacement buffers for outgrown existing pages and copy all prefixes
 * in one encoder submission without mutating existing pages or destroying old buffers.
 */
export function stageCompactPageGrows(plans: readonly CompactPagePlan[], device: GPUDevice): StagedCompactGrows {
  const grows: PendingGrow[] = [];
  const vertexTargets = new Map<CompactPage, GPUBuffer>();
  const indexTargets = new Map<CompactPage, GPUBuffer>();
  let needCopy = false;
  try {
    for (const plan of plans) {
      const page = plan.page;
      if (!page) continue;
      const neededVertices = page.vertexCount + plan.addedVertices;
      if (neededVertices > page.vertexCapacity) {
        const newCapacity = Math.min(MAX_PAGE_VERTICES, nextPow2(neededVertices));
        const next = device.createBuffer({ size: newCapacity * RECORD_BYTES, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
        const usedBytes = page.vertexCount * RECORD_BYTES;
        if (usedBytes > 0) needCopy = true;
        grows.push({ page, kind: 'vertex', old: page.batch.vertexBuffer, next, usedBytes, newCapacity, deltaBytes: (newCapacity - page.vertexCapacity) * RECORD_BYTES });
        vertexTargets.set(page, next);
      }
      const neededIndices = page.indexCount + plan.addedIndices;
      if (neededIndices > page.indexCapacity) {
        const newCapacity = nextPow2(neededIndices);
        const next = device.createBuffer({ size: newCapacity * 2, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
        const usedBytes = page.indexCount * 2;
        if (usedBytes > 0) needCopy = true;
        grows.push({ page, kind: 'index', old: page.batch.indexBuffer, next, usedBytes, newCapacity, deltaBytes: (newCapacity - page.indexCapacity) * 2 });
        indexTargets.set(page, next);
      }
    }
    if (needCopy) {
      const encoder = device.createCommandEncoder();
      for (const g of grows) if (g.usedBytes > 0) encoder.copyBufferToBuffer(g.old, 0, g.next, 0, g.usedBytes);
      device.queue.submit([encoder.finish()]);
    }
  } catch (error) {
    for (const g of grows) g.next.destroy();
    throw error;
  }
  return { grows, vertexTargets, indexTargets };
}

/** Destroy staged replacement buffers after an append error, leaving live pages untouched. */
export function rollbackCompactPageGrows(staged: StagedCompactGrows): void {
  for (const g of staged.grows) g.next.destroy();
}

/** Swap staged replacement buffers onto live pages and destroy superseded buffers once all uploads succeed. */
export function commitCompactPageGrows(staged: StagedCompactGrows, stats: CompactStoreStats): void {
  for (const g of staged.grows) {
    if (g.kind === 'vertex') { g.page.batch.vertexBuffer = g.next; g.page.vertexCapacity = g.newCapacity; }
    else { g.page.batch.indexBuffer = g.next; g.page.indexCapacity = g.newCapacity; }
    stats.allocatedBytes += g.deltaBytes;
    stats.grows++;
    g.old.destroy();
  }
}

/** Upload one page plan's vertices and rebased u16 indices in at most one `queue.writeBuffer` each. */
export function uploadCompactPagePlan(
  plan: CompactPagePlan, vertexBuffer: GPUBuffer, indexBuffer: GPUBuffer, device: GPUDevice, scratch: CompactUploadScratch,
): { vertexWrites: number; indexWrites: number } {
  let vertexWrites = 0, indexWrites = 0;
  const vertexBytes = plan.addedVertices * RECORD_BYTES;
  if (vertexBytes > 0) {
    if (plan.contiguousRecords !== null) {
      device.queue.writeBuffer(vertexBuffer, plan.startVertex * RECORD_BYTES, plan.contiguousRecords, plan.contiguousStart, vertexBytes);
    } else {
      if (scratch.vertices.length < vertexBytes) scratch.vertices = new Uint8Array(Math.max(vertexBytes, scratch.vertices.length * 2));
      const dst = scratch.vertices;
      let cursor = 0;
      for (const item of plan.items) {
        const bytes = item.vertexCount * RECORD_BYTES;
        if (bytes === 0) continue;
        const srcStart = item.vertexStart * RECORD_BYTES;
        dst.set(item.ref.payload.records.subarray(srcStart, srcStart + bytes), cursor);
        cursor += bytes;
      }
      device.queue.writeBuffer(vertexBuffer, plan.startVertex * RECORD_BYTES, dst, 0, vertexBytes);
    }
    vertexWrites = 1;
  }
  const totalIndices = plan.addedIndices;
  if (totalIndices > 0) {
    if (scratch.indices.length < totalIndices) scratch.indices = new Uint16Array(Math.max(totalIndices, scratch.indices.length * 2));
    const out = scratch.indices;
    let cursor = 0;
    for (const item of plan.items) {
      const src = item.ref.payload.indices, base = item.base, srcStart = item.indexStart, count = item.indexCount;
      for (let i = 0; i < count; i++) out[cursor + i] = src[srcStart + i] + base;
      for (let i = count; i < item.padded; i++) out[cursor + i] = base;
      cursor += item.padded;
    }
    device.queue.writeBuffer(indexBuffer, plan.startIndex * 2, out, 0, totalIndices);
    indexWrites = 1;
  }
  return { vertexWrites, indexWrites };
}
