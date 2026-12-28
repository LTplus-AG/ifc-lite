/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { resolve } from '@/i18n/registry';
import type { ViewerState } from '@/store';
import type { PlacementState } from './state.js';

/** Why the places of `ids` cannot be changed yet, or null: one was read from a record whose pivot is only certain once the model has loaded (#14889). */
export function loadingPlacementRefusal(placement: PlacementState, ids: Iterable<string>): string | null {
  for (const id of ids) if (placement.placements.get(id)?.unread === 'loading') return resolve('notices.placement.stillLoading');
  return null;
}

/** Why the places cannot be written to a file, or null. A place read from an old record of a model that has not loaded completely would pass for a certain one there. */
export function placementExportRefusal({ models, modelPlacement }: Pick<ViewerState, 'models' | 'modelPlacement'>): string | null {
  const uncertain = [...models].find(([id]) => modelPlacement.placements.get(id)?.unread);
  return loadingPlacementRefusal(modelPlacement, models.keys())
    ?? (uncertain ? resolve('notices.placement.notExported', { model: uncertain[1].name }) : null);
}
