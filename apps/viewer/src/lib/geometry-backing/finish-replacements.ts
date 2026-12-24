/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Completes the stored copy that replaces one of a released model (#14908). A turn stores the model again, and only
 * a seal makes a copy answer. The release seals the first one; without this, nothing sealed a later one, and exports,
 * drawings and clash checks of the model were refused from then on.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { releasedReplaysIdle } from './released-scene-replay';
import type { Tracked } from './store-backing-tap-model';

/** Nothing of it is left in memory, so nothing of it can still be moved there. An empty mesh has nothing to release. */
const whollyReleased = (meshes: readonly MeshData[] | undefined): boolean =>
  !!meshes?.some(isReleasedMesh) && meshes.every((mesh) => isReleasedMesh(mesh) || (!mesh.compact && mesh.positions.length === 0));

export class ReplacementFinisher {
  private enabled = false;
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly tracked: ReadonlyMap<string, Tracked>, private readonly seal: (modelId: string) => Promise<unknown>) {}

  /** From now on, and for what was replaced already. */
  enable(): void {
    this.enabled = true;
    for (const [modelId, { backing }] of this.tracked) if (!backing?.isComplete) this.begin(modelId);
  }

  /** The model's copy was replaced. */
  begin(modelId: string): void {
    if (!this.enabled || this.running.has(modelId) || !whollyReleased(this.tracked.get(modelId)?.meshes)) return;
    this.running.set(modelId, this.finish(modelId));
  }

  get busy(): boolean { return this.running.size > 0; }

  /** Resolves once no replacement is left to complete. One that failed counts as done: its readers say why. */
  async done(): Promise<void> { while (this.running.size > 0) await Promise.all(this.running.values()); }

  private async finish(modelId: string): Promise<void> {
    try {
      for (let copy = this.tracked.get(modelId); copy && whollyReleased(copy.meshes);) {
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
