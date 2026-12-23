/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The session's workplane resolver, installed on import. Kept apart from the
 * built-in command registrations (`builtin.ts`) and roof-height resolver
 * (`roof-height-resolver.ts`) because entering the Model workspace, the plan
 * view and palette availability resolve workplanes before any command runs,
 * while wall-reading roof heights and commands load with the workspace/tools.
 */

import { setWorkplaneResolver } from './registry.js';
import { buildStoreyWorkplane } from './workplane.js';

setWorkplaneResolver((s, modelId, spec) => (spec.kind === 'storey'
  ? buildStoreyWorkplane(s, modelId, spec.storeyId, spec.offset)
  : { refused: { reason: 'Section workplanes are not supported yet.', message: { labelKey: 'modelingCommand.noPlane' } } }));
