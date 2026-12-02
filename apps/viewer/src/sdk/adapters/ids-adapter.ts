/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseIDS } from '@ifc-lite/ids';
import { evaluateIdsCheck } from '@/lib/validation/run-ids-check';
import { resolveValidationTarget } from '@/hooks/ids/resolveValidationTarget';
import { resolve } from '@/i18n/registry';
import { getMutationViewForModel } from './mutation-view.js';
import type { StoreApi } from './types.js';

export async function validateActiveModelIds(store: Pick<StoreApi, 'getState'>, xml: string, signal?: AbortSignal) {
  const { activeModelId, models, ifcDataStore, idsLocale } = store.getState();
  const target = resolveValidationTarget({
    targetModelId: activeModelId ?? undefined, activeModelId, models, legacyDataStore: ifcDataStore,
  });
  if ('error' in target) throw new Error(resolve(target.error.labelKey, target.error.params));
  const mutationView = getMutationViewForModel(store, target.modelId);
  signal?.throwIfAborted();
  return evaluateIdsCheck({
    ...target, document: parseIDS(xml), mutationView,
    locale: idsLocale, signal, includePassingEntities: false,
  });
}
