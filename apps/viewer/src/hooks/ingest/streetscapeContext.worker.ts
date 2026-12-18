/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createCrsEngine } from '@ifc-lite/geo';
import {
  englandBuildingsDataset, fetchFranceStreetscape, loadEnglandBuildings, loadHelsinkiVectors,
  readBerlinStreetscape, readBgtContext, readDutchBagFootprints, readOsmStreetscape,
  readViennaTrees, VIENNA_TREES_DATASET,
} from '@ifc-lite/site-context';
import { selectStreetLayers, withQueryLimit } from '@/lib/site-context/streetscape-plan';
import type {
  PlanGeometry, PlanKind, PlanPoint, StreetscapeFeature, StreetscapeLayer,
  StreetscapeQuery, StreetscapeWorkerReply, StreetscapeWorkerRequest,
} from '@/lib/site-context/streetscape-plan';

const scope = self as typeof self & {
  onmessage: ((event: MessageEvent<StreetscapeWorkerRequest>) => void) | null;
  postMessage(reply: StreetscapeWorkerReply): void;
};

const engine = createCrsEngine();
const MAX_POINTS = 100_000;

type NativePoint = readonly [number, number] | readonly [number, number, number];
type NativeGeometry = { type: 'Point'; coordinates: NativePoint }
  | { type: 'Polygon' | 'MultiLineString'; coordinates: readonly (readonly NativePoint[])[] }
  | { type: 'MultiPolygon'; coordinates: readonly (readonly (readonly NativePoint[])[])[] };

async function projectFeatures(
  crs: number,
  features: readonly { id: string; geometry: NativeGeometry; grade?: StreetscapeFeature['grade'] }[],
): Promise<StreetscapeFeature[]> {
  const transform = await engine.resolveCrs({ epsg: crs });
  if (!transform) throw new Error('Street plan source projection could not be resolved.');
  let remaining = MAX_POINTS;
  const point = ([east, north]: NativePoint): PlanPoint => {
    if (--remaining < 0) throw new RangeError('Street plan vertex budget exceeded.');
    const converted = transform.toWgs84([east, north]);
    if (!converted) throw new Error('Street plan geometry falls outside the supported projection.');
    return [converted[0], converted[1]];
  };
  const line = (positions: readonly NativePoint[]) => positions.map(point);
  return features.flatMap(feature => {
    try {
      const input = feature.geometry;
      let geometry: PlanGeometry;
      if (input.type === 'Point') geometry = { type: 'Point', coordinates: point(input.coordinates) };
      else if (input.type === 'MultiPolygon') geometry = { type: 'MultiPolygon', coordinates: input.coordinates.map(polygon => polygon.map(line)) };
      else geometry = { type: input.type, coordinates: input.coordinates.map(line) };
      return [{ id: feature.id, geometry, grade: feature.grade }];
    } catch (error) {
      if (error instanceof RangeError) throw error;
      console.warn('[site-context] Refusing an unprojectable street feature:', error);
      return [];
    }
  });
}

function transformPolygons(crs: number, features: readonly { id: string; polygons: PlanPoint[][][] }[]) {
  return projectFeatures(crs, features.map(feature => ({
    id: feature.id, geometry: { type: 'MultiPolygon', coordinates: feature.polygons },
  })));
}

function credit(datasetId: string, text: string, licence: string, termsUrl: string): StreetscapeLayer['attribution'] {
  return [{ datasetId, text, licence, termsUrl, restrictions: [], termsVerifiedOn: null }];
}

