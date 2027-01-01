/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which regions have layers the viewer can load and their height reference, read
 * from the source catalogue and this build's service settings.
 */

import type { ModelSpatialReference } from '@ifc-lite/geometry';
import { FOOTPRINT_PREVIEW_ADAPTER_ID, type WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import { contextServiceCapabilities, type WorldwideContextServices } from './context-services';
import { nycCovers } from './nyc-coverage';
import { DEFAULT_ADAPTERS, DEFAULT_CAPABILITIES, VIEWER_DATASETS } from './worldwide-adapters';

type ContextDatasetDescriptor = (typeof WORLDWIDE_CONTEXT_CATALOG)['datasets'][number];

const COVERAGE_LAYERS = ['terrain', 'buildings', 'parcel'] as const;
export type RegionalCoverageLayer = (typeof COVERAGE_LAYERS)[number];

export interface RegionalCoverageEntry {
  id: string;
  regionKey:
    | 'siteContext.coverage.region.switzerland'
    | 'siteContext.coverage.region.netherlands'
    | 'siteContext.coverage.region.england'
    | 'siteContext.coverage.region.france'
    | 'siteContext.coverage.region.austria'
    | 'siteContext.coverage.region.berlin'
    | 'siteContext.coverage.region.helsinki'
    | 'siteContext.coverage.region.vienna'
    | 'siteContext.coverage.region.nyc'
    | 'siteContext.coverage.region.montreal'
    | 'siteContext.coverage.region.global';
  crs: string;
  /** The height systems in which all `layers` can be used, the usual one first. */
  heights: readonly string[];
  layers: RegionalCoverageLayer[];
}

interface RegionSpec {
  id: string;
  regionKey: RegionalCoverageEntry['regionKey'];
  providers: readonly string[];
  point: readonly [lon: number, lat: number];
  crs: string;
  heights: readonly string[];
}

const REGION_SPECS: readonly RegionSpec[] = [
  { id: 'switzerland', regionKey: 'siteContext.coverage.region.switzerland', providers: ['swisstopo'], point: [8.5417, 47.3769], crs: 'EPSG:2056', heights: ['EPSG:5728'] },
  { id: 'netherlands', regionKey: 'siteContext.coverage.region.netherlands', providers: ['3dbag', 'pdok'], point: [4.8922, 52.3731], crs: 'EPSG:28992', heights: ['EPSG:5709'] },
  { id: 'england', regionKey: 'siteContext.coverage.region.england', providers: ['environment-agency'], point: [-0.1246, 51.5007], crs: 'EPSG:27700', heights: ['EPSG:5701'] },
  { id: 'france', regionKey: 'siteContext.coverage.region.france', providers: ['ign'], point: [2.2945, 48.8584], crs: 'EPSG:2154', heights: ['EPSG:5720'] },
  { id: 'austria', regionKey: 'siteContext.coverage.region.austria', providers: ['bev'], point: [16.3731, 48.2085], crs: 'EPSG:3035', heights: ['EPSG:5778', 'EPSG:9274'] },
  { id: 'berlin', regionKey: 'siteContext.coverage.region.berlin', providers: ['berlin'], point: [13.3777, 52.5163], crs: 'EPSG:25833', heights: ['EPSG:7837'] },
  { id: 'helsinki', regionKey: 'siteContext.coverage.region.helsinki', providers: ['helsinki'], point: [24.9525, 60.1695], crs: 'EPSG:3879', heights: ['EPSG:3900'] },
  { id: 'vienna', regionKey: 'siteContext.coverage.region.vienna', providers: ['stadt-wien', 'bev'], point: [16.3731, 48.2085], crs: 'EPSG:31256', heights: ['EPSG:8881', 'EPSG:5778'] },
  { id: 'nyc', regionKey: 'siteContext.coverage.region.nyc', providers: ['usgs'], point: [-73.9857, 40.7484], crs: 'EPSG:32618', heights: ['EPSG:5703'] },
  { id: 'montreal', regionKey: 'siteContext.coverage.region.montreal', providers: ['montreal'], point: [-73.6175, 45.5144], crs: 'EPSG:2950', heights: ['EPSG:5713'] },
  { id: 'global', regionKey: 'siteContext.coverage.region.global', providers: ['copernicus', 'overture'], point: [-73.9855, 40.758], crs: 'EPSG:4326', heights: ['EPSG:3855'] },
];

function coversPoint(dataset: ContextDatasetDescriptor, [lon, lat]: readonly [number, number]): boolean {
  return dataset.coverage.bounds.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n);
}

