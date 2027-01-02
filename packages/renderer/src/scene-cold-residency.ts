/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { copyMeshShell } from '@ifc-lite/geometry/compact';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { hashGeometry } from './mesh-geometry-hash.js';
import type { repartitionHydratedRecoveryBucket, SceneBucketRecoveryHost } from './scene-device-recovery.js';
import type { ModelTranslations } from './model-translation.js';
import type { selectEvictions, ResidencyShell } from './residency.js';
import type { SubsetParentResidency } from './scene-subset-residency.js';
import type { BatchedMesh } from './types.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { worldAabbFromPieces } from './scene-geometry.js';

interface ColdResidencyDeps {
  selectEvictions: typeof selectEvictions;
  hashGeometry: typeof hashGeometry;
  copyMeshShell: typeof copyMeshShell;
  repartitionHydratedRecoveryBucket: typeof repartitionHydratedRecoveryBucket;
  worldAabbFromPieces: typeof worldAabbFromPieces;
  latticeSuffix: string;
  vertexBytes: number;
}

export interface ColdResidencyHost extends SceneBucketRecoveryHost {
  buckets: Map<string, PrecisionBucket>;
  coldBuckets: Set<string>;
  modelTranslations: SceneBucketRecoveryHost['modelTranslations'] & Pick<ModelTranslations, 'placeMesh' | 'sourceMesh'>;
  residencyFrame: number;
  hostEvictionListeners: Set<() => void>;
  lastDrawnFrame: SceneBucketRecoveryHost['lastDrawnFrame'] & { getAnyUse(id: number): number | undefined };
  fragmentPieces: { forBatch(batch: BatchedMesh): unknown };
  getResidentCpuBytes(): number;
  offLattice: WeakSet<MeshData>;
  subsetResidency: Pick<SubsetParentResidency, 'clear' | 'warmOnly' | 'requeueColdRestore'>;
  baseColorKey(key: string): string;
  addMeshData(mesh: MeshData): void;
  dropPartialCacheForBatch(batch: BatchedMesh): void;
}

function pieceKey(mesh: MeshData, hashGeometry: ColdResidencyDeps['hashGeometry']): string {
  return JSON.stringify([
    mesh.expressId, mesh.modelIndex ?? 0, mesh.geometryItemId, mesh.materialId,
    mesh.geometryClass ?? 0, mesh.origin ?? [0, 0, 0], mesh.color, mesh.occurrenceKey,
    mesh.material?.metallic, mesh.material?.roughness, mesh.localToWorld,
    mesh.positions.length, mesh.normals.length, mesh.indices.length,
    ...hashGeometry(mesh.positions, mesh.normals, mesh.indices),
  ]);
}

/** A bounds read returns entire chunks, including pieces that may have arrived
 * since eviction. Remember the source records in draw order without retaining
 * their CPU buffers. Repeated identical pieces occupy distinct slots. */
export class ColdPieceMembership {
  readonly ids: Set<number>;
  readonly keys: string[];
  private readonly keyOwners: number[];
  private readonly sourceBounds: Map<number, Map<number, BoundingBox>>;
  private readonly sourcePieces: Map<number, Map<number, BoundingBox[]>>;

  constructor(
    sources: MeshData[],
    hashGeometry: ColdResidencyDeps['hashGeometry'],
    worldAabbFromPieces: ColdResidencyDeps['worldAabbFromPieces'],
  ) {
    this.ids = new Set(sources.map(mesh => mesh.expressId));
    this.keys = sources.map(mesh => pieceKey(mesh, hashGeometry));
    this.keyOwners = sources.map(mesh => mesh.expressId);
    this.sourceBounds = new Map();
    this.sourcePieces = new Map();
    for (const mesh of sources) {
      const box = worldAabbFromPieces([mesh]);
      if (!box) continue;
      const modelIndex = mesh.modelIndex ?? 0;
      let byModel = this.sourceBounds.get(mesh.expressId);
      if (!byModel) this.sourceBounds.set(mesh.expressId, byModel = new Map());
      const prior = byModel.get(modelIndex);
      byModel.set(modelIndex, prior ? {
        min: { x: Math.min(prior.min.x, box.min.x), y: Math.min(prior.min.y, box.min.y), z: Math.min(prior.min.z, box.min.z) },
        max: { x: Math.max(prior.max.x, box.max.x), y: Math.max(prior.max.y, box.max.y), z: Math.max(prior.max.z, box.max.z) },
      } : box);
      if (prior) {
        let pieceModels = this.sourcePieces.get(mesh.expressId);
        if (!pieceModels) this.sourcePieces.set(mesh.expressId, pieceModels = new Map());
        const list = pieceModels.get(modelIndex);
        if (list) list.push(box);
        else pieceModels.set(modelIndex, [prior, box]);
      }
    }
  }

  /** Drop every cold piece owned by `id`; returns whether any were present. */
  drop(id: number): boolean {
    if (!this.ids.delete(id)) return false;
    this.sourceBounds.delete(id);
    this.sourcePieces.delete(id);
    let write = 0;
    for (let i = 0; i < this.keys.length; i++) {
      if (this.keyOwners[i] === id) continue;
      this.keys[write] = this.keys[i];
      this.keyOwners[write] = this.keyOwners[i];
      write++;
    }
    this.keys.length = write;
    this.keyOwners.length = write;
    return true;
  }

