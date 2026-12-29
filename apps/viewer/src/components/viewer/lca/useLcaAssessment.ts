/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel's assessment (#13356): shares from every loaded model, the
 * pinned KBOB edition, lexical matches, and the calculation with the
 * current what-if overrides layered on. Collected again on any model edit.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { yieldForPaint } from '@ifc-lite/data';
import { shallow } from 'zustand/shallow';
import { applyOverrides, calculate, matchMaterials, type Assignment, type LcaDataset, type LcaResult, type MaterialQuantity } from '@ifc-lite/lca';
import { useShallow } from 'zustand/react/shallow';
import { getViewerStoreApi, settledStoreOf, useViewerStore } from '@/store';
import { collectShares, collectShareSlices, lcaModelInputs, lcaShareKey } from '@/lib/lca/collect-shares';
import { loadLcaDataset } from '@/lib/lca/dataset';
import { readElementVolumes, type ReadElementVolumes } from '@/lib/lca/volumes-reader';

interface Matched {
  request: symbol;
  shares: MaterialQuantity[];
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
  const key = useViewerStore(useShallow(lcaShareKey));
  const request = useMemo(() => {
    const state = useViewerStore.getState();
    return { id: Symbol(), models: lcaModelInputs(state), mutationVersion: state.mutationVersion, key, read };
  }, [key, read]);
  const overrides = useViewerStore((s) => s.lcaOverrides.present);

  // Dataset and matches land together, so the last pair keeps pricing while a rematch runs.
  const [matched, setMatched] = useState<Matched | null>(null);
  // An error names the attempt and shares it came from, so a retry or an edit outdates it.
  const [error, setError] = useState<{ attempt: number; request: symbol; message: string } | null>(null);
  // Bumped by Retry: reloads a failed dataset and re-runs a failed match.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // Only the first assessment can wait for shares. Once visible, the table
  // must price today's elements immediately, even while their names rematch.
  const shares = useMemo(() => {
    if (!matched) return null;
    if (matched.request === request.id) return matched.shares;
    return collectShares(request.models, request.mutationVersion, request.read);
  }, [request, matched]);

  useEffect(() => {
    if (matched?.request === request.id) return;
    const abort = new AbortController();
    const { signal } = abort;
    const current = () => {
      if (signal.aborted) return false;
      const live = useViewerStore.getState();
      if (shallow(request.key, lcaShareKey(live))) return true;
      // While an edit is held, the panel can only read the previous snapshot.
      // Retrying synchronously starves the frames that publish the new key.
      // Once settled, in-place graph edits still need an explicit refresh.
      if (settledStoreOf(getViewerStoreApi()).getState() === live) retry();
      return false;
    };
    async function assess() {
      let quantities = shares;
      if (!quantities) {
        const pass = collectShareSlices(request.models, request.mutationVersion, request.read);
        for (;;) {
          if (!current()) return;
          // Let the timer's delay elapse during the reads. Starting it
          // afterwards adds the browser's nested timer clamp to every slice.
          const resume = yieldForPaint();
          const result = pass.next();
          if (result.done) {
            quantities = result.value;
            break;
          }
          await resume;
        }
      }
      const dataset = await loadLcaDataset(signal);
      if (!current()) return;
      const { assignments } = await matchMaterials(quantities, dataset, { signal });
      if (current()) setMatched({ request: request.id, dataset, assignments, shares: quantities });
    }
    assess().catch((err: unknown) => {
      if (current()) setError({ request: request.id, attempt, message: message(err) });
    });
    return () => abort.abort();
  }, [request, matched, shares, attempt, retry]);

  return useMemo<LcaAssessment>(() => {
    if (error?.attempt === attempt && error.request === request.id) return { status: 'error', message: error.message, retry };
    // Assignments key on material name, so the last matches still price the
    // current shares while a rematch runs: an edit does not blank the panel,
    // and a name new since then reads unmatched until its match arrives.
    if (!matched || !shares) return { status: 'loading' };
    const assignments = applyOverrides(matched.assignments, overrides);
    return { status: 'ready', dataset: matched.dataset, result: calculate(shares, matched.dataset, assignments) };
  }, [error, attempt, retry, matched, shares, overrides, request]);
}
