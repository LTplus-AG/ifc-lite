/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure planning and metadata merging for GPU-side consolidation of replay
 * ephemeral streaming fragments (#15080).
 *
 * Groups live fragments with identical bucket key, model index, frame origin,
 * vertex encoding (f32 or matching quantization lattice) and finish, splits
 * groups by GPU buffer/storage limits and combined primary+secondary 2^24
 * entity-id span (`ENTITY_LANE_ID_SPAN`), and partitions plans into bounded
 * VRAM waves.
 */

import type { BatchedMesh } from './types.js';
import { BATCH_CONSTANTS } from './constants.js';
import { QUANT_BYTES_PER_VERTEX } from './quantize.js';
import { canAssembleIndicesOnGpu, type IndexRebaseRun } from './gpu-index-rebase.js';
import { batchEntities } from './batch-entities.js';
import { ENTITY_LANE_ID_SPAN, entityIdAnchor } from './entity-color-table.js';
import type { Scene } from './scene.js';

export type EphemeralPlanScene = Pick<Scene,
  'streamingFragments' | 'streamWork' | 'cachedMaxBufferSize' | 'getMaxBufferSize'
>;

type EntitySpan =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'valid'; readonly min: number; readonly max: number };

export interface FragmentEntry {
  readonly fragment: BatchedMesh;
  readonly vertexCount: number;
  readonly vertexBytes: number;
  readonly indexCount: number;
  readonly modelIndex: number;
  readonly span: EntitySpan;
}

export interface ConsolidationPlan {
  readonly entries: readonly FragmentEntry[];
  readonly runs: readonly IndexRebaseRun[];
  readonly vertexBytes: number;
  readonly indexCount: number;
  readonly modelIndex: number;
}

function measureEntitySpan(fragment: BatchedMesh): EntitySpan {
  const ids = batchEntities(fragment);
  if (ids.length === 0) return { kind: 'empty' };
  if (entityIdAnchor(ids) === null) return { kind: 'invalid' };
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    if (id < min) min = id;
    if (id > max) max = id;
  }
  return { kind: 'valid', min, max };
}

function combineEntitySpans(a: EntitySpan, b: EntitySpan): EntitySpan | null {
  if (a.kind === 'empty') return b;
  if (b.kind === 'empty') return a;
  if (a.kind === 'invalid' || b.kind === 'invalid') {
    return a.kind === 'invalid' && b.kind === 'invalid' ? a : null;
  }
  const min = Math.min(a.min, b.min);
  const max = Math.max(a.max, b.max);
  return max - min < ENTITY_LANE_ID_SPAN ? { kind: 'valid', min, max } : null;
}

function compatibilityKey(fragment: BatchedMesh, modelIndex: number): string {
  const [ox, oy, oz] = fragment.origin!;
  const q = fragment.quantized;
  const enc = q ? `q:${q.step}:${q.min[0]},${q.min[1]},${q.min[2]}` : 'f32';
  const f = fragment.finish;
  const finish = f ? `${f.metallic ?? ''}|${f.roughness ?? ''}` : '';
  return `${fragment.colorKey}\0m${modelIndex}\0${ox},${oy},${oz}\0${enc}\0${finish}`;
}

const canRebaseSource = (fragment: BatchedMesh, maxStorage: number): boolean =>
  typeof fragment.indexBuffer.usage === 'number'
  && (fragment.indexBuffer.usage & GPUBufferUsage.STORAGE) !== 0
  && fragment.indexBuffer.size <= maxStorage;

const canCopyIndexSource = (fragment: BatchedMesh): boolean =>
  typeof fragment.indexBuffer.usage === 'number'
  && (fragment.indexBuffer.usage & GPUBufferUsage.COPY_SRC) !== 0;