async function municipalLayers(query: StreetscapeQuery): Promise<StreetscapeLayer[]> {
  if (query.provider === 'bag') {
    const result = await readDutchBagFootprints({ bounds: query.bounds, coveredParentIds: new Set(query.coveredParentIds) });
    const features = await transformPolygons(28992, result.footprints.map(footprint => ({ id: footprint.parentId, polygons: footprint.polygons })));
    return [{
      kind: 'building', features,
      status: features.length < result.footprints.length ? 'partial' : result.coverage.status === 'complete' ? 'received' : result.coverage.status,
      reasons: result.coverage.reasons,
      attribution: result.source.attribution,
    }];
  }

  if (query.provider === 'bgt') {
    const result = await readBgtContext({ bounds: query.bounds });
    const kinds = { waterdeel: 'water', wegdeel: 'road', overbruggingsdeel: 'bridge', vegetatieobject_punt: 'tree' } as const;
    return Promise.all(Object.entries(kinds).map(async ([collection, kind]) => {
      const input = result.features.filter(feature => feature.collection === collection);
      const features = await projectFeatures(28992, input);
      const reasons = result.gaps.filter(gap => gap.collection === null || gap.collection === collection)
        .map(gap => gap.bounds ? `${gap.message} (RD New window ${gap.bounds.join(', ')})` : gap.message);
      return { kind, features, status: reasons.length || features.length < input.length ? 'partial' : 'received', reasons,
        attribution: credit(result.source.datasetId, result.source.attribution, result.source.license, result.source.termsUrl) };
    }));
  }
  if (query.provider === 'france') {
    const result = await fetchFranceStreetscape({ bounds: query.bounds });
    return Promise.all(result.layers.map(async layer => {
      const features = layer.source.rights.display === 'deny' ? [] : await projectFeatures(2154, layer.features);
      return { kind: layer.kind, features, status: layer.coverage.status === 'complete' && features.length === layer.features.length ? 'received' : 'partial',
        reasons: layer.coverage.reasons, attribution: layer.source.attribution };
    }));
  }
  if (query.provider === 'berlin') {
    const result = await readBerlinStreetscape({ bounds: query.bounds });
    return (['road', 'water', 'bridge', 'tree'] as const).map(kind => ({
      kind, features: result.features.filter(feature => feature.kind === kind),
      status: result.coverage[kind]?.status === 'complete' ? 'received' : 'partial',
      reasons: result.coverage[kind]?.reasons ?? [],
      attribution: credit(result.source.adapterId, result.source.attribution, result.source.licence, result.source.termsUrl),
    }));
  }
  if (query.provider === 'vienna') {
    const result = await readViennaTrees({ bounds: query.bounds });
    return [{ kind: 'tree', features: result.features,
      status: result.gaps.length ? 'partial' : 'received', reasons: result.gaps, attribution: VIENNA_TREES_DATASET.attribution }];
  }
  if (query.provider === 'england') {
    const result = await loadEnglandBuildings({ bounds: query.bounds });
    const features = await transformPolygons(27700, result.features);
    return [{ kind: 'building', features, status: result.complete && features.length === result.features.length ? 'received' : 'partial',
      reasons: result.reasons, attribution: englandBuildingsDataset.attribution }];
  }

  const kinds = [['roads', 'road'], ['water', 'water'], ['buildings', 'building']] as const;
  const layers: StreetscapeLayer[] = [];
  for (const [sourceLayer, kind] of kinds) {
    const result = await loadHelsinkiVectors(sourceLayer, query.bounds);
    if (result.kind === 'gap') {
      layers.push(unavailable(kind, result.code));
      continue;
    }
    const features = await transformPolygons(3879, result.features);
    layers.push({
      kind, features, status: result.complete && features.length === result.features.length ? 'received' : 'partial',
      reasons: result.reasons,
      attribution: [{ datasetId: `helsinki-${sourceLayer}`, text: result.credit, licence: 'CC BY 4.0',
        termsUrl: result.licenceUrl, restrictions: [], termsVerifiedOn: null }],
    });
  }
  return layers;
}

function unavailable(kind: PlanKind, reason: string): StreetscapeLayer {
  return { kind, features: [], status: 'unknown', reasons: [reason], attribution: [] };
}

scope.onmessage = async ({ data }: MessageEvent<StreetscapeWorkerRequest>) => {
  try {
    const candidates: StreetscapeLayer[] = [];
    const kindsByProvider = {
      bag: ['building'], bgt: ['road', 'water', 'bridge', 'tree'], helsinki: ['road', 'water', 'building'],
      france: ['road', 'water', 'tree'], berlin: ['road', 'water', 'bridge', 'tree'], vienna: ['tree'], england: ['building'],
    } as const;
    for (const query of data.sources) {
      try {
        const rows = await municipalLayers(query);
        candidates.push(...rows.map(row => withQueryLimit(row, query.provider, query.bounds, query.limitedRadius)));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        candidates.push(...kindsByProvider[query.provider].map(kind => unavailable(kind, message)));
      }
    }
    const layers = selectStreetLayers(candidates);
    const missing = (['road', 'water', 'bridge', 'tree', 'vegetation'] as const)
      .filter(kind => !layers.some(layer => layer.kind === kind && layer.features.length > 0));
    if (missing.length) {
      const result = await readOsmStreetscape({ bounds: data.fallbackBounds, layers: missing });
      for (const coverage of result.coverage) {
        const layer = layers.find(item => item.kind === coverage.kind);
        const features = result.features.filter(feature => feature.kind === coverage.kind);
        if (layer && !features.length) continue;
        const fallback = withQueryLimit({
          kind: coverage.kind, features, status: coverage.status,
          reasons: [...(layer?.reasons ?? []), ...result.gaps.map(gap => gap.message)],
          attribution: credit(result.source.datasetId, result.source.attribution, result.source.licence, result.source.termsUrl),
        }, 'osm', data.fallbackBounds, data.fallbackLimitedRadius);
        if (layer) layers.splice(layers.indexOf(layer), 1, fallback);
        else layers.push(fallback);
      }
    }
    scope.postMessage({ ok: true, plan: { bounds: data.bounds, layers } });
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
