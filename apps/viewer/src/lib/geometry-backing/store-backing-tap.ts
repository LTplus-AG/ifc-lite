/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Test/debug-only ingestion of the loader's output into the live geometry backing (#10264); nothing releases CPU
 * geometry here. Each model's store list is mirrored: an in-place grow appends its suffix; any other change (new or
 * shorter array, content bump, removal) starts a generation staged beside the acknowledged one until a seal
 * acknowledges it. The backing holds exactly the shards the scene drew; a content bump (or shards enqueued before the
 * tap) loses instancing until a fresh set is stated whole (`instanced-resupply.ts`). A writer failure stops that
 * model's chain and shows in `status()`. Shapes moved in place are reported by `moved-shapes.ts`; other rewrites inside
 * the existing typed arrays are not seen here.
 */

import { decodeInstancedShard, type DecodedInstancedShard, type MeshData } from '@ifc-lite/geometry';
import type { StoreApi } from 'zustand';
import { type InstancedShardSupply, type PendingInstancedShard, hasPendingInstancedShards, instancedShardGeneration, instancedShardModelEpoch, subscribeInstancedShards, subscribeInstancedShardSupply } from '@/store/instancedShardQueue';
import { PreTapSupply } from './pre-tap-supply';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { applyFederationOffsetToShard } from '@/components/viewer/instancedFederationOffset';
import { addMeshAreas } from './released-mesh-areas';
import { appendMembers, backingStatusRow, blankGeneration, contentWatch, flatRecordsComplete, holdsInstancing, releaseCandidateOf, supersede, trackShapeMoves, type ModelBackingStatus, type TapState, type Tracked } from './store-backing-tap-model';
import { acceptStatement, admitShard, statementVoided, supplyPoint, type SupplyPoint } from './instanced-resupply';
import { notifyReleasedGeometryMetadataChanged, setReleasedGeometryMetadata } from './released-geometry-metadata';
import { type PreviousGeneration, replayStoreList } from './generation-replay';
import { subscribeShapeMoves } from './moved-shapes';
import { carryBackedShards } from './carry-shards';
import { ReplacementFinisher } from './finish-replacements';
import { GeometryBackingRegistry, type ModelBackingOptions, type ModelGeometryBacking } from './geometry-backing-registry';
import type { BackingDatabaseOptions } from './backing-database';

export type { ModelBackingStatus, TapState } from './store-backing-tap-model';

const APPEND_BATCH = 256;

export class StoreGeometryBackingTap {
  private readonly tracked = new Map<string, Tracked>();
  private readonly contentChange: ReturnType<typeof contentWatch>;
  private readonly stops: Array<() => void> = [];
  private readonly preTap = new PreTapSupply(); // the shards this tap never saw: `pre-tap-supply.ts`
  private readonly acknowledged = new Map<string, Tracked>(); // per model, the last generation acknowledged complete: the only replay source
  private stopped = false; private sequence = 0;
  private readonly unbacked = new WeakSet<PendingInstancedShard>(); // ingested, never backed: not membership
  private readonly removals = new Set<Promise<void>>(); // deferred cleanups of removed models' generations, awaited by `whenIdle` (#10876)
  private readonly revisions = new Map<string, number>(); // per model: moved by every change to the drawn shard set
  /** Once the app released the models, completes each copy that replaces one of theirs (#14908). */
  readonly replacements = new ReplacementFinisher(this.tracked, (modelId) => this.seal(modelId),
    (modelId) => ['pending', 'streaming-geometry'].includes(this.store.getState().models.get(modelId)?.loadState ?? ''));
  private bump(modelId: string): number { const r = (this.revisions.get(modelId) ?? 0) + 1; this.revisions.set(modelId, r); return r; }
  /** The scene draws no shard of the model any more (its stored scene was withdrawn, #14711): what it supplies next is its whole set, and stands where the file has it. */
  private restart(modelId: string, tracked = this.tracked.get(modelId)): void { if (!tracked || tracked.stale) return; tracked.placement.instanceMoves.clear(); tracked.placement.revision++;
    if (holdsInstancing(tracked)) { this.bump(modelId); this.regenerate(modelId, tracked.meshes, 'none'); } }

  private constructor(
    private readonly registry: GeometryBackingRegistry,
    private readonly store: StoreApi<TapState>,
    private readonly options: ModelBackingOptions,
  ) {
    this.contentChange = contentWatch(store.getState());
  }

