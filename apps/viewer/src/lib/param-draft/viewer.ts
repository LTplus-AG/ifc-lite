/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ifcxParamEvaluator } from '@/hooks/ingest/ifcxParamEvaluation';
import { subscribeWorkflowModelReads } from '@/lib/flow/run-session';
import { useViewerStore } from '@/store';
import { dataMutationPermission, subscribeLayerPublish } from '@/store/mutation-permission';
import { createDraftActions } from './actions.js';
import { createDraftHost, type DraftHost } from './host.js';
import { loadedSources } from './loaded-source.js';

/** The owner of this session must dispose it when finished. Importing this module starts no session. */
export function createViewerDraftActions(createHost: () => DraftHost = () => createDraftHost(ifcxParamEvaluator)) {
  return createDraftActions({
    getState: useViewerStore.getState,
    loadedSource: store => loadedSources.get(store),
    subscribe(listener) {
      const off = [useViewerStore.subscribe(listener), subscribeLayerPublish(listener), subscribeWorkflowModelReads(listener)];
      return () => { for (const unsubscribe of off) unsubscribe(); };
    },
    denied(modelId) {
      const access = dataMutationPermission(useViewerStore.getState(), modelId);
      return access.allowed ? undefined : access.reason;
    },
  }, createHost);
}
