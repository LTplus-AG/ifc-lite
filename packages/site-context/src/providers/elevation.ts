/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readPinnedElevationWindow } from './elevation-read.js';
import type { ElevationCogSource, ElevationWindowOptions } from './elevation-types.js';

import CATALOG from './elevation-catalog.json' with { type: 'json' };
/** Shared semantics for finite, individually pinned Copernicus objects. */
const SEMANTICS = {
  kind: 'DSM',
  frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  attribution: '© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.',
  // Primary GLO-30 licence Article 6(b) and 6(c), page 2; preserve prescribed text.
  modifiedAttribution: 'produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved',
  liabilityNotice: 'The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30',
  noticeClauses: ['Article 6(a): original source credit', 'Article 6(b): adapted or modified output notice', 'Article 6(c): liability notice', 'Article 6(e): subsequent users retain obligations'],
  termsUrl: 'https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Data/DEM/resources/license/License-COPDEM-30.pdf',
  rightsConditions: ['Carry the linked licence obligations to subsequent users.', 'Modified outputs require the prescribed modification notice and liability disclaimer.', 'No provider, EU or ESA endorsement is implied.'],
  accuracyMetres: null, acquisition: null, overviewResampling: 'provider-average',
  uncertainty: ['DSM includes canopy, buildings and infrastructure; it is not bare-earth DTM.',
    'Original EGM2008 heights remain unchanged; no national datum or ellipsoidal conversion.',
    'No tile-specific acquisition date or per-pixel error band was qualified.',
    'Provider overviews average source pixels; agreement with a decoder is not survey accuracy.'],
} satisfies Omit<ElevationCogSource, 'id' | 'url' | 'etag' | 'byteLength' | 'bounds' | 'revision'>;

export const ELEVATION_CATALOG: readonly ElevationCogSource[] = CATALOG.tiles.map(tile => ({
  ...SEMANTICS, ...tile, bounds: [tile.bounds[0], tile.bounds[1], tile.bounds[2], tile.bounds[3]],
  revision: `AWS object Last-Modified ${tile.lastModified}; ETag ${tile.etag}`,
}));

/** Read a finite pinned Copernicus pilot tile window. Regional/polar/dateline gaps remain explicit. */
export function readElevationWindow(options: ElevationWindowOptions) {
  const [west, south, east, north] = options.bounds;
  const source = ELEVATION_CATALOG.find(tile => west >= tile.bounds[0] && south >= tile.bounds[1]
    && east <= tile.bounds[2] && north <= tile.bounds[3]);
  return readPinnedElevationWindow(source ?? ELEVATION_CATALOG[0], options);
}
