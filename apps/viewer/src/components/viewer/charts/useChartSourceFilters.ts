/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Resolving every chart's `filter` to the elements it matches (#4946).
 * Async, because it runs the federated evaluator; shared by `ChartsPanel`
 * (dashboard cards) and `useDocumentData` (document chart blocks) so a
 * document prints the same filtered numbers the panel shows.
 *
 * Identical selector text or rule groups resolve ONCE per run, the same
 * dedupe `withResolvedClashSetFilters` uses for a clash set filter: "external
 * walls" as the filter of five charts is one federation scan, not five.
 *
 * Re-runs whenever the federation or a mutation changes; while a run is in
 * flight (or has thrown) every affected chart's state is `resolving` /
 * `error` rather than the STALE previous match — a chart must never show
 * matches computed against a model that has since been reloaded.
 */
import { useEffect, useMemo, useState } from 'react';
import type { ChartSourceFilter, ChartSpec } from '@ifc-lite/charts';
import type { Lens } from '@ifc-lite/lens';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { evaluatorModelsFromState, definedModelTagIdsOf } from '@/lib/model-tags/evaluator-models';
import { chartElementFilterKey, resolveChartFilter } from '@/lib/charts/source-filter';
import type { ChartFilterResolution } from '@/lib/charts/card-aggregation';
import { useActiveSchemaVersion } from '../SearchModal.filter.selector.js';
import { refusalFrom } from '@/lib/refusal';

export type ChartSourceFilterState = ChartFilterResolution;

/** Keyed by the canonical element-filter identity, not chart id: identical
 *  selectors or rule groups share one scan. */
export type ChartSourceFilters = ReadonlyMap<string, ChartSourceFilterState>;

const EMPTY: ChartSourceFilters = new Map();
const NO_LENSES: readonly Lens[] = [];

export function useChartSourceFilters(charts: readonly ChartSpec[]): ChartSourceFilters {
  const models = useViewerStore((s) => s.models);
  const modelTags = useViewerStore((s) => s.modelTags);
  const modelTagAssignments = useViewerStore((s) => s.modelTagAssignments);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const schemaVersion = useActiveSchemaVersion();

  // Keyed by `chartElementFilterKey`: callers use that same helper, so raw
  // whitespace remains significant in selector identity, and a selector
  // cannot collide with a serialized rule group (review finding).
  const filters = useMemo(() => {
    const byKey = new Map<string, ChartSourceFilter>();
    for (const chart of charts) {
      const key = chartElementFilterKey(chart.filter);
      if (key && chart.filter) byKey.set(key, chart.filter);
    }
    return byKey;
  }, [charts]);
  const selectors = useMemo(() => [...filters.keys()], [filters]);
  // A grouping rule matches through a saved Lens; only then does a Lens edit rescan.
  const readsGroupings = useMemo(() => [...filters.values()].some((filter) =>
    filter.groups?.some((group) => group.rules.some((rule) => rule.kind === 'customGrouping'))), [filters]);
  const savedLenses = useViewerStore((s) => (readsGroupings ? s.savedLenses : NO_LENSES));

  // A result belongs to the exact inputs that produced it. A replacement
  // model or changed filter must show "resolving" on its first commit.
  const request = useMemo(() => ({ id: Symbol(), selectors, filters, models, modelTags, modelTagAssignments, savedLenses, mutationVersion, schemaVersion }),
    [selectors, filters, models, modelTags, modelTagAssignments, savedLenses, mutationVersion, schemaVersion]);
  const [resolved, setResolved] = useState<{ requestId: symbol; filters: ChartSourceFilters }>();

  const resolvingForSelectors = useMemo(() => {
    const m = new Map<string, ChartSourceFilterState>();
    for (const text of selectors) m.set(text, { status: 'resolving' });
    return m;
  }, [selectors]);

  useEffect(() => {
    const { filters, selectors, schemaVersion, models } = request;
    if (selectors.length === 0) return;

    const live = useViewerStore.getState();
    const evaluatorModels = evaluatorModelsFromState({ ...request, mutationViews: live.mutationViews });
    const definedModelTagIds = definedModelTagIdsOf(request);
    // The evaluator's default cap (5,000) exists to bound an UNBOUNDED search;
    // a chart filter has a known, finite universe — every expressId the
    // federation could ever assign — so pass that instead of truncating a
    // federation with more than 5,000 matches (#4946 plan).
    let limit = 0;
    for (const m of models.values()) limit += (m.maxExpressId ?? 0) + 1;
    const toGlobalId = (modelId: string, expressId: number): number => toGlobalIdFromModels(models, modelId, expressId);

    let cancelled = false;
    // Aborts an in-flight federation scan this run supersedes (review
    // finding): otherwise a model/tag/mutation change while a large scan is
    // running leaves the obsolete scan consuming CPU alongside its replacement.
    const controller = new AbortController();
    void (async () => {
      const entries = await Promise.all(
        selectors.map(async (text): Promise<[string, ChartSourceFilterState]> => {
          try {
            const ids = await resolveChartFilter(evaluatorModels, filters.get(text), toGlobalId, {
              schemaVersion,
              definedModelTagIds,
              limit,
              signal: controller.signal,
            });
            return [text, { status: 'ok', ids: ids ?? new Set<number>() }];
          } catch (err) {
            return [text, { status: 'error', refusal: refusalFrom(err) }];
          }
        }),
      );
      if (!cancelled) setResolved({ requestId: request.id, filters: new Map(entries) });
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [request]);

  if (selectors.length === 0) return EMPTY;
  return resolved?.requestId === request.id ? resolved.filters : resolvingForSelectors;
}
