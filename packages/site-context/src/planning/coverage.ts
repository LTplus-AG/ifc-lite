/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveContextCoverage } from '@ifc-lite/tiles3d';
import { assertContextBounds } from '../catalog/validate.js';
import type { ContextBounds } from '../catalog/types.js';
import type { ContextLayerPlan } from './plan.js';

/** A decoded query completion certificate. Never derive these regions from a
 * catalogue extent, requested rectangle, tile bbox, or geometry bounding box.
 * A complete region certifies all its terrain samples are decoded and usable;
 * omit holes, including no-data cells. Unknown/partial responses retain baseline.
 */
export interface ReceivedTerrainCoverage {
  /** `${providerId}/${datasetId}` from the admitted plan. */
  datasetKey: string;
  /** Stable identity of the received source/release/artifact. */
  sourceId: string;
  /** Identity established by frame/surface/vertical-operation admission.
   * Matching horizontal CRS labels alone do not establish compatibility. */
  compatibilityKey: string;
  state: 'complete' | 'partial' | 'unknown';
  regions: ContextBounds[];
}
export interface TerrainCoveragePatch {
  bounds: ContextBounds;
  /** null means retain the existing baseline surface here. */
  sourceId: string | null;
}
export interface ReceivedTerrainPlan {
  patches: TerrainCoveragePatch[];
  complete: boolean;
  issues: string[];
}

/** Resolve planned alternatives using actual admitted received data. Rust owns
 * partitioning and work bounds. This plan describes masks; rendering must apply
 * their clipping before replacing baseline geometry. Metadata/runtime failure
 * produces an explicit all-baseline result, never a speculative replacement.
 */
export async function planReceivedTerrainCoverage(
  bounds: ContextBounds,
  plan: ContextLayerPlan,
  compatibilityKey: string,
  received: ReceivedTerrainCoverage[],
  wasm?: { url?: string | URL; bytes?: Uint8Array },
): Promise<ReceivedTerrainPlan> {
  assertContextBounds(bounds);
  if (plan.kind !== 'terrain') throw new RangeError('received terrain coverage requires a terrain layer plan');
  if (received.length > 64 || plan.patches.length > 4096) throw new RangeError('received terrain planning budget exceeded');
  if (!compatibilityKey.length || compatibilityKey.length > 512
    || received.some(evidence => !evidence.sourceId.length || evidence.sourceId.length > 512
      || !evidence.compatibilityKey.length || evidence.compatibilityKey.length > 512 || evidence.datasetKey.length > 1024)
    || received.reduce((n, evidence) => n + evidence.regions.length, 0) > 256) {
    throw new RangeError('received terrain evidence identity/region budget exceeded');
  }
  if (plan.patches.reduce((n, p) => n + p.choices.length, 0) > 8192) throw new RangeError('terrain plan choice budget exceeded');
  // Preserve choice precedence across spatial patches. First-seen ordering
  // would put a west-only baseline ahead of the preferred east-side source.
  const evidenceKeys = new Set(received.map(evidence => evidence.datasetKey));
  const predecessors = new Map<string, Set<string>>();
  for (const patch of plan.patches) {
    const keys = [...new Set(patch.choices.map(choice => `${choice.providerId}/${choice.datasetId}`).filter(key => evidenceKeys.has(key)))];
    for (let i = 0; i < keys.length; i++) {
      const before = predecessors.get(keys[i]) ?? new Set<string>();
      for (let j = 0; j < i; j++) before.add(keys[j]);
      predecessors.set(keys[i], before);
    }
  }
  const orderedKeys: string[] = [];
  while (predecessors.size) {
    const next = [...predecessors.keys()].sort().find(key => predecessors.get(key)?.size === 0);
    if (!next) throw new RangeError('terrain plan has inconsistent source preference');
    orderedKeys.push(next);
    predecessors.delete(next);
    for (const before of predecessors.values()) before.delete(next);
  }
  const candidates: Omit<ReceivedTerrainCoverage, 'datasetKey'>[] = [];
  for (const key of orderedKeys) for (const evidence of received) if (evidence.datasetKey === key) {
    candidates.push({ sourceId: evidence.sourceId, compatibilityKey: evidence.compatibilityKey,
      state: evidence.state, regions: evidence.regions });
  }
  try {
    const json = await resolveContextCoverage(JSON.stringify({ bounds, compatibilityKey, candidates }), wasm);
    const result = JSON.parse(json) as Omit<ReceivedTerrainPlan, 'issues'>;
    return { ...result, issues: [] };
  } catch (error) {
    return {
      patches: [{ bounds: [...bounds], sourceId: null }],
      complete: false,
      issues: [`received-terrain-coverage-unavailable: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
}
