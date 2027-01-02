/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel's assessment (#13356): shares from every loaded model, the
 * active source's dataset (KBOB, ÖKOBAUDAT, or user-imported openEPD files),
 * source-scoped lexical matches, and the calculation with that source's
 * what-if overrides layered on.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { yieldForPaint } from '@ifc-lite/data';
import { shallow } from 'zustand/shallow';
import {
  applyOverrides,
  calculate,
  matchMaterials,
  parseOpenEpdFiles,
  type Assignment,
  type LcaDataset,
  type LcaResult,
  type MaterialQuantity,
  type OpenEpdImportResult,
} from '@ifc-lite/lca';
import { useShallow } from 'zustand/react/shallow';
import { getViewerStoreApi, settledStoreOf, useViewerStore } from '@/store';
import type { LcaSourceId } from '@/store/slices/lcaSlice';
import { collectShares, collectShareSlices, lcaModelInputs, lcaShareKey } from '@/lib/lca/collect-shares';
import { loadLcaDataset } from '@/lib/lca/dataset';
import { assessmentCoverage, type LcaCoverage } from '@/lib/lca/labels';
import { readElementVolumes, type ReadElementVolumes } from '@/lib/lca/volumes-reader';

interface Matched {
  request: symbol;
  source: LcaSourceId;
  shares: MaterialQuantity[];
  dataset: LcaDataset;
  assignments: Map<string, Assignment>;
}

export type LcaAssessment =
  | { status: 'loading'; openEpdImport?: OpenEpdImportResult | null }
  | { status: 'empty-openepd'; openEpdImport: OpenEpdImportResult | null }
  | { status: 'error'; message: string; retry: () => void; openEpdImport?: OpenEpdImportResult | null }
  | { status: 'ready'; dataset: LcaDataset; result: LcaResult; coverage: LcaCoverage; openEpdImport?: OpenEpdImportResult | null };

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function useLcaAssessment(read: ReadElementVolumes = readElementVolumes): LcaAssessment {
  const source = useViewerStore((s) => s.lcaSource);
  const openEpdFiles = useViewerStore((s) => s.lcaOpenEpdFiles);
  const openEpdImport = useMemo(
    () => (source === 'openepd' && openEpdFiles.length > 0 ? parseOpenEpdFiles(openEpdFiles) : null),
    [source, openEpdFiles],
  );
  const openEpdDataset = openEpdImport?.dataset ?? null;

  // What the shares read, field by field: visibility, collapse and rename
  // replace the models Map too, and must not re-read every element.
  const key = useViewerStore(useShallow(lcaShareKey));
  const request = useMemo(() => {
    const state = useViewerStore.getState();
    return {
      id: Symbol(),
      source,
      openEpdDataset,
      models: lcaModelInputs(state),
      mutationVersion: state.mutationVersion,
      key,
      read,
    };
  }, [key, read, source, openEpdDataset]);
  const overrides = useViewerStore((s) => s.lcaOverrides.present);

  // Dataset and matches land together, so the last pair for the same source keeps pricing while a rematch runs.
  const [matched, setMatched] = useState<Matched | null>(null);
  const [error, setError] = useState<{ attempt: number; request: symbol; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const sameSourceMatched = matched?.source === source
    && (source !== 'openepd' || matched.dataset === openEpdDataset)
    ? matched
    : null;

  // Only the first assessment for a source can wait for shares. Once visible,
  // the table prices today's elements immediately even while names rematch.
  const shares = useMemo(() => {
    if (!sameSourceMatched) return null;
    if (sameSourceMatched.request === request.id) return sameSourceMatched.shares;
    return collectShares(request.models, request.mutationVersion, request.read);
  }, [request, sameSourceMatched]);

  useEffect(() => {
    if (source === 'openepd' && !openEpdDataset) return;
    if (sameSourceMatched?.request === request.id) return;
    const abort = new AbortController();
    const { signal } = abort;
    const current = () => {
      if (signal.aborted) return false;
      const live = useViewerStore.getState();
      if (live.lcaSource !== source) return false;
      if (shallow(request.key, lcaShareKey(live))) return true;
      if (settledStoreOf(getViewerStoreApi()).getState() === live) retry();
      return false;
    };
    async function assess() {
      let quantities = shares;
      if (!quantities) {
        const pass = collectShareSlices(request.models, request.mutationVersion, request.read);
        for (;;) {
          if (!current()) return;
          const resume = yieldForPaint();
          const result = pass.next();
          if (result.done) {
            quantities = result.value;
            break;
          }
          await resume;
        }
      }
      const dataset = source === 'openepd' ? openEpdDataset! : await loadLcaDataset(signal, source);
      if (!current()) return;
      const { assignments } = await matchMaterials(quantities, dataset, { signal });
      if (current()) setMatched({ request: request.id, source, dataset, assignments, shares: quantities });
    }
    assess().catch((err: unknown) => {
      if (current()) setError({ request: request.id, attempt, message: message(err) });
    });
    return () => abort.abort();
  }, [request, sameSourceMatched, shares, attempt, retry, source, openEpdDataset]);

  return useMemo<LcaAssessment>(() => {
    if (source === 'openepd' && !openEpdDataset) return { status: 'empty-openepd', openEpdImport };
    if (error?.attempt === attempt && error.request === request.id) {
      return { status: 'error', message: error.message, retry, openEpdImport };
    }
    if (!sameSourceMatched || !shares) return { status: 'loading', openEpdImport };
    const assignments = applyOverrides(sameSourceMatched.assignments, overrides);
    const result = calculate(shares, sameSourceMatched.dataset, assignments);
    return {
      status: 'ready',
      dataset: sameSourceMatched.dataset,
      result,
      coverage: assessmentCoverage(shares, result),
      openEpdImport,
    };
  }, [source, openEpdDataset, openEpdImport, error, attempt, retry, sameSourceMatched, shares, overrides, request]);
}
