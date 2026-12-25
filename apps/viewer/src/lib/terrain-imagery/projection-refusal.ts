/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '@/i18n/registry';
import type { resolveProjectionOperation } from '@/lib/geo/reproject.js';

export type ProjectionRefusal = Extract<Awaited<ReturnType<typeof resolveProjectionOperation>>, { kind: 'refused' }>['reason'];

const KEYS = {
  'required-grid-unavailable': 'terrainImagery.failure.gridUnavailable',
  'approximation-not-authorized': 'terrainImagery.failure.onlyApproximate',
  unresolvable: 'terrainImagery.failure.unresolvable',
} as const satisfies Record<ProjectionRefusal, string>;

/** Why a coordinate system could not be resolved exactly, as part of a sentence. */
export function projectionRefusalText(reason: ProjectionRefusal): string {
  return translate(KEYS[reason]);
}