  static async start(store: StoreApi<TapState>, options: ModelBackingOptions & { database?: BackingDatabaseOptions } = {}):
    Promise<StoreGeometryBackingTap> {
    const registry = await GeometryBackingRegistry.open(options.database);
    const tap = new StoreGeometryBackingTap(registry, store, options);
    tap.stops.push(store.subscribe(() => tap.sync(store.getState()))); // not the state handed over: a listener before this one may have bumped it since
    tap.stops.push(subscribeInstancedShardSupply((supply) => tap.onSupply(supply)));
    tap.stops.push(subscribeInstancedShards((event) => {
      // Dropped or discarded before upload: the backing must hold exactly what the scene drew. A full
      // discard (a reset) moved the generation: abandon. Otherwise withhold just those shards.
      if (event.kind === 'discarded' || event.kind === 'dropped') {
        const g = instancedShardGeneration();
        for (const id of event.modelIds) {
          if (event.full) tap.abandon(id, { generation: g - 1, epoch: Infinity });
          else tap.withhold(id, (event.withheld ?? []).filter((shard) => shard.modelId === id));
        }
        return;
      }
      if (event.kind === 'unattested') { for (const id of event.modelIds) tap.abandon(id, supplyPoint(id)); return; } // drawn, never attested
      if ((event.kind !== 'enqueued' && event.kind !== 'adopted') || !event.shards) return;
      for (const modelId of event.modelIds) tap.preTap.seen(modelId);
      for (const shard of event.shards) tap.ingestShard(shard);
    }));
    tap.stops.push(subscribeShapeMoves(trackShapeMoves(tap.tracked, () => store.getState().models)));
    tap.stops.push(tap.preTap.followWithdrawals((modelId) => tap.restart(modelId)));
    tap.sync(store.getState());
    // Only a complete, current generation answers; anything else is unavailable.
    setReleasedGeometryMetadata({ bounds: (modelId, id) => tap.completeBacking(modelId)?.reader.entityBounds(id),
      area: (modelId, id) => (tap.completeBacking(modelId) ? tap.tracked.get(modelId)?.areas.get(id) : undefined) });
    return tap;
  }

  get registryHandle(): GeometryBackingRegistry { return this.registry; }

  private completeBacking(modelId: string): ModelGeometryBacking | undefined {
    const tracked = this.tracked.get(modelId), backing = tracked?.backing;
    return backing && !tracked.failure && !tracked.stale && backing.isCurrent && backing.isComplete ? backing : undefined;
  }

  /** The model's current backing generation, for readback consumers. */
  backing(modelId: string): ModelGeometryBacking | undefined {
    const tracked = this.tracked.get(modelId);
    return tracked && !tracked.stale ? tracked.backing : undefined;
  }

  /** The acknowledged generation holds exactly the shards the scene draws: nothing ingested or withheld since, none still queued. */
  holdsDrawnShards(modelId: string): boolean {
    const ack = this.acknowledged.get(modelId); return !!ack && ack.revision === this.drawnShardRevision(modelId) && !hasPendingInstancedShards(modelId);
  }
  drawnShardRevision(modelId: string): number { return this.revisions.get(modelId) ?? 0; }

  /** The last acknowledged generation and its store members: what released meshes are replayed from. */
  replaySource(modelId: string): PreviousGeneration | undefined {
    const ack = this.acknowledged.get(modelId); return ack && { meshes: ack.members, backing: ack.backing, turn: ack.turn, placeOf: (mesh) => modelRotationBaker.placeOf(modelId, mesh) };
  }

