/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Installs the wall-height roof resolver (`top-of-walls.ts`) on import.
 * Kept separate from `builtin-resolvers.ts` so boot-time workplane setup does
 * not pull the wall-reading / mutation-view / `@ifc-lite/sdk` authoring graph.
 */

import { setRoofHeightResolver } from './registry.js';
import { topOfWalls } from './top-of-walls.js';

setRoofHeightResolver(topOfWalls);