  /** Whether `id` has a cold piece owned by `modelIndex` in this bucket. */
  hasModel(id: number, modelIndex: number): boolean {
    return this.sourceBounds.get(id)?.has(modelIndex) === true;
  }

  /** Pre-translation source bounds per entity and model index. */
  sourceBoundsEntries(): IterableIterator<[number, ReadonlyMap<number, BoundingBox>]> {
    return this.sourceBounds.entries();
  }

  /** Pre-translation per-piece source bounds by model index when an entity owns multiple cold pieces in a model. */
  sourcePieceBoundsOf(id: number): ReadonlyMap<number, readonly BoundingBox[]> | undefined {
    return this.sourcePieces.get(id);
  }

  /** Per-piece/per-model placed world AABBs of `id`'s cold pieces in this bucket, or `undefined` when absent. */
  worldBoxesOf(
    id: number,
    offsetOf: (modelIndex: number) => readonly [number, number, number],
    hiddenModels?: ReadonlySet<number>,
  ): BoundingBox[] | undefined {
    const byModel = this.sourceBounds.get(id);
    if (!byModel) return undefined;
    const pieceModels = this.sourcePieces.get(id);
    const boxes: BoundingBox[] = [];
    for (const [modelIndex, box] of byModel) {
      if (hiddenModels?.has(modelIndex)) continue;
      const [dx, dy, dz] = offsetOf(modelIndex);
      const pieces = pieceModels?.get(modelIndex);
      if (pieces) {
        for (const piece of pieces) {
          boxes.push({
            min: { x: piece.min.x + dx, y: piece.min.y + dy, z: piece.min.z + dz },
            max: { x: piece.max.x + dx, y: piece.max.y + dy, z: piece.max.z + dz },
          });
        }
      } else {
        boxes.push({
          min: { x: box.min.x + dx, y: box.min.y + dy, z: box.min.z + dz },
          max: { x: box.max.x + dx, y: box.max.y + dy, z: box.max.z + dz },
        });
      }
    }
    return boxes;
  }

  /** Placed world AABB of `id`'s cold pieces in this bucket at current model offsets. */
  worldBoundsOf(
    id: number,
    offsetOf: (modelIndex: number) => readonly [number, number, number],
    hiddenModels?: ReadonlySet<number>,
  ): BoundingBox | null {
    const byModel = this.sourceBounds.get(id);
    if (!byModel) return null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const [modelIndex, box] of byModel) {
      if (hiddenModels?.has(modelIndex)) continue;
      const [dx, dy, dz] = offsetOf(modelIndex);
      if (box.min.x + dx < minX) minX = box.min.x + dx;
      if (box.min.y + dy < minY) minY = box.min.y + dy;
      if (box.min.z + dz < minZ) minZ = box.min.z + dz;
      if (box.max.x + dx > maxX) maxX = box.max.x + dx;
      if (box.max.y + dy > maxY) maxY = box.max.y + dy;
      if (box.max.z + dz > maxZ) maxZ = box.max.z + dz;
    }
    return minX <= maxX ? { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } } : null;
  }
}