  private sync(state: TapState): void {
    if (this.stopped) return;
    const { versionChanged, onlyTurned } = this.contentChange(state);
    for (const [modelId, model] of state.models) {
      const meshes = model.geometryResult?.meshes;
      const tracked = this.tracked.get(modelId);
      if (tracked) tracked.registered = true;
      if (!tracked) {
        // A list already released when the tap first sees it (a restart after release-for-test) has no arrays
        // to back and no acknowledged generation to replay from: never back its empty records (#10876).
        if (meshes?.some(isReleasedMesh)) {
          const stale = blankGeneration(`${modelId}\u0001${++this.sequence}`, meshes, this.drawnShardRevision(modelId));
          stale.stale = new Error('The store list was released before the tap saw it; nothing can be backed');
          stale.consumed = meshes.length;
          this.tracked.set(modelId, stale);
          console.error(`[GeometryBacking] ${modelId}: ${stale.stale.message}`);
        } else this.regenerate(modelId, meshes, 'none');
        this.tracked.get(modelId)!.registered = true;
        continue;
      }
      // A content change other than a turn loses committed instancing until re-supply is proved, on EVERY path, including the
      // stale exit below that builds no successor now: a later carry must not revive it (#10876).
      if (versionChanged && !onlyTurned && (tracked.occurrences > 0 || tracked.carrying) && !tracked.instancedLost) {
        tracked.instancedLost = true; tracked.lostAt = supplyPoint(modelId);
      }
      // First geometry of a model whose shards arrived earlier: an append.
      if (!versionChanged && tracked.meshes === undefined && tracked.consumed === 0 && meshes) tracked.meshes = meshes;
      // A stale generation answers nothing; only a fresh resident list may replace it (#10876).
      if (tracked.stale && !(meshes && meshes !== tracked.meshes && meshes.length > 0 && !meshes.some(isReleasedMesh))) continue;
      if (versionChanged || meshes !== tracked.meshes || (meshes && meshes.length < tracked.consumed)) {
        // Released members are replayed from the acknowledged generation, which stays
        // durable until the replacement commits (`regenerate`).
        this.regenerate(modelId, meshes, !holdsInstancing(tracked) ? 'none' : versionChanged && !onlyTurned ? 'lost' : 'carry');
        continue;
      }
      if (meshes && meshes.length > tracked.consumed) {
        if (meshes.slice(tracked.consumed).some(isReleasedMesh)) {
          tracked.stale = new Error('Released meshes were appended; they have no arrays to back');
          supersede(tracked);
          console.error(`[GeometryBacking] ${modelId}: ${tracked.stale.message}`);
          notifyReleasedGeometryMetadataChanged();
          continue;
        }
        // Sealed, or being sealed (its writer is closing): the late append goes to a successor.
        if (this.acknowledged.get(modelId) === tracked || tracked.sealing) this.regenerate(modelId, meshes, 'carry');
        else this.appendSuffix(tracked, meshes);
      }
    }
    for (const [modelId, tracked] of [...this.tracked]) {
      // Only a model the store has listed can be removed: a shard may arrive before its model registers.
      if (tracked.registered && !state.models.has(modelId)) this.drop(modelId, 'Model was removed');
    }
  }

  private regenerate(modelId: string, meshes: MeshData[] | undefined, shards: 'none' | 'carry' | 'lost' | 'withhold', withheld?: ReadonlySet<PendingInstancedShard>): void {
    const previous = this.tracked.get(modelId);
    // A retained handle (the acknowledged one included) must never answer the geometry the store just replaced.
    supersede(previous);
    if (this.acknowledged.get(modelId) !== previous) supersede(this.acknowledged.get(modelId));
    const key = `${modelId}\u0001${++this.sequence}`;
    const next: Tracked = { turn: modelRotationBaker.turnOf(modelId), ...blankGeneration(key, meshes, this.drawnShardRevision(modelId), previous, () => this.tracked.get(modelId)?.members ?? []),
      // Lost instancing is sticky: no later edit may fall back to pre-loss (stale) occurrences.
      instancedLost: shards === 'lost' || shards === 'withhold' || (shards === 'carry' && !!previous?.instancedLost),
      lostAt: shards === 'lost' ? supplyPoint(modelId) : shards === 'withhold' ? { ...supplyPoint(modelId), epoch: instancedShardModelEpoch(modelId) - 1 } : previous?.lostAt,
      ...(shards === 'carry' && { resupply: previous?.resupply, supplied: previous?.supplied }), carrying: shards === 'carry' || shards === 'withhold' };
    if (shards === 'lost') next.placement = { ...next.placement, instanceMoves: new Map(), removedInstances: new Set() }; // both were about the lost shards
    const preTap = this.preTap.lost(modelId); if (preTap && !next.instancedLost) { next.instancedLost = true; next.lostAt = preTap; } // drawn before the tap
    const begun = (previous?.chain ?? Promise.resolve()).then(async () => {
      next.backing = await this.registry.begin(key, this.options);
      next.backing.placement = next.placement;
      if (next.replaced) next.backing.supersede(); // replaced again before it began
      if (shards === 'withhold' || (shards === 'carry' && (!next.instancedLost || next.resupply))) {
        // Resolved after the chain. A re-supplying predecessor holds only fresh shards; `withhold` keeps all the scene drew.
        const source = shards === 'withhold' || next.resupply || (previous?.backing && !previous.failure) ? previous : this.acknowledged.get(modelId);
        // A failed predecessor may have drawn shards the acknowledged fallback lacks: lost, never sealed without them (r4655067145).
        if (!source?.backing || source.failure || (previous?.failure && source !== previous) || (source.instancedLost && !next.resupply && shards !== 'withhold')) { next.instancedLost = true; next.lostAt ??= supplyPoint(modelId); }
        else await carryBackedShards(source, next, withheld); // `carry-shards.ts`
      }
      next.carrying = false;
    });
    next.chain = this.settle(next, begun);
    this.tracked.set(modelId, next);
    // A content bump keeps the list identity; the provider now answers from an incomplete generation.
    if (previous) notifyReleasedGeometryMetadataChanged();
    if (meshes && meshes.length > 0) {
      if (meshes.some(isReleasedMesh)) this.replay(modelId, next, meshes);
      else this.appendSuffix(next, meshes);
    }
    this.replacements.begin(modelId);
  }

