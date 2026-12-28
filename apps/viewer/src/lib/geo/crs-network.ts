/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's network and logging policy for `@ifc-lite/geo`, which makes no
 * request and writes no log of its own: an EPSG code missing from the bundled
 * index is looked up on epsg.io, datum-shift grids come from cdn.proj.org,
 * and the engine's diagnostics (approximated datum shifts, unreadable WKT,
 * refused positions) go to the console as warnings.
 *
 * Imported for its side effect by `reproject.ts`, the module every viewer
 * caller resolves a projection through.
 */

import { isFeatureEnabled } from '../features/index.js';
import {
  configureCrsDiagnostics,
  configureCrsLoaders,
  epsgIoDefinitionLoader,
  projCdnGridLoader,
  type CrsLoaders,
} from '@ifc-lite/geo';

/**
 * Under the Node test runner no grid is fetched and callers get the bundled
 * `+towgs84` definition. Tests have no stable path to cdn.proj.org, and they
 * assert on tolerances both definitions satisfy.
 */
const underNodeTest = typeof process !== 'undefined' && !!process.env.NODE_TEST_CONTEXT;

/** Apply the viewer's policy when a request is made, after runtime configuration. */
export function createViewerCrsLoaders(skipGrids: boolean): CrsLoaders {
  const definition = epsgIoDefinitionLoader();
  const grid = projCdnGridLoader();
  return {
    epsgDefinition: async (code) => isFeatureEnabled('privacy.third-party') ? definition(code) : null,
    gridFile: skipGrids ? null : async (filename) => isFeatureEnabled('privacy.third-party') ? grid(filename) : null,
  };
}

// Install the viewer's default loaders on first import without clobbering
// custom loaders already installed before lazy reproject/crs-network loaded.
const existingLoaders = configureCrsLoaders(createViewerCrsLoaders(underNodeTest));
if (existingLoaders.epsgDefinition || existingLoaders.gridFile) {
  configureCrsLoaders(existingLoaders);
}

let starts = 0;
const startListeners = new Set<() => void>();

/** Start the projection engine over with its current loaders: a grid that failed to download is otherwise never asked for again. */
export function restartCrsNetwork(): void {
  configureCrsLoaders(configureCrsLoaders({}));
  starts += 1;
  for (const listener of startListeners) listener();
}

/** How often the engine was started over: a position that could not be worked out is worth another try after each. */
export function crsNetworkStarts(): number {
  return starts;
}

export function subscribeCrsNetworkStarts(listener: () => void): () => void {
  startListeners.add(listener);
  return () => { startListeners.delete(listener); };
}

configureCrsDiagnostics((message, cause) => {
  if (cause === undefined) console.warn(message);
  else console.warn(message, cause);
});
