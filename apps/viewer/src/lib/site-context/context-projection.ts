/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { projectedDefinitionInMetres } from '@ifc-lite/geo/proj4';
import { resolveProjectionId } from '@/lib/geo/reproject';

/** The renderer, request boxes and terrain all use metres even on a survey-foot grid. */
export async function contextProjection(crs: string): Promise<string | null> {
  const definition = await resolveProjectionId(crs);
  return definition && projectedDefinitionInMetres(definition);
}