  /** Released members come from the acknowledged generation's records, chunk by chunk (no CPU restore). */
  private replay(modelId: string, next: Tracked, meshes: MeshData[]): void {
    const list = meshes.slice(); next.consumed = list.length; next.members = list;
    this.enqueue(next, async () => {
      // Captured when the step runs: overlapping edits all replay from the one acknowledged source,
      // and a released copy of a copy reaches its record through its ancestry.
      for await (const batch of replayStoreList(list, this.replaySource(modelId) ?? { meshes: undefined, backing: undefined }, APPEND_BATCH)) {
        addMeshAreas(next.areas, batch);
        await this.writer(next).append(batch);
      }
    });
  }

  private writer(tracked: Tracked): ModelGeometryBacking['writer'] {
    if (!tracked.backing) throw new Error('Geometry backing generation was not started');
    return tracked.backing.writer;
  }

  private appendSuffix(tracked: Tracked, meshes: MeshData[]): void {
    const from = tracked.consumed, to = meshes.length;
    tracked.consumed = to;
    const slice = meshes.slice(from, to); // snapshot the suffix now: the array keeps growing in place
    appendMembers(tracked.members, slice);
    addMeshAreas(tracked.areas, slice); // while the arrays are resident
    this.enqueue(tracked, async () => {
      for (let i = 0; i < slice.length; i += APPEND_BATCH) {
        await this.writer(tracked).append(slice.slice(i, i + APPEND_BATCH));
      }
    });
  }

  private ingestShard(entry: PendingInstancedShard, { modelId, bytes } = entry): void {
    if (this.stopped) return;
    // A sealed generation's writer is closed: stage a successor that carries it, then append there.
    if (!this.tracked.has(modelId)) this.regenerate(modelId, undefined, 'none');
    else if (this.acknowledged.get(modelId) === this.tracked.get(modelId) || this.tracked.get(modelId)!.sealing) this.regenerate(modelId, this.tracked.get(modelId)!.meshes, 'carry');
    const target = this.tracked.get(modelId)!;
    target.revision = this.bump(modelId); // drawn from now on, admitted or not
    // A stale generation answers nothing and takes nothing more (released arrays are terminal, #10876).
    if (target.stale) { this.unbacked.add(entry); return; }
    if (!admitShard(target, supplyPoint(modelId))) { this.unbacked.add(entry); return; } // `instanced-resupply.ts`
    target.shards++;
    // Decode a private copy: the drain may transfer or reuse the queued bytes. A shard that does not decode is a
    // failure of this generation (never acknowledged), not an exception that skips it unrecorded (#10876).
    let shard: DecodedInstancedShard;
    try { shard = decodeInstancedShard(bytes.slice(0)); } catch (error) {
      this.unbacked.add(entry);
      void this.settle(target, Promise.reject(error));
      return;
    }
    target.occurrences += shard.instances.length;
    if (target.resupply) target.resupply.received++;
    this.enqueue(target, async () => {
      // Re-home ids into the federated id space, as the drain does: backed occurrences answer the ids picks use.
      // Read when the append runs: a shard may arrive before its model registers (the drain waits for it too).
      // Still unregistered by then: its instancing is not backed (fail closed). No offset: model 0's space.
      const model = this.store.getState().models.get(modelId);
      if (!model) {
        this.unbacked.add(entry); target.instancedLost = true; if (target.resupply) target.resupply.broken = true;
        console.error(`[GeometryBacking] shard for unregistered model ${modelId}; its instancing is not backed`); return;
      }
      applyFederationOffsetToShard(shard, model.idOffset ?? 0);
      // Recorded in backed order (after any carried shards), for `withhold`.
      await this.writer(target).appendInstancedShard(shard); target.sources.push(entry);
    });
  }

