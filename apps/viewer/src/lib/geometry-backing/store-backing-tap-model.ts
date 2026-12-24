/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The backing tap's per-model state and its status rows (#10264), kept apart from the tap's ingestion logic. */

import type { MeshData } from '@ifc-lite/geometry';
import type { ModelTurn } from '@/lib/model-placement/rotation-bake';
import { hasPendingInstancedShards, type PendingInstancedShard } from '@/store/instancedShardQueue';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import type { MeshAreas } from './released-mesh-areas';
import type { ResupplyState } from './instanced-resupply';
import type { Move, ShapeMoveListener } from './moved-shapes';
import { newPlacement, type StoredPlacement } from './stored-placement';
import type { ModelGeometryBacking } from './geometry-backing-registry';

/** The store fields the tap reads. */
export interface TapState {
  models: ReadonlyMap<string, { geometryResult: { meshes: MeshData[] } | null; idOffset?: number; maxExpressId?: number; loadState?: string }>;
  geometryContentVersion: number;
  /** How many of its bumps only turned models. */
  geometryTurns?: number;
}

/**
 * Compares the content of each state with the last one. After a bump that only turned models (`onlyTurned`) the stored
 * shards still count: they hold no heading, and the moves beside them are in the model's own frame (#14908).
 */
export function contentWatch(first: TapState): (state: TapState) => { versionChanged: boolean; onlyTurned: boolean } {
  let version = first.geometryContentVersion, turns = first.geometryTurns ?? 0;
  return (state) => {
    const bumps = state.geometryContentVersion - version, turned = (state.geometryTurns ?? 0) - turns;
    version += bumps; turns += turned;
    return { versionChanged: bumps !== 0, onlyTurned: bumps !== 0 && bumps === turned };
  };
}

export interface Tracked extends ResupplyState {
  /** Registry key of this generation: generations stage side by side. */
  key: string;
  backing?: ModelGeometryBacking;
  /** Per-model generation number (1 for a model's first generation). */
  number: number;
  /** Older generations: each stays durable until this one is acknowledged complete and current (`seal`). */
  retained: string[];
  meshes: MeshData[] | undefined;
  /** Immutable snapshot of the store meshes this generation holds, in record order. The store
   * array itself may be spliced in place later; replay must not read membership from it. */
  members: MeshData[];
  consumed: number;
  chain: Promise<void>;
  failure?: Error;
  shards: number;
  sources: (PendingInstancedShard | null)[]; // the queue entry each backed shard came from, in backed order
  /** Instanced occurrences backed; empty shard records are not instancing. */
  occurrences: number;
  /** The store list changed after a CPU release: this generation is kept durable but no longer answers. */
  stale?: Error;
  /** The turn its flat records hold: they are stored as they stand in memory (#14908). */
  turn?: ModelTurn | null;
  areas: MeshAreas; // per-entity mesh area of this generation, summed as one pass over the whole list would
  flatSealed?: boolean; // instancing lost, every flat record flushed by a seal and nothing written since (`flatComplete`)
  /** Replaced (or removed) before its generation began: superseded as soon as it does (#10876). */
  replaced?: boolean;
  /** A carry of the predecessor's shards is still pending: they count as this generation's shards (#10876). */
  carrying?: boolean;
  /** The store has listed this model: only then can its absence mean a removal (a shard may arrive first, #10876). */
  registered?: boolean;
  /** A seal is closing and acknowledging this generation: its writer takes no more appends (r4647508608). */
  sealing?: boolean;
  /** Flat arrays were moved in place since: nothing is released against it, and a seal stores the model again (#14895). */
  rewritten?: boolean;
  /** `ModelGeometryBacking.placement`, one for all generations of the model. */
  placement: StoredPlacement;
  revision: number; // the model's shard revision (`holdsDrawnShards`) whose set this generation holds
}

export interface ModelBackingStatus {
  modelId: string;
  generation: number;
  meshes: number;
  chunks: number;
  shards: number;
  storedBytes: number;
  pendingBytes: number;
  complete: boolean;
  instancedLost: boolean;
  error?: string;
}

/** A generation record with nothing in it yet. */
export function blankGeneration(
  key: string, meshes: MeshData[] | undefined, revision: number, previous?: Tracked,
  members: () => readonly MeshData[] = () => [], placement = previous?.placement,
): Tracked {
  return { key, number: (previous?.number ?? 0) + 1, meshes, members: [], consumed: 0, chain: Promise.resolve(),
    instancedLost: false, shards: 0, occurrences: 0, sources: [], areas: new Map(), placement: placement ?? newPlacement(members),
    retained: previous ? [...previous.retained, previous.key] : [], registered: previous?.registered, revision };
}

/** The store replaced this generation's geometry: not current for consumers from now on, even before its
 * successor begins (#10876). Its records stay durable for the tap's own replay and carry until retired. */
export function supersede(tracked: Tracked | undefined): void {
  if (!tracked) return;
  if (tracked.backing) tracked.backing.supersede(); else tracked.replaced = true;
}

