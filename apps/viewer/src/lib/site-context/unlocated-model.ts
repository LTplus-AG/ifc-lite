/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getEffectiveGeoreference } from '@/lib/geo/effective-georef';
import type { ViewerState } from '@/store';
import { hasUnboundedStreamingModel } from '@/store/unboundedStreaming';
import { siteContextTargetModel } from './site-context-command';

/**
 * The open IFC model to give a location, once everything is read and no model has one. Null for files
 * with any location, also one from IfcSite alone, and for files streamed read-only.
 */
export function unlocatedModel({ models, siteContextModels, georefMutations, loading }: Pick<ViewerState, 'models' | 'siteContextModels' | 'georefMutations' | 'loading'>): string | null {
  if (loading || hasUnboundedStreamingModel(models)) return null;
  const hosts = [...models.values()].filter(model => !siteContextModels.has(model.id));
  const isRead = hosts.every(model => model.loadState === undefined || model.loadState === 'complete' || model.loadState === 'error');
  if (!isRead || hosts.some(model => model.spatialReference?.horizontal
    || getEffectiveGeoreference(model.ifcDataStore, undefined, georefMutations.get(model.id)))) return null;
  const target = siteContextTargetModel();
  return target && models.get(target)?.ifcDataStore ? target : hosts.find(model => model.ifcDataStore)?.id ?? null;
}