  /** Lost instancing is whole again only by the model's own statement, matched shard for shard. */
  private onSupply(supply: InstancedShardSupply): void {
    const tracked = this.stopped ? undefined : this.tracked.get(supply.modelId);
    if (tracked) { acceptStatement(tracked, supply); if (!tracked.instancedLost) this.preTap.resupplied(supply.modelId); }
  }

  /** Shards dropped before upload: keep exactly what the scene drew, lost until the rest is stated. */
  private withhold(modelId: string, entries: readonly PendingInstancedShard[]): void {
    const tracked = this.stopped ? undefined : this.tracked.get(modelId); // resolved against backed order once the chain settles
    // A never-backed entry was never membership: withholding it changes nothing it held.
    if (tracked && this.store.getState().models.has(modelId)) { this.bump(modelId); this.regenerate(modelId, tracked.meshes, 'withhold', new Set(entries.filter((e) => !this.unbacked.has(e)))); }
  }

  /** Instancing whose shards were dropped before upload: a fresh lost generation, never carrying the abandoned shards. */
  private abandon(modelId: string, lostAt: SupplyPoint): void {
    const tracked = this.stopped ? undefined : this.tracked.get(modelId);
    if (!tracked || !this.store.getState().models.has(modelId)) return;
    this.bump(modelId); this.regenerate(modelId, tracked.meshes, 'lost');
    this.tracked.get(modelId)!.lostAt = lostAt;
  }

  private enqueue(tracked: Tracked, step: () => Promise<void>): void {
    tracked.flatSealed = false; // a write after the seal: its flat records are no longer proven whole
    tracked.chain = this.settle(tracked, tracked.chain.then(() => (tracked.failure ? undefined : step())));
  }

  /** Record the first failure per generation; later steps are skipped, not retried. */
  private settle(tracked: Tracked, step: Promise<void>): Promise<void> {
    return step.then(undefined, (error: unknown) => {
      if (tracked.failure) return;
      tracked.failure = error instanceof Error ? error : new Error(String(error));
      console.error('[GeometryBacking] model backing failed; CPU geometry must stay resident', tracked.failure);
      notifyReleasedGeometryMetadataChanged(); // its bounds and areas stop answering in place
    });
  }

  private drop(modelId: string, reason: string): void {
    const tracked = this.tracked.get(modelId); if (!tracked) return;
    this.tracked.delete(modelId);
    const acknowledged = this.acknowledged.get(modelId);
    this.acknowledged.delete(modelId);
    supersede(tracked); // a retained handle stops being current now, not once the pending append ends
    if (acknowledged !== tracked) supersede(acknowledged);
    notifyReleasedGeometryMetadataChanged();
    // Retire exactly this model's generations; `whenIdle` (and so `stop`) waits for them (#10876).
    const removal = this.settle(tracked, tracked.chain.then(async () => {
      for (const key of [...tracked.retained, tracked.key]) await this.registry.invalidate(key, reason);
    }));
    this.removals.add(removal);
    void removal.then(() => { this.removals.delete(removal); });
  }

  /** Resolve once every queued append has been handed to its writer. `only`: of one model. */
  async whenIdle(only?: string): Promise<void> { // steps may enqueue more steps or regenerate: settle until nothing moved
    for (const chains = () => [...this.selected(only).map(([, tracked]) => tracked.chain), ...(only === undefined ? this.removals : [])]; ;) {
      const before = chains(); await Promise.all(before);
      const now = chains(); if (now.length === before.length && now.every((chain, i) => chain === before[i])) return;
    }
  }