/** Group eligible ephemeral fragments into GPU-assemblable consolidation plans bounded by `maxPlanBytes`. */
export function buildConsolidationPlans(
  scene: EphemeralPlanScene,
  device: GPUDevice,
  liveBatches: ReadonlySet<BatchedMesh>,
  allowed: ReadonlySet<BatchedMesh> | undefined,
  maxPlanBytes: number = Number.POSITIVE_INFINITY,
): ConsolidationPlan[] {
  const seen = new Set<BatchedMesh>();
  const groups = new Map<string, FragmentEntry[]>();

  for (const fragment of scene.streamingFragments) {
    if (seen.has(fragment) || !liveBatches.has(fragment)) continue;
    if (allowed && !allowed.has(fragment)) continue;
    seen.add(fragment);
    if (fragment.gpuResident === false || fragment.indexFormat !== undefined || !fragment.origin || fragment.indexCount <= 0) {
      continue;
    }
    const vertexCount = scene.streamWork.ephemeralVertexCount(fragment);
    if (vertexCount === undefined || vertexCount <= 0) continue;
    const stride = fragment.quantized ? QUANT_BYTES_PER_VERTEX : BATCH_CONSTANTS.BYTES_PER_VERTEX;
    const vertexBytes = vertexCount * stride;
    const vUsage = fragment.vertexBuffer.usage;
    if (typeof vUsage !== 'number' || (vUsage & GPUBufferUsage.COPY_SRC) === 0) continue;
    if (fragment.vertexBuffer.size < vertexBytes || fragment.indexBuffer.size < fragment.indexCount * 4) continue;

    const modelIndex = fragment.modelIndices?.[0] ?? 0;
    const key = compatibilityKey(fragment, modelIndex);
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push({
      fragment,
      vertexCount,
      vertexBytes,
      indexCount: fragment.indexCount,
      modelIndex,
      span: measureEntitySpan(fragment),
    });
  }

  const maxBufferSize = scene.cachedMaxBufferSize || scene.getMaxBufferSize(device);
  const maxStorage = device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024;
  const maxIndexBytes = Math.min(maxBufferSize, maxStorage);
  const align = Math.max(16, device.limits?.minUniformBufferOffsetAlignment ?? 256);
  const maxRebaseRuns = Math.floor(maxBufferSize / align);

  const plans: ConsolidationPlan[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    let chunk: FragmentEntry[] = [];
    let runs: IndexRebaseRun[] = [];
    let vCount = 0;
    let vBytes = 0;
    let iCount = 0;
    let chunkSpan: EntitySpan = { kind: 'empty' };

    const flush = (): void => {
      if (chunk.length >= 2 && canAssembleIndicesOnGpu(device, runs, iCount * 4, { allowSmallRuns: true })) {
        plans.push({
          entries: chunk,
          runs,
          vertexBytes: vBytes,
          indexCount: iCount,
          modelIndex: chunk[0]!.modelIndex,
        });
      }
      chunk = [];
      runs = [];
      vCount = 0;
      vBytes = 0;
      iCount = 0;
      chunkSpan = { kind: 'empty' };
    };

    for (const entry of list) {
      const entryTotalBytes = entry.vertexBytes + entry.indexCount * 4;
      const mergedSpan: EntitySpan | null = chunk.length > 0 ? combineEntitySpans(chunkSpan, entry.span) : entry.span;
      const fitsExisting = chunk.length > 0
        && mergedSpan !== null
        && vBytes + entry.vertexBytes <= maxBufferSize
        && (iCount + entry.indexCount) * 4 <= maxIndexBytes
        && (vBytes + entry.vertexBytes) + (iCount + entry.indexCount) * 4 <= maxPlanBytes
        && vCount + entry.vertexCount <= 0xffffffff
        && chunk.length <= maxRebaseRuns
        && canRebaseSource(entry.fragment, maxStorage);

      if (!fitsExisting) {
        flush();
        if (
          !canCopyIndexSource(entry.fragment)
          || entry.vertexBytes > maxBufferSize
          || entry.indexCount * 4 > maxIndexBytes
          || entryTotalBytes > maxPlanBytes
        ) {
          continue;
        }
      }
      runs.push({ buffer: entry.fragment.indexBuffer, indexCount: entry.indexCount, dstOffset: iCount, baseVertex: vCount });
      chunk.push(entry);
      chunkSpan = chunk.length === 1 ? entry.span : mergedSpan!;
      vCount += entry.vertexCount;
      vBytes += entry.vertexBytes;
      iCount += entry.indexCount;
    }
    flush();
  }
  return plans;
}

/** Partition plans into bounded-VRAM waves of at most `budgetBytes` (or 1 single larger plan). */
export function partitionConsolidationWaves(
  plans: readonly ConsolidationPlan[],
  budgetBytes: number,
): ConsolidationPlan[][] {
  const waves: ConsolidationPlan[][] = [];
  let current: ConsolidationPlan[] = [];
  let bytes = 0;
  for (const plan of plans) {
    const planBytes = plan.vertexBytes + plan.indexCount * 4;
    if (current.length > 0 && bytes + planBytes > budgetBytes) {
      waves.push(current);
      current = [];
      bytes = 0;
    }
    current.push(plan);
    bytes += planBytes;
  }
  if (current.length > 0) waves.push(current);
  return waves;
}

/** Union world-space bounds across a plan's fragments. */
export function mergeFragmentBounds(entries: readonly FragmentEntry[]): BatchedMesh['bounds'] {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const { fragment: { bounds } } of entries) {
    if (!bounds) continue;
    any = true;
    for (let axis = 0; axis < 3; axis++) {
      if (bounds.min[axis] < min[axis]) min[axis] = bounds.min[axis];
      if (bounds.max[axis] > max[axis]) max[axis] = bounds.max[axis];
    }
  }
  return any ? { min, max } : undefined;
}

/** Merge expressIds, parallel modelIndices, and sorted unique secondary laneIds. */
export function mergeFragmentMetadata(entries: readonly FragmentEntry[]): {
  expressIds: number[];
  modelIndices?: (number | undefined)[];
  laneIds?: number[];
} {
  const expressIds: number[] = [];
  let hasModelIndices = false;
  let laneSet: Set<number> | undefined;
  for (const { fragment } of entries) {
    for (const id of fragment.expressIds) expressIds.push(id);
    if (fragment.modelIndices) hasModelIndices = true;
    if (fragment.laneIds) {
      laneSet ??= new Set();
      for (const id of fragment.laneIds) laneSet.add(id);
    }
  }
  let modelIndices: (number | undefined)[] | undefined;
  if (hasModelIndices) {
    modelIndices = [];
    for (const { fragment } of entries) {
      if (fragment.modelIndices) {
        for (let i = 0; i < fragment.expressIds.length; i++) modelIndices.push(fragment.modelIndices[i]);
      } else {
        for (let i = 0; i < fragment.expressIds.length; i++) modelIndices.push(undefined);
      }
    }
  }
  const laneIds = laneSet ? [...laneSet].sort((a, b) => a - b) : undefined;
  return { expressIds, ...(modelIndices ? { modelIndices } : {}), ...(laneIds ? { laneIds } : {}) };
}
