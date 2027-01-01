/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CityModelSource, ContextSnapshot } from '@ifc-lite/site-context';
import { NYC_TERRAIN } from '@/lib/site-context/nyc-terrain';
import { readNycTerrain } from './nycTerrain';
import type { RegionalAreaRequest } from './regionalContextClient';
import init, { IfcAPI, initExtras } from '@ifc-lite/wasm';
import { decodeNativeHeightGrid, decodeNativeTerrain } from './nativeTerrainContextDecode';

export async function decodeRegionalArea(request: RegionalAreaRequest): Promise<ContextSnapshot> {
  const { provider, layer, bounds } = request;
  const catalog = await import('@ifc-lite/site-context');
  switch (provider) {
    case 'nyc-3dep': {
      const { grid, provenance } = await readNycTerrain(bounds);
      const source = terrainSource(NYC_TERRAIN, provenance);
      source.operation = {
        kind: 'identity', description: 'USGS bilinear export in UTM 18N. NAVD88 metres retained without vertical conversion.',
        accuracyMetres: null,
      };
      const [west, north] = grid.origin;
      return decodeNativeTerrain(grid, source, {
        status: 'complete', requestedExtent: bounds, reasons: [],
        receivedExtent: [west, north + (grid.height - 1) * grid.spacing[1], west + (grid.width - 1) * grid.spacing[0], north],
      });
    }
    case 'england-cog':
      return catalog.loadEnglandContext({ bounds });
    case 'pdok-ahn':
      return catalog.loadDutchTerrain({ bounds });
    case 'bev-als':
      return catalog.loadAustriaTerrain({ bounds });
    case 'bev-als-trieste':
      return catalog.loadAustriaTerrain({ bounds, heights: 'EPSG:5778' });
    case 'bev-als-vienna':
      return catalog.loadAustriaTerrain({ bounds, heights: 'EPSG:8881' });
    case 'ign-france':
      return catalog.fetchFranceContext({ bounds, layers: [layer] });
    case 'vienna-blocks':
    case 'vienna-blocks-trieste':
      return catalog.fetchViennaBlocks({ bounds, heights: request.provider === 'vienna-blocks' ? 'EPSG:8881' : 'EPSG:5778' });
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
    case 'montreal-lod2': {
      const [result] = await Promise.all([catalog.fetchMontrealLod2({ bounds }), init(), initExtras()]);
      const api = new IfcAPI();
      try {
        return await catalog.montrealLod2Snapshot(result, bytes => JSON.parse(api.parseCityGmlBytes(bytes, '2')));
      } finally {
        api.free();
      }
    }
    case 'montreal-mnt': {
      const result = await catalog.fetchMontrealMnt({ bounds });
      if (!result.bytes) throw new Error(result.coverage.reasons.join(' ') || 'Montréal elevation is unavailable.');
      return decodeNativeHeightGrid(result.bytes, result.source, result.coverage);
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
