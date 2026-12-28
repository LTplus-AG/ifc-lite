/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel's assessment (#13356): shares from every loaded model, the
 * pinned KBOB edition, lexical matches, and the calculation with the
 * current what-if overrides layered on. Collected again on any model edit.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { applyOverrides, calculate, matchMaterials, type Assignment, type LcaDataset, type LcaResult, type MaterialQuantity } from '@ifc-lite/lca';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { collectShares, lcaModelInputs } from '@/lib/lca/collect-shares';
import { loadLcaDataset } from '@/lib/lca/dataset';
import { readElementVolumes, type ReadElementVolumes } from '@/lib/lca/volumes-reader';

interface Matched {
  dataset: LcaDataset;
  assignments: Map<string, Assignment>;
}

export type LcaAssessment =
  | { status: 'loading' }
  | { status: 'error'; message: string; retry: () => void }
  | { status: 'ready'; dataset: LcaDataset; result: LcaResult };

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function useLcaAssessment(read: ReadElementVolumes = readElementVolumes): LcaAssessment {
  // What the shares read, field by field: visibility, collapse and rename
  // replace the models Map too, and must not re-read every element.
  const modelIds = useViewerStore(useShallow((s) => lcaModelInputs(s).map((m) => m.modelId)));
  const stores = useViewerStore(useShallow((s) => lcaModelInputs(s).map((m) => m.store)));
  const idOffsets = useViewerStore(useShallow((s) => lcaModelInputs(s).map((m) => m.idOffset)));
  const views = useViewerStore(useShallow((s) => lcaModelInputs(s).map((m) => m.view)));
  // Views mutate in place and only bump the version.
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const overrides = useViewerStore((s) => s.lcaOverrides.present);

  // Dataset and matches land together, so the last pair keeps pricing while a rematch runs.
  const [matched, setMatched] = useState<Matched | null>(null);
  // An error names the attempt and shares it came from, so a retry or an edit outdates it.
  const [error, setError] = useState<{ attempt: number; shares: readonly MaterialQuantity[]; message: string } | null>(null);
  // Bumped by Retry: reloads a failed dataset and re-runs a failed match.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const shares = useMemo(() => {
    const inputs = modelIds.map((modelId, i) => ({ modelId, store: stores[i], idOffset: idOffsets[i], view: views[i] }));
    return collectShares(inputs, mutationVersion, read);
  }, [modelIds, stores, idOffsets, views, mutationVersion, read]);

  useEffect(() => {
    const abort = new AbortController();
    // The dataset loads once and is cached; a failed load is retried on the next run.
    // A superseded run must not overwrite a newer one's result or error.
    loadLcaDataset(abort.signal)
      .then((dataset) => matchMaterials(shares, dataset, { signal: abort.signal }).then(({ assignments }) => ({ dataset, assignments })))
      .then(
        ({ dataset, assignments }) => { if (!abort.signal.aborted) setMatched({ dataset, assignments }); },
        (err: unknown) => { if (!abort.signal.aborted) setError({ attempt, shares, message: message(err) }); },
      );
    return () => abort.abort();
  }, [shares, attempt]);

  return useMemo<LcaAssessment>(() => {
    if (error?.attempt === attempt && error.shares === shares) return { status: 'error', message: error.message, retry };
    // Assignments key on material name, so the last matches still price the
    // current shares while a rematch runs: an edit does not blank the panel,
    // and a name new since then reads unmatched until its match arrives.
    if (!matched) return { status: 'loading' };
    const assignments = applyOverrides(matched.assignments, overrides);
    return { status: 'ready', dataset: matched.dataset, result: calculate(shares, matched.dataset, assignments) };
  }, [error, attempt, retry, matched, shares, overrides]);
}