/** One model's status row; `missedShards`: shards were enqueued before the tap started. */
export function backingStatusRow(modelId: string, tracked: Tracked, missedShards: boolean): ModelBackingStatus {
  const backing = tracked.backing;
  const instancedLost = tracked.instancedLost || missedShards;
  const error = tracked.stale ?? tracked.failure ?? backing?.writer.error;
  return {
    modelId, generation: tracked.number, meshes: tracked.consumed,
    chunks: backing?.directory.chunks.length ?? 0, shards: backing?.directory.shards.length ?? 0,
    storedBytes: backing?.directory.storedBytes ?? 0, pendingBytes: backing?.writer.pendingBytes ?? 0,
    complete: !!backing?.isComplete && !instancedLost && !tracked.failure && !tracked.stale && tracked.meshes !== undefined,
    instancedLost, ...(error ? { error: `${error.name}: ${error.message}` } : {}),
  };
}

/** This generation backs, awaits or has lost instanced occurrences of the model. */
export function holdsInstancing(tracked: Tracked): boolean { return tracked.occurrences > 0 || tracked.instancedLost || !!tracked.carrying; }

/** Instancing lost but every flat record durable: flat-only readback may answer (`flatComplete`). */
export function flatRecordsComplete(tracked: Tracked | undefined): boolean {
  const b = tracked?.backing;
  return !!tracked?.flatSealed && !!b && !tracked.failure && !tracked.stale && b.isCurrent && !b.writer.error && !b.writer.hasUnsealed
    && b.writer.pendingBytes === 0 && b.directory.chunks.every((c) => c.state === 'durable');
}

/** Appends a generation's new members one by one: spreading a large suffix (~100k+) into one call overflows the stack (r4655067160). */
export function appendMembers(target: MeshData[], items: readonly MeshData[]): void { for (const item of items) target.push(item); }

/**
 * The release allowlist (#10876): the model's current generation and the exact list it verified, only when
 * it is registered, acknowledged (sealed) and current, idle-complete (every listed mesh consumed, no shard
 * pending, carried or missed), not stale or failed, and backs resident arrays. Anything else: undefined.
 */
export function releaseCandidateOf(modelId: string, tracked: Tracked | undefined, acknowledged: Tracked | undefined, missedShards: boolean):
  { backing: ModelGeometryBacking; meshes: MeshData[] } | undefined {
  const backing = tracked?.backing, meshes = tracked?.meshes;
  if (!tracked || !backing || !meshes || !tracked.registered || acknowledged !== tracked || tracked.stale
    || tracked.failure || tracked.rewritten || tracked.instancedLost || tracked.carrying || tracked.replaced || missedShards
    || hasPendingInstancedShards(modelId)) return undefined;
  if (!backing.isCurrent || !backing.isComplete || tracked.consumed !== meshes.length || meshes.some(isReleasedMesh)) return undefined;
  return { backing, meshes };
}

/**
 * Writes what the scene moves into the tracked models it belongs to (#14895). A flat mesh is found by the array that was
 * written, so elements made in the session, whose ids lie above the file's, count too. Repeated shapes come from the file
 * alone (every `enqueueInstancedShards` is a loader's), so the file's id range finds them; ids two models share count for both.
 * A moved instance is kept in its model's own frame: `moveShapes` takes the heading and the alignment off (#14908, #14862).
 */
export function trackShapeMoves(tracked: ReadonlyMap<string, Tracked>, models: () => TapState['models']): ShapeMoveListener {
  let last: Move = [0, 0, 0];
  /** Elements of a storey move alike: one tuple for all, as a model can hold several hundred thousand of them. */
  const shared = (x: number, y: number, z: number): Move => (last[0] === x && last[1] === y && last[2] === z ? last : (last = [x, y, z]));
  return {
    rewritten(positions) {
      const ids = new Set(positions.values());
      for (const entry of tracked.values()) {
        const directory = entry.backing?.directory;
        // Asked on every step of a drag: a model without the element is not searched. One that is still being stored may not know it yet.
        if (entry.rewritten || (directory && directory.meshCount >= entry.consumed && ![...ids].some((id) => directory.has(id)))) continue;
        // A compact mesh was decoded before it was written.
        entry.rewritten = entry.members.some((mesh) => !mesh.compact && positions.has(mesh.positions));
      }
    },
    instancesMoved(moves) {
      const now = models();
      for (const [modelId, { placement }] of tracked) {
        const model = now.get(modelId);
        if (!model) continue;
        const from = model.idOffset ?? 0, to = model.maxExpressId ? from + model.maxExpressId : Infinity;
        for (const [id, [x, y, z]] of moves) {
          if (id < from || id > to) continue;
          const [dx, dy, dz] = placement.instanceMoves.get(id) ?? [0, 0, 0];
          placement.instanceMoves.set(id, shared(x + dx, y + dy, z + dz));
          placement.revision++;
        }
      }
    },
    // An element that has moved already stands at its lift: a later part of it joins it there.
    instancesLifted(modelId, lifts) {
      const placement = tracked.get(modelId)?.placement;
      if (placement) for (const [id, [x, y, z]] of lifts) if (!placement.instanceMoves.has(id)) { placement.instanceMoves.set(id, shared(x, y, z)); placement.revision++; }
    },
    instancesRemoved(ids) {
      const now = models();
      for (const [modelId, { placement }] of tracked) {
        const model = now.get(modelId);
        if (!model) continue;
        const from = model.idOffset ?? 0, to = model.maxExpressId ? from + model.maxExpressId : Infinity;
        for (const id of ids) if (id >= from && id <= to) { placement.removedInstances.add(id); placement.revision++; }
      }
    },
    movesOf: (modelId) => tracked.get(modelId)?.placement.instanceMoves,
  };
}
