/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import { meshTriangleCount } from '@ifc-lite/geometry/compact';
import type { SceneSnapshot } from './scene-snapshot.js';

/** Occurrence triangle counts, rather than unique GPU-template storage (#10370).
 * IDs stay in the supplied geometry's space; federation callers resolve them.
 * Keep numbers only: no mesh, shard, file, or GPU buffer is retained. */
class TriangleCounts {
  readonly byEntity = new Map<number, number>();

  add(entityId: number, triangles: number): void {
    this.byEntity.set(entityId, (this.byEntity.get(entityId) ?? 0) + triangles);
  }

  addMesh(mesh: Pick<MeshData, 'expressId' | 'indices' | 'entityIds' | 'compact'>): void {
    if (!mesh.entityIds?.length) {
      this.add(mesh.expressId, meshTriangleCount(mesh)); // a compact mesh is counted from its row, not decoded
      return;
    }
    // A merged batch's expressId names the batch, while the per-vertex IDs
    // preserve each original object's ownership. Count each indexed face once.
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const id = mesh.entityIds[mesh.indices[i]];
      this.add(id, 1);
    }
  }
}

/** A direct snapshot's flat triangles (#14759). It is drawn without source meshes, but its table names each
 * piece's entity and index count. Two numbers per piece are copied, so the file's bytes are not kept alive,
 * and they are summed only once a count is asked for. */
export class SnapshotTriangleCounts {
  private counts: TriangleCounts | null = null;
  private readonly removed = new Set<number>();
  private constructor(private pieces: Uint32Array) {}

  /** Null when the snapshot cannot say whose triangles a piece holds: its vertices name other entities too. */
  static of(snapshot: Pick<SceneSnapshot, 'batches' | 'paged'>): SnapshotTriangleCounts | null {
    if (snapshot.batches.some((batch) => batch.laneIds)) return null;
    const { paged } = snapshot; // [entity, vertex count, index count] per compact mesh
    const flat = snapshot.batches.reduce((n, batch) => n + batch.expressIds.length, 0);
    const pieces = new Uint32Array((flat + paged.length / 3) * 2);
    let at = 0;
    for (const { expressIds, pieceIndexCounts } of snapshot.batches) for (let i = 0; i < expressIds.length; i++) {
      pieces[at++] = expressIds[i]; pieces[at++] = pieceIndexCounts[i];
    }
    for (let i = 0; i < paged.length; i += 3) { pieces[at++] = paged[i]; pieces[at++] = paged[i + 2]; }
    return new SnapshotTriangleCounts(pieces);
  }

  get byEntity(): ReadonlyMap<number, number> {
    if (!this.counts) {
      this.counts = new TriangleCounts();
      for (let i = 0; i < this.pieces.length; i += 2) if (!this.removed.has(this.pieces[i])) this.counts.add(this.pieces[i], this.pieces[i + 1] / 3);
      this.pieces = new Uint32Array();
    }
    return this.counts.byEntity;
  }

  remove(id: number): void { this.removed.add(id); this.counts?.byEntity.delete(id); }
}

interface TriangleCountHost {
  /** The committed direct snapshot's own counts; null: it has none that can be trusted; absent: no such snapshot. */
  direct?: SnapshotTriangleCounts | null;
  instances: ReadonlyMap<number, readonly { templateIndex: number }[]>;
  templates: readonly ({ indexCount: number } | null | undefined)[];
}

/** Source counts survive chunk eviction and CPU geometry release. Re-uploading
 * a cold chunk does not register a new source; a rebuild clears and queues it.
 * Instance counts come from live slots without materializing vertices. */
export class SceneTriangleCounts {
  private sourceKnown = false;
  private replayComplete = false;
  isReplayComplete(): boolean { return this.replayComplete; }
  setReplayComplete(complete: boolean): boolean { const changed = this.replayComplete !== complete; if (complete) this.sourceKnown = true; this.replayComplete = complete; return changed; }
  private flat = new TriangleCounts();
  private queued = new TriangleCounts();
  private revision = -1;
  private cached: ReadonlyMap<number, number> | undefined;
  private cachedDirect: SnapshotTriangleCounts | undefined;

  noteSources(meshes: readonly MeshData[], queued = false): void {
    this.sourceKnown = true;
    this.replayComplete = false;
    const added = new TriangleCounts();
    for (const mesh of meshes) added.addMesh(mesh);
    for (const [id, count] of added.byEntity) {
      this.flat.add(id, count);
      if (queued) this.queued.add(id, count);
    }
    this.cached = undefined;
  }

  uploaded(meshes: readonly MeshData[]): void {
    const added = new TriangleCounts();
    for (const mesh of meshes) added.addMesh(mesh);
    for (const [id, count] of added.byEntity) {
      const left = (this.queued.byEntity.get(id) ?? 0) - count;
      if (left > 0) this.queued.byEntity.set(id, left);
      else this.queued.byEntity.delete(id);
    }
  }

  read(host: TriangleCountHost, revision: number, hydrating: boolean): ReadonlyMap<number, number> | null {
    if (hydrating || host.direct === null) return null;
    // A replacement Scene has not replayed any source yet. An empty map is
    // a measured zero only after a source (including an empty one) arrived.
    if (host.instances.size > 0 || host.direct) this.sourceKnown = true;
    if (!this.sourceKnown) return null;
    if (this.revision === revision && this.cachedDirect === host.direct && this.cached) return this.cached;
    const counts = new TriangleCounts();
    if (host.direct) for (const [id, count] of host.direct.byEntity) counts.add(id, count);
    for (const [id, count] of this.flat.byEntity) counts.add(id, count);
    for (const [id, occurrences] of host.instances) for (const occurrence of occurrences) {
      const template = host.templates[occurrence.templateIndex];
      if (template) counts.add(id, template.indexCount / 3);
    }
    this.revision = revision;
    this.cachedDirect = host.direct;
    return this.cached = counts.byEntity;
  }

  remove(id: number): void {
    const pending = this.queued.byEntity.get(id);
    if (pending) this.flat.byEntity.set(id, pending);
    else this.flat.byEntity.delete(id);
    this.cached = undefined;
  }
  clear(): void { this.sourceKnown = false; this.replayComplete = false; this.flat = new TriangleCounts(); this.queued = new TriangleCounts(); this.cached = undefined; this.cachedDirect = undefined; this.revision = -1; }
}
