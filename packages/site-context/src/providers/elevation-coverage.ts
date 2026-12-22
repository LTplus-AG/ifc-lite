/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';
import { assertContextBounds } from '../catalog/validate.js';
import { planContext } from '../planning/plan.js';
import { planReceivedTerrainCoverage } from '../planning/coverage.js';
import type { ElevationWindowGrid } from './elevation-types.js';

/** Certify only the decoded, fully usable centre-to-centre raster surface.
 * A provider extent is a planning hint, never received coverage. Any nodata,
 * clipped halo or insufficient grid keeps the existing baseline intact.
 */
export async function planElevationWindowCoverage(
  bounds: ContextBounds, grid: ElevationWindowGrid, compatibilityKey: string,
) {
  assertContextBounds(bounds);
  const count = grid.width * grid.height;
  if (!Number.isSafeInteger(count) || count < 1 || count > 1_000_000
    || !Number.isSafeInteger(grid.width) || !Number.isSafeInteger(grid.height)
    || grid.width < 1 || grid.height < 1 || grid.nodata.length !== count || grid.elevations.length !== count
    || grid.frame.crs !== 'EPSG:4326' || ![...grid.origin, ...grid.spacing].every(Number.isFinite)
    || grid.spacing.some(step => step === 0)) throw new RangeError('Invalid admitted elevation coverage grid');
  const endX = grid.origin[0] + (grid.width - 1) * grid.spacing[0];
  const endY = grid.origin[1] + (grid.height - 1) * grid.spacing[1];
  const received: ContextBounds = [Math.min(grid.origin[0], endX), Math.min(grid.origin[1], endY),
    Math.max(grid.origin[0], endX), Math.max(grid.origin[1], endY)];
  const usable = grid.width >= 2 && grid.height >= 2 && !grid.sampling.haloClipped
    && grid.nodata.every((missing, index) => missing === 0 && Number.isFinite(grid.elevations[index]));
  const source = grid.source;
  const descriptor: ContextDatasetDescriptor = {
    providerId: 'copernicus', datasetId: source.id, adapterId: 'pinned-elevation-window',
    adapterRevision: '1', sourceRevision: source.etag, release: source.revision, layers: ['terrain'],
    coverage: { bounds: [[...source.bounds]], confidence: 'hint' }, status: 'experimental', health: 'available',
    requiredCapabilities: [], frame: source.frame, attribution: [{ datasetId: source.id, text: source.attribution,
      licence: 'Copernicus DEM licence', termsUrl: source.termsUrl, restrictions: [...source.rightsConditions], termsVerifiedOn: null }],
    policyId: source.termsUrl, rights: source.rights,
    endpoint: { urls: [source.url], hosts: [new URL(source.url).hostname], credentialScope: null },
    quality: { geometry: source.kind, placement: 'declared', acquiredOn: source.acquisition }, priority: 0, expectedWork: count,
  };
  const plan = planContext({ bounds, layers: ['terrain'], availableAdapters: [descriptor.adapterId] },
    { schemaVersion: 1, revision: source.etag, datasets: [descriptor] });
  return planReceivedTerrainCoverage(bounds, plan.layers[0], compatibilityKey, [{
    datasetKey: `${descriptor.providerId}/${descriptor.datasetId}`, sourceId: source.id, compatibilityKey,
    state: usable ? 'complete' : 'partial', regions: usable ? [received] : [],
  }]);
}
