/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel's assessment (#13356): shares from every loaded model, the
 * bundled KBOB edition, lexical matches, and the calculation with the
 * current what-if overrides layered on. Re-reads on any model edit.
 */

import { useEffect, useMemo, useState } from 'react';
import { applyOverrides, calculate, matchMaterials, type Assignment, type LcaDataset, type LcaResult, type MaterialQuantity } from '@ifc-lite/lca';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { getAllModelEntries } from '@/sdk/adapters/model-compat';
import { collectShares } from '@/lib/lca/collect-shares';
import { loadBundledDataset } from '@/lib/lca/dataset';

interface Matched {
  shares: readonly MaterialQuantity[];
  assignments: Map<string, Assignment>;
}

export type LcaAssessment =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; dataset: LcaDataset; result: LcaResult };

function loadedModels(state: Parameters<typeof getAllModelEntries>[0]): [string, IfcDataStore][] {
  return getAllModelEntries(state).flatMap(([id, model]): [string, IfcDataStore][] => (model.ifcDataStore ? [[id, model.ifcDataStore]] : []));
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function useLcaAssessment(): LcaAssessment {
  // Model ids and stores only: visibility, collapse and rename replace the
  // models Map too, and must not re-read every element.
  const modelIds = useViewerStore(useShallow((s) => loadedModels(s).map(([id]) => id)));
  const stores = useViewerStore(useShallow((s) => loadedModels(s).map(([, store]) => store)));
  const mutationViews = useViewerStore((s) => s.mutationViews);
  // Views mutate in place and only bump the version.
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const toGlobalId = useViewerStore((s) => s.toGlobalId);
  const overrides = useViewerStore((s) => s.lcaOverrides.present);

  const [dataset, setDataset] = useState<LcaDataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [matched, setMatched] = useState<Matched | null>(null);

  useEffect(() => {
    let live = true;
    loadBundledDataset().then((d) => live && setDataset(d), (err: unknown) => live && setError(message(err)));
    return () => { live = false; };
  }, []);

  const shares = useMemo(() => {
    const inputs = modelIds.map((modelId, i) => ({ modelId, store: stores[i], view: mutationViews.get(modelId) ?? null }));
    return collectShares(inputs, toGlobalId, mutationVersion);
  }, [modelIds, stores, mutationViews, mutationVersion, toGlobalId]);

  useEffect(() => {
    if (!dataset) return;
    const abort = new AbortController();
    matchMaterials(shares, dataset, { signal: abort.signal }).then(
      ({ assignments }) => setMatched({ shares, assignments }),
      (err: unknown) => { if (!abort.signal.aborted) setError(message(err)); },
    );
    return () => abort.abort();
  }, [shares, dataset]);

  return useMemo<LcaAssessment>(() => {
    if (error) return { status: 'error', message: error };
    // Matches for older shares would price the wrong elements: wait for the current ones.
    if (!dataset || matched?.shares !== shares) return { status: 'loading' };
    const assignments = applyOverrides(matched.assignments, overrides);
    return { status: 'ready', dataset, result: calculate(shares, dataset, assignments) };
  }, [error, dataset, matched, shares, overrides]);
}