  private selected(only?: string): [string, Tracked][] { return [...this.tracked].filter(([modelId]) => only === undefined || modelId === only); }

  /** Close every model's writer and acknowledge complete generations. `only`: of one model. */
  async seal(only?: string): Promise<ModelBackingStatus[]> {
    // A statement holds only while its queue generation does: a full discard since (even of nothing, so with
    // no event) voids it. Checked again after every await, so one during the seal is never acknowledged.
    const voided = (modelId: string, tracked: Tracked) => {
      if (statementVoided(tracked, supplyPoint(modelId))) { this.abandon(modelId, { ...tracked.supplied! }); return true; } return false;
    };
    for (const [modelId, tracked] of this.selected(only)) voided(modelId, tracked);
    await this.whenIdle(only);
    // Shapes that were moved after they were stored are stored again, where they are now (#14895). Released ones of the same list are replayed.
    for (const [modelId, { rewritten, meshes, occurrences, carrying, instancedLost, stale }] of this.selected(only)) {
      if (rewritten && !stale) this.regenerate(modelId, meshes, occurrences > 0 || carrying || instancedLost ? 'carry' : 'none');
    }
    await this.whenIdle(only);
    let acknowledged = false;
    for (const [modelId, tracked] of this.selected(only)) {
      // No geometry yet (`geometryResult: null` before the first batch) is not an empty model: never acknowledged.
      if (voided(modelId, tracked) || tracked.failure || tracked.stale || !tracked.backing || tracked.meshes === undefined) continue;
      if (tracked.instancedLost) { // never acknowledged; its flat records alone answer flat-only readers once flushed
        const flushed = tracked.backing.writer.flush().then(() => { tracked.flatSealed = this.tracked.get(modelId) === tracked && !tracked.failure; });
        await this.settle(tracked, flushed); acknowledged ||= !!tracked.flatSealed; continue;
      }
      if (this.missedShards(modelId) || hasPendingInstancedShards(modelId)) continue; // undrawn shards: not what the scene shows yet
      const backing = tracked.backing;
      tracked.sealing = true; // from here its writer closes: a late append or shard stages a successor
      await this.settle(tracked, backing.acknowledge().then(async (ack) => {
        // Only a verified, complete, still-current replacement whose statement still holds may retire what it replaces.
        if (!this.registry.verify(ack) || this.tracked.get(modelId) !== tracked || tracked.failure || voided(modelId, tracked) || hasPendingInstancedShards(modelId) || this.missedShards(modelId)) return; // an upload during the wait: r4655067178
        acknowledged ||= this.acknowledged.get(modelId) !== tracked;
        tracked.supplied = undefined;
        this.acknowledged.set(modelId, tracked);
        for (const old of tracked.retained.splice(0)) await this.registry.invalidate(old, 'Replaced by an acknowledged generation');
      }));
    }
    if (acknowledged) notifyReleasedGeometryMetadataChanged(); // complete generations answer in place
    return this.status();
  }

  /** The release allowlist (#10876): the current generation and the exact list it verified (`releaseCandidateOf`). */
  releaseCandidate(modelId: string): { backing: ModelGeometryBacking; meshes: MeshData[] } | undefined {
    return releaseCandidateOf(modelId, this.tracked.get(modelId), this.acknowledged.get(modelId), this.missedShards(modelId));
  }

  /** The current generation lost only its instancing and every flat record is sealed and durable (`BackingSource.flatComplete`). */
  flatComplete(modelId: string): boolean { return flatRecordsComplete(this.tracked.get(modelId)); }
  private missedShards(modelId: string): boolean { return this.preTap.missed(modelId); } // drawn, never seen here

  status(): ModelBackingStatus[] {
    return [...this.tracked].map(([modelId, tracked]) => backingStatusRow(modelId, tracked, this.missedShards(modelId)));
  }

  /** Stop observing and delete this page's backing. */
  async stop(): Promise<void> {
    this.stopped = true;
    setReleasedGeometryMetadata(null);
    for (const stop of this.stops.splice(0)) stop();
    // Every owned chain AND every pending removal (their deletes included) before the registry and its database
    // close: a deferred delete after close would leave orphan records (#10876). Failures are settled.
    await this.whenIdle(); await this.replacements.done();
    this.tracked.clear(); this.acknowledged.clear();
    await this.registry.close();
  }
}
