/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The moves a stream end decides (compact-lod.ts `settlePages`): paged groups whose bucket batch stays exact
 * f32, or whose bucket holds f32 meshes too, go to their buckets. Decoding them and uploading their fragments
 * is the longest step of the settle, so an asynchronous finalize runs it a chunk at a time.
 *
 * Each chunk leaves its pages and joins its buckets in one task: a frame between two chunks draws every mesh
 * once, from its page or from a fragment. What is left to move belongs to `SceneCompact`, so a clear or a lost
 * device drops it, and a synchronous finalize runs it to the end.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactRow, materializeCompactMesh } from '@ifc-lite/geometry/compact';
import type { PageLodBuild } from './compact-lod.js';
import type { RenderPipeline } from './pipeline.js';
import type { SceneCompactHost } from './scene-compact-host.js';

export type MoveReason = 'exact' | 'shared';
export interface MoveChunk { reason: MoveReason; meshes: MeshData[] }

/** Triangle indices a chunk of a sliced settle aims for: a few ms each, so a slice ends near its budget (scripts/perf/README.md). */
export const MOVE_CHUNK_INDICES = 6_144;

/**
 * Cut `groups` into chunks of about `maxIndices` indices, in order. An entity's meshes in one group are never
 * parted: the bucket path judges them together (`markOffLattice`), and judged in parts a thin one could land
 * on the lattice that crumples it.
 */
export function cutMoves(groups: readonly (readonly MeshData[])[], reason: MoveReason, maxIndices: number): MoveChunk[] {
  const chunks: MoveChunk[] = [];
  let meshes: MeshData[] = [], indices = 0;
  for (const group of groups) {
    const last = new Map<number, number>();
    if (maxIndices !== Infinity) group.forEach((mesh, at) => last.set(mesh.expressId, at));
    let open = 0; // the last mesh of every entity seen so far in this group
    group.forEach((mesh, at) => {
      meshes.push(mesh);
      indices += mesh.compact ? compactRow(mesh.compact).indexCount : mesh.indices.length;
      open = Math.max(open, last.get(mesh.expressId) ?? 0);
      if (indices < maxIndices || open > at) return;
      chunks.push({ reason, meshes });
      meshes = []; indices = 0;
    });
  }
  if (meshes.length > 0) chunks.push({ reason, meshes });
  return chunks;
}

/** The moves still to run, and the LOD build of the pages that waits for them. */
export class SettleMoves {
  private next = 0;

  constructor(
    private readonly chunks: readonly MoveChunk[],
    readonly build: PageLodBuild | null,
    /** A stream end that grew no page: its moves rebuild the pages they leave, as an edit does. */
    readonly judgeOnly: boolean,
  ) {}

  /** A mesh of a chunk stayed on its page: the bucket path refused it, or its chunk failed. */
  stayed = false;

  /**
   * Run chunks until `budgetMs` has passed (at least one); returns whether none is left. `members` are the paged
   * meshes (an edit between two slices may have moved some already), `decodes` counts those that left by reason.
   * A chunk that throws keeps its pages, and so do the later ones of its reason: they need the same GPU.
   */
  step(
    budgetMs: number, members: ReadonlyMap<MeshData, MeshData>, decodes: Partial<Record<MoveReason, number>>,
    move: (chosen: Array<[MeshData, MeshData]>) => void,
  ): boolean {
    const end = performance.now() + budgetMs;
    while (this.next < this.chunks.length) {
      const { reason, meshes } = this.chunks[this.next++];
      const chosen: Array<[MeshData, MeshData]> = [];
      for (const source of meshes) { const kept = members.get(source); if (kept) chosen.push([source, kept]); }
      const paged = members.size;
      try { move(chosen); } catch (error) {
        console.warn(`[compactGeom] moving ${reason} groups to buckets`, error);
        while (this.chunks[this.next]?.reason === reason) this.next++;
      }
      if (paged > members.size) decodes[reason] = (decodes[reason] ?? 0) + paged - members.size;
      this.stayed ||= chosen.some(([source]) => members.has(source));
      if (performance.now() >= end) break;
    }
    return this.next >= this.chunks.length;
  }
}

/**
 * Decoded queued meshes onto the bucket path. During a stream they join its queue; outside one (`gpu`) they are
 * appended at once, since a streaming fragment would wait for a finalize that never comes (a device
 * recovery whose pipelines did not come back, an edit right after one). One the bucket path refuses
 * goes to the queue like any f32 mesh, whose flush skips it with a warning. `edits` collects an edit's pieces.
 */
export function decodedToBuckets(
  scene: SceneCompactHost, meshes: readonly MeshData[], gpu: { device: GPUDevice; pipeline: RenderPipeline } | null, edits: WeakSet<MeshData> | null,
): void {
  if (meshes.length === 0) return;
  for (const mesh of meshes) materializeCompactMesh(mesh);
  const now = new Set(gpu ? meshes.filter((mesh) => !scene.refusesBucketPath(scene.modelTranslations.placeMesh(mesh))) : []);
  if (now.size > 0) scene.appendToBatches([...now], gpu!.device, gpu!.pipeline, false, false);
  for (const mesh of meshes) {
    if (now.has(mesh)) continue;
    const pieces = scene.splitMeshForStreaming(mesh);
    if (edits) for (const piece of pieces) edits.add(scene.modelTranslations.placeMesh(piece));
    for (const piece of pieces) scene.snapshots.notePiece(piece, mesh); // a finished-scene capture counts them as queued pieces
    scene.meshQueue.push(...pieces);
  }
}

/**
 * Append meshes that are leaving their pages. Those draw them now, so while a stream is under way each needs a
 * fragment even when the first-paint budget of a cached load is spent: a mesh past it is first drawn by the
 * finalize, and would be missing from every frame until then. The budget itself is left as it was.
 */
export function appendPaged(
  scene: SceneCompactHost, meshes: MeshData[], gpu: { device: GPUDevice; pipeline: RenderPipeline }, streaming: boolean,
): void {
  const budget = scene.streamingFragmentIndexBudget;
  scene.streamingFragmentIndexBudget = Number.POSITIVE_INFINITY;
  try { scene.appendToBatches(meshes, gpu.device, gpu.pipeline, streaming, true); }
  finally { scene.streamingFragmentIndexBudget = budget; }
}