/** Same limits as the planner: a source it would refuse is not listed, nor is its height reference offered. */
function isLoadable(dataset: ContextDatasetDescriptor, capabilities: readonly string[]): boolean {
  return DEFAULT_ADAPTERS.includes(dataset.adapterId)
    && dataset.requiredCapabilities.every(capability => capabilities.includes(capability))
    && dataset.rights.display === 'allow'
    && !Object.values(dataset.rights).includes('deny')
    && dataset.health !== 'unavailable'
    && dataset.status !== 'retired'
    && dataset.coverage.confidence !== 'no-data';
}

/** True when `dataset` can be used in `height`: published in it, or the datum-neutral footprint preview. */
function usableInHeight(dataset: ContextDatasetDescriptor, height: string): boolean {
  return dataset.frame.verticalCrs === height || dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID;
}

/** One entry per region with loadable layers. Switzerland has its own loader, so its sources count as loadable. */
export function buildRegionalCoverageSummary(services?: WorldwideContextServices): RegionalCoverageEntry[] {
  const capabilities = [...DEFAULT_CAPABILITIES, ...contextServiceCapabilities(services)];
  const available = VIEWER_DATASETS.filter(dataset => dataset.adapterId === 'swiss-v1' || isLoadable(dataset, capabilities));
  return REGION_SPECS.flatMap(({ id, regionKey, providers, point, crs, heights }) => {
    const matched = available.filter(dataset => providers.includes(dataset.providerId) && coversPoint(dataset, point));
    if (!matched.length) return [];
    const layers = COVERAGE_LAYERS.filter(layer => matched.some(dataset => dataset.layers.includes(layer)));
    return [{
      id, regionKey, crs, layers,
      heights: heights.filter(height => layers.every(layer => matched.some(dataset => dataset.layers.includes(layer) && usableInHeight(dataset, height)))),
    }];
  });
}

/** French projects use Lambert-93 or the zone of the Lambert CC family they lie in. */
const FRENCH_LAMBERT = /^EPSG:(2154|394[2-9]|3950)$/;

/** Austrian projects use a Gauss-Krüger strip or Lambert; the terrain is published in the European system. */
const AUSTRIAN = /^EPSG:(3035|3416|3125[1-9]|3128[1-9]|31297)$/;

/** A national source reaches past its border: only a model in that country's own system is taken to lie there. */
function sharesHorizontalSystem(dataset: ContextDatasetDescriptor, crs: string): boolean {
  const source = dataset.frame.crs;
  return source !== null && (source === 'EPSG:4326' || source === crs || [FRENCH_LAMBERT, AUSTRIAN].some(family => family.test(source) && family.test(crs)));
}

/**
 * Vertical CRS identifiers of the catalog datasets that cover the whole `bounds`
 * (west, south, east, north) and are worldwide or share the model's horizontal
 * system `crs`. In a federation only `frameDatum`, the reference model's own
 * datum, can match.
 */
export function regionalHeightCandidates(
  [west, south, east, north]: readonly [number, number, number, number],
  crs: string,
  frameDatum?: string,
): string[] {
  const capabilities = [...DEFAULT_CAPABILITIES, ...contextServiceCapabilities()];
  const datums = new Set<string>();
  for (const dataset of VIEWER_DATASETS) {
    if (dataset.adapterId === 'nyc-3dep' && !nycCovers([west, south, east, north])) continue;
    if (!isLoadable(dataset, capabilities) || !sharesHorizontalSystem(dataset, crs)) continue;
    if (!dataset.frame.verticalCrs || (frameDatum && dataset.frame.verticalCrs !== frameDatum)) continue;
    if (!dataset.coverage.bounds.some(([w, s, e, n]) => w <= west && s <= south && e >= east && n >= north)) continue;
    datums.add(dataset.frame.verticalCrs);
  }
  return [...datums];
}

/** What the user may declare as the model's height reference: nothing once the file names a datum, recognised or not. */
export function declarableHeightReferences(
  own: ModelSpatialReference,
  bounds: readonly [number, number, number, number],
  frameDatum?: string,
): string[] {
  return own.sourceMetadata?.format === 'ifc' && !own.sourceMetadata.verticalDatum && !own.vertical?.id && own.horizontal?.id
    ? regionalHeightCandidates(bounds, own.horizontal.id, frameDatum)
    : [];
}
