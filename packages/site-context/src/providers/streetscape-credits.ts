/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from '../attribution.js';
import type { ContextBounds } from '../catalog/types.js';
import { BERLIN_STREETSCAPE_CREDIT } from './berlin/streetscape.js';
import { DUTCH_BAG_FOOTPRINTS_DATASET } from './dutch-bag-footprints.js';
import { BGT_CREDIT } from './bgt.js';
import { FRANCE_STREETSCAPE_SOURCES, hasParisTrees } from './france-streetscape.js';
import { HELSINKI_VECTORS_CREDIT } from './helsinki/street-vectors.js';
import { OSM_STREETSCAPE_CREDITS } from './osm-streetscape.js';
import { VIENNA_TREES_DATASET } from './vienna/trees.js';

export type StreetscapeCreditProvider = 'bag' | 'bgt' | 'helsinki' | 'france' | 'berlin' | 'vienna' | 'osm';

/** Who a street-plan query over these bounds contacts: the same records a host lists before loading and credits after it. */
export function streetscapeCredits(provider: StreetscapeCreditProvider, bounds: ContextBounds): SiteContextAttribution[] {
  switch (provider) {
    case 'bag': return DUTCH_BAG_FOOTPRINTS_DATASET.attribution;
    case 'bgt': return [BGT_CREDIT];
    case 'helsinki': return [HELSINKI_VECTORS_CREDIT];
    case 'france': {
      const { road, water, tree } = FRANCE_STREETSCAPE_SOURCES;
      return [road, water, ...(hasParisTrees(bounds) ? [tree] : [])].flatMap(source => source.attribution);
    }
    case 'berlin': return [BERLIN_STREETSCAPE_CREDIT];
    case 'vienna': return VIENNA_TREES_DATASET.attribution;
    case 'osm': return OSM_STREETSCAPE_CREDITS;
  }
}
