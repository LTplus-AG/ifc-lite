/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The session's workplane and roof-height resolvers, installed on import.
 * Kept apart from the built-in command registrations (`builtin.ts`) because
 * entering the Model workspace, the plan view and palette availability resolve
 * workplanes before any command runs, while the commands themselves load on
 * first use.
 */

import { setRoofHeightResolver, setWorkplaneResolver } from './registry.js';
import { topOfWalls } from './top-of-walls.js';
import { buildStoreyWorkplane } from './workplane.js';

setRoofHeightResolver(topOfWalls);

setWorkplaneResolver((s, modelId, spec) => (spec.kind === 'storey'
  ? buildStoreyWorkplane(s, modelId, spec.storeyId, spec.offset)
  : { refused: 'Section workplanes are not supported yet.' }));
