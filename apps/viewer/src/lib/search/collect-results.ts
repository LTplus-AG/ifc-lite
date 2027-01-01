/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { Tier1IndexRecord } from '@/store/slices/searchSlice.js';
import type { FederatedModel } from '@/store/types.js';
import { runTier0Scan, type SearchResult, type ScanModel } from './tier0-scan.js';
import { orderSearchResults } from './search-match.js';
import { sessionEdits, type EditedModel } from './session-edits.js';
import { queryTier1Indexes, type Tier1Index } from './tier1-index.js';

/** The advanced search list and its Bulk target use the same capped, ordered result set. */
export const SEARCH_RESULT_LIMIT = 5000;

export function collectSearchResults(
  models: ReadonlyMap<string, FederatedModel>,
  indexes: ReadonlyMap<string, Tier1IndexRecord>,
  views: ReadonlyMap<string, MutablePropertyView>,
  query: string,
  limit = SEARCH_RESULT_LIMIT,
): SearchResult[] {
  return orderSearchResults(searchModels(
    [...models.values()].map(({ id, ifcDataStore }) => ({ id, store: ifcDataStore, view: views.get(id) })), indexes, query, limit), limit);
}

/** Every model's matches in no order, at most `limit` per tier: by the index where there is one, and by this session's edits. */
export function searchModels(
  models: readonly EditedModel[],
  indexes: ReadonlyMap<string, { status: string; index?: Tier1Index | null }>,
  query: string,
  limit: number,
): SearchResult[] {
  if (!query.trim()) return [];
  const tier0: ScanModel[] = [];
  const tier1: Tier1Index[] = [];
  for (const { id, store } of models) {
    if (!store) continue;
    const record = indexes.get(id);
    if (record?.status === 'ready' && record.index) tier1.push(record.index);
    else tier0.push({ id, ifcDataStore: store });
  }
  const edits = sessionEdits(models);
  // The edited rows are left out before the limit counts: a hundred renamed parts must not use up the list.
  const options = { limit, skip: edits.skip };
  return [
    ...(tier1.length ? queryTier1Indexes(tier1, query, options) : []),
    ...(tier0.length ? runTier0Scan(tier0, query, options) : []),
    ...edits.find(query),
  ];
}
