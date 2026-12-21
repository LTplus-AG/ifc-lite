/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { buildSiteContext } from '../build.js';
import type { ContextPlan } from '../planning/plan.js';
import type { BuildSiteContextOptions, SiteContextDocument } from '../types.js';

/** Execute the existing Swiss service adapter without changing LN02/EGID or source defaults. */
export async function buildSwissContextFromPlan(plan: ContextPlan, options: BuildSiteContextOptions): Promise<SiteContextDocument> {
  for (const kind of options.layers) {
    const layer = plan.layers.find(l => l.kind === kind);
    if (!layer || layer.status === 'unavailable') throw new RangeError(`No admitted Swiss plan for ${kind}`);
    for (const patch of layer.patches) {
      const selected = patch.choices[0];
      if (!selected || selected.adapterId !== 'swiss-v1' || selected.providerId !== 'swisstopo'
        || selected.frame.crs !== 'EPSG:2056' || selected.frame.verticalCrs !== 'EPSG:5728'
        || selected.datasetId !== ({ terrain: 'swissalti3d', parcel: 'cadastre', buildings: 'swissbuildings3d', vegetation: 'vector25' }[kind])) {
        throw new RangeError(`Plan for ${kind} requires another adapter or contains uncovered patches`);
      }
    }
  }
  const buildingChoices = plan.layers.find(l => l.kind === 'buildings')?.patches.map(p => p.choices[0]);
  const releases = new Set(buildingChoices?.map(d => d?.release));
  if (releases.size > 1) throw new RangeError('Swiss execution requires a single pinned building release');
  const release = buildingChoices?.[0]?.release;
  if (release !== null && release !== undefined && options.buildings?.release && release !== options.buildings.release) throw new RangeError('Building release differs from plan');
  return buildSiteContext({ ...options, buildings: { ...options.buildings, ...(release ? { release } : {}) } });
}
