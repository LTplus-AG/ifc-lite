/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which catalogue sources the viewer can load. The planner and the coverage list both read it. */

import { FOOTPRINT_PREVIEW_ADAPTER_ID, GLOBAL_ELEVATION_ADAPTER_ID, THREE_D_BAG_AREA_ADAPTER_ID, WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import { NYC_TERRAIN } from './nyc-terrain';

export const VIEWER_DATASETS: (typeof WORLDWIDE_CONTEXT_CATALOG)['datasets'] = [NYC_TERRAIN, ...WORLDWIDE_CONTEXT_CATALOG.datasets];

export const AREA_ADAPTERS: Readonly<Record<string, { provider: string; maxWidth: number }>> = {
  'nyc-3dep': { provider: 'nyc-3dep', maxWidth: 1200 },
  'berlin-lod2': { provider: 'berlin-lod2', maxWidth: 1000 },
  'berlin-dgm1': { provider: 'berlin-dgm1', maxWidth: 1000 },
  'montreal-lod2': { provider: 'montreal-lod2', maxWidth: 1000 },
  'montreal-mnt': { provider: 'montreal-mnt', maxWidth: 1000 },
  'helsinki-v1': { provider: 'helsinki', maxWidth: 1000 },
  'ea-dtm-cog-v1': { provider: 'england-cog', maxWidth: 1120 },
  'pdok-ahn-wcs-v1': { provider: 'pdok-ahn', maxWidth: 1200 },
  'bev-als-dtm-cog-v1': { provider: 'bev-als', maxWidth: 1200 },
  'bev-als-dtm-cog-v1-trieste': { provider: 'bev-als-trieste', maxWidth: 1200 },
  'bev-als-dtm-cog-v1-vienna': { provider: 'bev-als-vienna', maxWidth: 1200 },
  'stadt-wien-bkm-v1': { provider: 'vienna-blocks', maxWidth: 1200 },
  'stadt-wien-bkm-v1-trieste': { provider: 'vienna-blocks-trieste', maxWidth: 1200 },
  'ign-france-v1': { provider: 'ign-france', maxWidth: 2000 },
  [THREE_D_BAG_AREA_ADAPTER_ID]: { provider: '3dbag-area', maxWidth: 2000 },
};

export const DEFAULT_ADAPTERS = [...Object.keys(AREA_ADAPTERS), GLOBAL_ELEVATION_ADAPTER_ID, FOOTPRINT_PREVIEW_ADAPTER_ID];
export const DEFAULT_CAPABILITIES = ['cityjson-2.0', '3dbag-rd-area', 'citygml-1.0', 'citygml-2.0', 'height-grid', 'ea-dtm-cog-v1', 'pdok-ahn-wcs-v1',
  'bev-als-dtm-cog-v1', 'bev-als-dtm-cog-v1-trieste', 'bev-als-dtm-cog-v1-vienna'];
