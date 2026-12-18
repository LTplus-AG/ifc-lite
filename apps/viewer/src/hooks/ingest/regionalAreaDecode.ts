/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CityModelSource, ContextSnapshot } from '@ifc-lite/site-context';
import type { RegionalAreaRequest } from './regionalContextClient';
import init, { IfcAPI, initExtras } from '@ifc-lite/wasm';
import { decodeNativeHeightGrid, decodeNativeTerrain } from './nativeTerrainContextDecode';

export async function decodeRegionalArea(request: RegionalAreaRequest): Promise<ContextSnapshot> {
  const { provider, layer, bounds } = request;
  const catalog = await import('@ifc-lite/site-context');
  switch (provider) {
    case 'england-cog':
      return catalog.loadEnglandContext({ bounds, buildings: false });
    case 'vienna': {
      const fetch = catalog.createViennaSameOriginFetch(self.location.origin);
      await Promise.all([init(), initExtras()]);
      const api = new IfcAPI();
      try {
        const result = layer === 'buildings'
          ? await catalog.fetchViennaBuildings({ bounds, fetch, parseCityGml: bytes => JSON.parse(api.parseCityGmlBytes(bytes, '2')) })
          : await catalog.fetchViennaTerrain({ bounds, fetch, buildHeightGrid: bytes => JSON.parse(api.buildHeightGridBytes(bytes)) });
        if (!result.snapshot) throw new Error(result.coverage.reasons.join(' ') || 'Vienna context is unavailable.');
        return result.snapshot;
      } finally {
        api.free();
      }
    }
    case 'ign-france':
      return catalog.fetchFranceContext({ bounds, layers: [layer] });
    case 'berlin-lod2': {
      const [result] = await Promise.all([catalog.fetchBerlinLod2({ bounds }), init(), initExtras()]);
      const api = new IfcAPI();
      try {
        return await catalog.berlinLod2Snapshot(result, bytes => JSON.parse(api.parseCityGmlBytes(bytes, '2')));
      } finally {
        api.free();
      }
    }
    case 'berlin-dgm1': {
      const result = await catalog.fetchBerlinDgm1({ bounds });
      if (!result.bytes) throw new Error(result.coverage.reasons.join(' ') || 'Berlin elevation is unavailable.');
      return decodeNativeHeightGrid(result.bytes, result.source, result.coverage);
    }
    case 'ahn4-dtm': {
      const result = await catalog.readDutchTerrain({ bounds });
      const reasons = result.gaps.map(gap => gap.message);
      if (!result.grid || !result.sources.length) throw new Error(reasons.join(' ') || 'AHN terrain is unavailable.');
      const dataset = catalog.DUTCH_CONTEXT_DATASETS.find(dataset => dataset.adapterId === 'ahn4-dtm-05m-v1');
      if (!dataset) throw new Error('AHN source is missing from the catalogue.');
      return decodeNativeTerrain(result.grid, terrainSource(dataset, {
        tiles: result.sources.map(source => ({ id: source.id, url: source.url, revision: source.revision, etag: source.etag })),
        transport: result.transport,
      }), {
        status: reasons.length ? 'partial' : 'complete',
        requestedExtent: bounds,
        receivedExtent: reasons.length ? null : bounds,
        reasons,
      });
    }
    case 'helsinki': {
      const grid = await catalog.loadHelsinkiTerrain(bounds);
      if (grid.kind === 'gap') throw new Error(`Helsinki elevation unavailable: ${grid.code}`);
      const dataset = catalog.HELSINKI_CONTEXT_CATALOG.datasets.find(dataset => dataset.layers.includes('terrain'));
      if (!dataset) throw new Error('Helsinki terrain is missing from the catalogue.');
      return decodeNativeTerrain(grid, terrainSource(dataset, { sourceUrl: grid.sourceUrl, bytes: grid.bytes }), {
        status: grid.complete ? 'complete' : 'partial',
        requestedExtent: [...grid.requestedBounds], receivedExtent: grid.complete ? [...grid.receivedBounds] : null,
        reasons: grid.reasons,
      });
    }
  }
}

type Dataset = typeof import('@ifc-lite/site-context').WORLDWIDE_CONTEXT_CATALOG.datasets[number];
function terrainSource(dataset: Dataset, provenance: CityModelSource['provenance']): CityModelSource {
  return {
    id: `${dataset.providerId}:${dataset.datasetId}`, name: dataset.attribution[0]?.text ?? dataset.datasetId,
    format: 'HeightGrid', providerId: dataset.providerId, datasetId: dataset.datasetId,
    release: dataset.release, rights: dataset.rights, attribution: dataset.attribution,
    originalFrame: dataset.frame, outputFrame: { crs: dataset.frame.crs, verticalCrs: dataset.frame.verticalCrs },
    operation: { kind: 'identity', description: 'Native projected positions and source heights retained with NoData mask.', accuracyMetres: 0 },
    provenance,
  };
}
