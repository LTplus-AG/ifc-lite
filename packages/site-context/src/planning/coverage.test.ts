/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planContext } from './plan.js';
import { planReceivedTerrainCoverage, type ReceivedTerrainCoverage } from './coverage.js';
import { SWISS_CONTEXT_CATALOG } from '../providers/swiss-catalog.js';
import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';

const bounds: ContextBounds = [8.54, 47.37, 8.55, 47.38];
const east: ContextBounds = [8.545, 47.37, 8.55, 47.38];
const key = 'admitted:terrain:LN02:operation-v1';
const base = SWISS_CONTEXT_CATALOG.datasets.find(d => d.layers.includes('terrain'))!;
function descriptor(providerId: string, region: ContextBounds, priority: number): ContextDatasetDescriptor {
  return { ...base, providerId, datasetId: 'terrain', priority, coverage: { bounds: [region], confidence: 'verified' } };
}
const plan = planContext({ bounds, layers: ['terrain'] }, {
  ...SWISS_CONTEXT_CATALOG, datasets: [descriptor('base', bounds, 0), descriptor('regional', east, 10)],
}).layers[0];
function evidence(dataset: string, regions: ContextBounds[], state: ReceivedTerrainCoverage['state'] = 'complete'): ReceivedTerrainCoverage {
  return { datasetKey: `${dataset}/terrain`, sourceId: `${dataset}@release-v1`, compatibilityKey: key, state, regions };
}
const hasRuntime = existsSync(new URL('../../../tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url));
describe.skipIf(!hasRuntime)('P3 received terrain assembly (build context WASM to enable)', () => {
  it('uses actual WASM to preserve east-side regional preference after a west-only baseline patch', async () => {
    const result = await planReceivedTerrainCoverage(bounds, plan, key, [evidence('base', [bounds]), evidence('regional', [east])]);
    expect(result.issues).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.patches.map(p => p.sourceId)).toEqual(['base@release-v1', 'regional@release-v1']);
  });
  it('retains baseline under a regional no-data hole and ignores unplanned evidence', async () => {
    const received = [evidence('regional', [[8.547, 47.37, 8.55, 47.38]]), evidence('unplanned', [bounds])];
    const result = await planReceivedTerrainCoverage(bounds, plan, key, received);
    expect(result.issues).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.patches.map(p => p.sourceId)).toEqual([null, 'regional@release-v1']);
  });
  it('partial, unknown and incompatible certificates preserve baseline', async () => {
    for (const state of ['partial', 'unknown'] as const) {
      const result = await planReceivedTerrainCoverage(bounds, plan, key, [evidence('regional', [bounds], state)]);
      expect(result.patches).toEqual([{ bounds, sourceId: null }]);
    }
    const result = await planReceivedTerrainCoverage(bounds, plan, 'different-vertical-operation', [evidence('regional', [bounds])]);
    expect(result.patches).toEqual([{ bounds, sourceId: null }]);
  });
  it('refuses invalid duplicate source evidence without masking any baseline', async () => {
    const received = evidence('regional', [east]);
    const result = await planReceivedTerrainCoverage(bounds, plan, key, [received, received]);
    expect(result.complete).toBe(false);
    expect(result.patches).toEqual([{ bounds, sourceId: null }]);
    expect(result.issues[0]).toContain('unique bounded identities');
  });
});