export function evictColdBuckets(
  host: ColdResidencyHost, budget: number, warning: { emitted: boolean }, deps: ColdResidencyDeps,
): void {
  const residentBytes = host.getResidentCpuBytes();
  if (residentBytes <= budget) return;

  const shells: ResidencyShell[] = [];
  for (const bucket of host.buckets.values()) {
    const b = bucket.batchedMesh;
    if (!b || b.gpuResident !== false) continue;             // hot buckets stay warm-skippable
    if (bucket.meshData.length === 0) continue;              // already cold
    if (bucket.key.includes('#')) continue;                  // overflow sub-bucket
    if (host.dirtyBuckets.has(bucket.key) || host.fragmentPieces.forBatch(b)) continue; // diverged from disk, or outgrew its batch: a restore keyed by its ids drops the rest (#9270)
    // Colour-merged meshes (per-vertex entityIds) are registered in
    // meshDataMap under EVERY contained id; evicting only the primary id's
    // entry would leave the typed arrays reachable (no memory freed) and a
    // later restore would duplicate the object. Ineligible.
    let colorMerged = false;
    let bytes = 0;
    for (const md of bucket.meshData) {
      if (md.entityIds && md.entityIds.length > 0) { colorMerged = true; break; }
      bytes += md.positions.byteLength + md.normals.byteLength + md.indices.byteLength;
    }
    if (colorMerged) continue;
    shells.push({
      key: bucket.key,
      bytes,
      lastDrawnFrame: host.lastDrawnFrame.getAnyUse(b.id) ?? -1, // a subset on screen keeps its pieces (#9050)
    });
  }
  const evictKeys = deps.selectEvictions(shells, residentBytes, budget, host.residencyFrame);
  let evictedBytes = 0, evicted = false;
  // One entity can span many evicted buckets. Compact its list once across
  // the entire eviction pass instead of shifting the tail for every piece.
  const pending = new Map<number, Map<MeshData, number>>();
  try {
    for (const key of evictKeys) {
      const bucket = host.buckets.get(key);
      if (!bucket || bucket.meshData.length === 0) continue;
      bucket.coldMembers = new ColdPieceMembership(
        bucket.meshData.map(m => host.modelTranslations.sourceMesh(m)),
        deps.hashGeometry,
        deps.worldAabbFromPieces,
      );
      for (const md of bucket.meshData) {
        evictedBytes += md.positions.byteLength + md.normals.byteLength + md.indices.byteLength;
        host.meshDataBucket.delete(md);
        const pieces = host.meshDataMap.get(md.expressId);
        if (!pieces) continue;
        if (pieces.length <= 8) {
          // Avoid building a removal index for the usual short piece lists.
          const idx = pieces.indexOf(md);
          if (idx >= 0) pieces.splice(idx, 1);
          if (pieces.length === 0) host.meshDataMap.delete(md.expressId);
        } else {
          let counts = pending.get(md.expressId);
          if (!counts) pending.set(md.expressId, counts = new Map());
          counts.set(md, (counts.get(md) ?? 0) + 1);
        }
      }
      bucket.meshData = []; // keeps the pick-geometry revision: these buckets no recent frame recorded drawing (#8998)
      bucket.vertexBytes = 0;
      host.coldBuckets.add(key);
      evicted = true;
    }
  } finally {
    // Finish already evicted buckets even if hashing a later bucket fails.
    for (const [id, counts] of pending) {
      const pieces = host.meshDataMap.get(id)!;
      let write = 0;
      for (const piece of pieces) {
        const count = counts.get(piece);
        // Like indexOf + splice, remove the first occurrence per eviction.
        if (count) counts.set(piece, count - 1);
        else pieces[write++] = piece;
      }
      pieces.length = write;
      if (write === 0) host.meshDataMap.delete(id);
    }
  }
  if (evicted) for (const listener of host.hostEvictionListeners) listener();
  if (residentBytes - evictedBytes > budget && !warning.emitted) {
    warning.emitted = true;
    console.warn(
      `[Scene] host residency budget ${(budget / 1048576).toFixed(0)}MB exceeded ` +
      `(${((residentBytes - evictedBytes) / 1048576).toFixed(0)}MB CPU resident) — ` +
      `remaining buckets are hot, dirty, or overflow sub-buckets. Rendering is unaffected.`
    );
  }
}

function restoreMembers(membership: ColdPieceMembership, candidates: MeshData[], deps: ColdResidencyDeps): MeshData[] {
  if (membership.keys.length === 0) return [];
  const slots = new Map<string, number[]>();
  membership.keys.forEach((key, index) => {
    const group = slots.get(key);
    if (group) group.push(index);
    else slots.set(key, [index]);
  });
  const members = new Array<MeshData>(membership.keys.length);
  let remaining = members.length;
  for (const mesh of candidates) {
    if (!membership.ids.has(mesh.expressId) || mesh.entityIds?.length) continue;
    const slot = slots.get(pieceKey(mesh, deps.hashGeometry))?.pop();
    if (slot === undefined) continue;
    // A provider may reuse objects across reads. Each placed occurrence
    // needs its own scene identity even when the underlying buffers agree.
    members[slot] = deps.copyMeshShell(mesh);
    if (--remaining === 0) return members;
  }
  return []; // Incomplete read: publish nothing, keep the shell retryable.
}

export function restoreColdBucket(
  host: ColdResidencyHost, key: string, bucket: PrecisionBucket, shell: BatchedMesh, meshes: MeshData[], deps: ColdResidencyDeps,
): void {
  // Re-validate: a clear()/finalize may have replaced the world.
  const current = host.buckets.get(key);
  if (!current || current !== bucket || !host.coldBuckets.has(key)) return;
  const baseKey = host.baseColorKey(key);
  const lattice = baseKey.endsWith(deps.latticeSuffix);
  const members = bucket.coldMembers ? restoreMembers(bucket.coldMembers, meshes, deps) : [];
  for (const source of members) {
    const m = host.modelTranslations.placeMesh(source);
    if (lattice) host.offLattice.add(m);
    bucket.meshData.push(m);
    bucket.vertexBytes += (m.positions.length / 3) * deps.vertexBytes;
    host.meshDataBucket.set(m, bucket);
    host.addMeshData(m);
  }
  if (members.length > 0) {
    delete bucket.coldMembers;
    host.coldBuckets.delete(key);
    const restoredKeys = deps.repartitionHydratedRecoveryBucket(host, key, bucket, shell);
    if (bucket.batchedMesh !== shell) host.dropPartialCacheForBatch(shell); // repartitioned: shell id retired
    host.subsetResidency.requeueColdRestore(key, restoredKeys);
  } else {
    host.subsetResidency.warmOnly.delete(key);
    console.warn(`[Scene] cold restore for ${key} could not match every original piece — bucket stays a shell`);
  }
}
