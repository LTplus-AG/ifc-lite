/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which of a model's instanced shards the backing tap has not seen (#10264).
 *
 * Shards drawn before the tap started cannot be backed: the model's instancing is
 * lost at the supply point it had when the tap started, and only a fresh supply
 * after that point, stated whole and drawn (`instanced-resupply.ts`), replaces
 * them. The comparison with the shard events starts from the revision each model
 * had at start, so the historical gap neither blocks that fresh supply forever nor
 * hides a later shard the tap misses. A stored scene that was withdrawn (#14711)
 * moves that start: what it drew is off the scene, whether the tap saw it or not.
 */

import { instancedShardModelIds, instancedShardRevision, instancedShardsSince, subscribeInstancedShardWithdrawals } from '@/store/instancedShardModels';
import { supplyPoint, type SupplyPoint } from './instanced-resupply';

export class PreTapSupply {
  private readonly baseline = new Map<string, number>();
  private readonly lostAt = new Map<string, SupplyPoint>();
  /** Per model: the revision it had at each shard event seen since the baseline. */
  private readonly events = new Map<string, number[]>();

  constructor() {
    for (const id of instancedShardModelIds()) {
      this.baseline.set(id, instancedShardRevision(id));
      if (instancedShardsSince(id, 0)) this.lostAt.set(id, supplyPoint(id)); // not when all it drew was withdrawn again
    }
  }

  /** The tap was handed shards of the model. */
  seen(modelId: string): void {
    const events = this.events.get(modelId), revision = instancedShardRevision(modelId);
    if (events) events.push(revision); else this.events.set(modelId, [revision]);
  }

  /** Move the baseline past every stored scene that is withdrawn; `emptied` hears of a model that has drawn nothing since. Returns the unsubscribe. */
  followWithdrawals(emptied: (modelId: string) => void): () => void {
    return subscribeInstancedShardWithdrawals((modelId, revision) => {
      if (revision < (this.baseline.get(modelId) ?? 0)) return; // some of what it drew before the baseline is still there
      this.baseline.set(modelId, revision);
      this.lostAt.delete(modelId);
      this.events.set(modelId, (this.events.get(modelId) ?? []).filter((at) => at > revision));
      if (revision === instancedShardRevision(modelId)) emptied(modelId);
    });
  }

  /** Shards noted for the model since the baseline that the tap never saw as events. */
  missed(modelId: string): boolean {
    return instancedShardRevision(modelId) > (this.baseline.get(modelId) ?? 0) + (this.events.get(modelId)?.length ?? 0);
  }

  /** Where the model's pre-tap instancing is lost, until a fresh supply is accepted whole. */
  lost(modelId: string): SupplyPoint | undefined { return this.lostAt.get(modelId); }

  resupplied(modelId: string): void { this.lostAt.delete(modelId); }
}
