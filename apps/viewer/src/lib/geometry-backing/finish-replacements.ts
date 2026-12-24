/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Completes the stored copy that replaces one of a released model (#14908). A turn stores the model again, and only
 * a seal makes a copy answer. The release seals the first one; without this, nothing sealed a later one, and exports,
 * drawings and clash checks of the model were refused from then on.
 *
 * A copy with shapes still in memory can go on changing, so it is completed when somebody reads (`ready`): the one of a
 * model that joined a released one (drawing the released one again frees the repeated shapes of every model in the scene),
 * and the one of a released model that got a new element (#15013). Not while a model loads: every batch after a seal
 * would store the model from the start.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { releasedReplaysIdle } from './released-scene-replay';
import type { Tracked } from './store-backing-tap-model';

/** Nothing of it is left in memory, so nothing of it can still be moved there. An empty mesh has nothing to release. */
const whollyReleased = (meshes: readonly MeshData[] | undefined): boolean =>
  !!meshes?.some(isReleasedMesh) && meshes.every((mesh) => isReleasedMesh(mesh) || (!mesh.compact && mesh.positions.length === 0));

/** Not whole, or not where its shapes are: a shape in memory was moved after it was stored next to released ones. */
const isOpen = ({ meshes, backing, stale, failure, instancedLost, flatSealed, rewritten }: Tracked): boolean =>
  meshes !== undefined && !stale && !failure && !(instancedLost && flatSealed)
  && (!backing?.isComplete || (!!rewritten && meshes.some(isReleasedMesh)));

export class ReplacementFinisher {
  private enabled = false;
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly tracked: ReadonlyMap<string, Tracked>, private readonly seal: (modelId: string) => Promise<unknown>,
    private readonly loading: (modelId: string) => boolean) {}

  /** From now on, and for what was replaced already. */
  enable(): void {
    this.enabled = true;
    for (const [modelId, { backing }] of this.tracked) if (!backing?.isComplete) this.begin(modelId);
  }

  /** The model's copy was replaced. */
  begin(modelId: string): void {
    if (!this.enabled || this.running.has(modelId) || !whollyReleased(this.tracked.get(modelId)?.meshes)) return;
    this.running.set(modelId, this.finish(modelId, ({ meshes }) => whollyReleased(meshes)));
  }

  /** Complete every open copy, for a reader. True when it had to wait: what the reader found out before may have changed. */
  async ready(): Promise<boolean> {
    let waited = this.busy;
    await this.done();
    if (!this.enabled) return waited;
    for (const [modelId, copy] of this.tracked) {
      if (!isOpen(copy) || this.running.has(modelId) || this.loading(modelId)) continue;
      this.running.set(modelId, this.finish(modelId, isOpen));
      waited = true;
    }
    await this.done();
    return waited;
  }

  get busy(): boolean { return this.running.size > 0; }

  /** Resolves once no replacement is left to complete. One that failed counts as done: its readers say why. */
  async done(): Promise<void> { while (this.running.size > 0) await Promise.all(this.running.values()); }

  private async finish(modelId: string, wanted: (copy: Tracked) => boolean): Promise<void> {
    try {
      for (let copy = this.tracked.get(modelId); copy && wanted(copy);) {
        await copy.chain;
        // The scene draws released shapes from the copy that the seal deletes: let it finish first.
        await releasedReplaysIdle();
        if (this.tracked.get(modelId) === copy) await this.seal(modelId);
        const next = this.tracked.get(modelId);
        if (next === copy) break;
        copy = next; // replaced again meanwhile
      }
    } catch (error) {
      console.error(`[GeometryBacking] ${modelId}: its new stored copy could not be completed`, error);
    }
    this.running.delete(modelId);
  }
}
