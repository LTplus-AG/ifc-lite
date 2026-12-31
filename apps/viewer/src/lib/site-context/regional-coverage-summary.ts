/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight regional-coverage summary for `RegionalCoverageSummary.tsx`.
 *
 * Kept free of `@ifc-lite/site-context` (and its 135 KB `WORLDWIDE_CONTEXT_CATALOG`
 * + provider decoders such as `france-catalog`, `mapterhorn`, `england-cog`)
 * so displaying the informational coverage list on a non-georeferenced model
 * loads zero site-context provider code. `regional-coverage.test.ts` asserts
 * exact parity with `buildRegionalCoverageSummary()`.
 */

import { contextServiceCapabilities, type WorldwideContextServices } from './context-services';
import type { RegionalCoverageEntry, RegionalCoverageLayer } from './regional-coverage';

interface StaticRegionCoverage extends RegionalCoverageEntry {
  readonly layerCapabilities?: Partial<Record<RegionalCoverageLayer, string>>;
}

const STATIC_REGIONAL_COVERAGE: readonly StaticRegionCoverage[] = [
  { id: 'switzerland', regionKey: 'siteContext.coverage.region.switzerland', crs: 'EPSG:2056', heights: ['EPSG:5728'], layers: ['terrain', 'buildings', 'parcel'] },
  { id: 'netherlands', regionKey: 'siteContext.coverage.region.netherlands', crs: 'EPSG:28992', heights: ['EPSG:5709'], layers: ['terrain', 'buildings'] },
  { id: 'england', regionKey: 'siteContext.coverage.region.england', crs: 'EPSG:27700', heights: ['EPSG:5701'], layers: ['terrain'] },
  { id: 'france', regionKey: 'siteContext.coverage.region.france', crs: 'EPSG:2154', heights: ['EPSG:5720'], layers: ['terrain', 'buildings'] },
  { id: 'austria', regionKey: 'siteContext.coverage.region.austria', crs: 'EPSG:3035', heights: ['EPSG:5778', 'EPSG:9274'], layers: ['terrain'] },
  { id: 'berlin', regionKey: 'siteContext.coverage.region.berlin', crs: 'EPSG:25833', heights: ['EPSG:7837'], layers: ['terrain', 'buildings'] },
  { id: 'helsinki', regionKey: 'siteContext.coverage.region.helsinki', crs: 'EPSG:3879', heights: ['EPSG:3900'], layers: ['terrain'] },
  { id: 'vienna', regionKey: 'siteContext.coverage.region.vienna', crs: 'EPSG:31256', heights: ['EPSG:8881', 'EPSG:5778'], layers: ['terrain', 'buildings'] },
  { id: 'nyc', regionKey: 'siteContext.coverage.region.nyc', crs: 'EPSG:32618', heights: ['EPSG:5703'], layers: ['terrain'] },
  { id: 'montreal', regionKey: 'siteContext.coverage.region.montreal', crs: 'EPSG:2950', heights: ['EPSG:5713'], layers: ['terrain', 'buildings'] },
  {
    id: 'global', regionKey: 'siteContext.coverage.region.global', crs: 'EPSG:4326', heights: ['EPSG:3855'],
    layers: ['terrain', 'buildings'],
    layerCapabilities: { terrain: 'elevation-relay', buildings: 'footprint-service' },
  },
];

export function regionalCoverageSummary(services?: WorldwideContextServices): RegionalCoverageEntry[] {
  const capabilities = new Set(contextServiceCapabilities(services));
  return STATIC_REGIONAL_COVERAGE.flatMap(({ id, regionKey, crs, heights, layers, layerCapabilities }) => {
    const active = layerCapabilities
      ? layers.filter((layer) => !layerCapabilities[layer] || capabilities.has(layerCapabilities[layer]!))
      : [...layers];
    return active.length > 0 ? [{ id, regionKey, crs, layers: active, heights: [...heights] }] : [];
  });
}
