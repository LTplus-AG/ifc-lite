/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The list runs behind a document's table blocks (#5142), one `TableState`
 * per block. A list is run through `runListFederated` — the Lists panel's
 * own path — but never through the panel's single `listResult` slot, and
 * asynchronously: a pset-heavy list over a large federation takes seconds,
 * and the preview must not freeze on every keystroke.
 *
 * Results are keyed by the list's content (not the block: two blocks over
 * the same list share one run) under a `dataKey` that changes whenever
 * something a run READS changes: the models' data stores, their tags, a
 * mutation, the zones, the unit overrides — and the geometry only when a
 * list has a world-coordinate column, because the store replaces
 * `geometryResult`/`models` on every streamed batch of a load and a
 * pset-heavy list must not re-run per batch (review finding). A result
 * computed under an older `dataKey` is unreachable, so a reloaded model can
 * never surface rows from the model it replaced (the #4946 lesson).
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ListDefinition } from '@ifc-lite/lists';
import { useViewerStore } from '@/store';
import { apportionmentDrainStateKey, ListZoneGeometryChangedError, subscribeDrainStaleness } from '@/lib/zones/scene-drain-state';
import { resolve as resolveMessage } from '@/i18n/registry';
import { listReadsZoneVolumes } from '@/lib/lists/list-condition-fields';
import type { DocumentSpec, ListTableSource, TableBlock, ValidationTableSource } from '@/lib/document/types';
import type { TableState } from '@/lib/document/resolve-table';
import { resolveComparisonTableState } from '@/lib/document/resolve-comparison-table';
import { resolveValidationTableState } from '@/lib/document/resolve-validation-table';
import { prepareListTable } from '@/lib/document/prepare-list-table';
import { useListProviders } from '../lists/useListProviders';
import { listFingerprint } from '@/lib/document/list-fingerprint';

/** `true` when a list reads world coordinates, whose values move with the geometry and render frame. */
export function listReadsGeometry(list: ListDefinition): boolean {
  return list.columns.some((c) => c.source === 'geometry')
    || list.groups.some((group) => group.rules.some((rule) => rule.kind === 'listCondition' && rule.source === 'geometry'));
}

/** `true` when a list reads a custom grouping, whose members come from a saved Lens. */
function listReadsGroupings(list: ListDefinition): boolean {
  return list.columns.some((c) => c.source === 'customGrouping')
    || list.groups.some((group) => group.rules.some((rule) => rule.kind === 'customGrouping'));
}

/** Counts up each time `value` changes identity between renders. */
function useVersionOf(value: unknown): number {
  const ref = useRef({ value, version: 0 });
  if (ref.current.value !== value) ref.current = { value, version: ref.current.version + 1 };
  return ref.current.version;
}

/** The same object while every dep is `===` its predecessor; a new one otherwise. */
function useStableKey(deps: readonly unknown[]): object {
  const ref = useRef<{ deps: readonly unknown[]; key: object } | null>(null);
  const prev = ref.current;
  if (prev && prev.deps.length === deps.length && prev.deps.every((d, i) => d === deps[i])) return prev.key;
  const next = { deps, key: {} };
  ref.current = next;
  return next.key;
}

const EMPTY: ReadonlyMap<string, TableState> = new Map();
const RESOLVING: TableState = { status: 'resolving' };
const NO_MODEL: TableState = { status: 'no-model' };

interface Results {
  key: object;
  byFingerprint: ReadonlyMap<string, TableState>;
}

/** Defers to the next frame in the browser; a timer where there is no frame (tests). */
const nextFrame = (fn: () => void): (() => void) => {
  if (typeof requestAnimationFrame === 'function') {
    const handle = requestAnimationFrame(fn);
    return () => cancelAnimationFrame(handle);
  }
  const handle = setTimeout(fn, 0);
  return () => clearTimeout(handle);
};

export function useDocumentTables(document: DocumentSpec | null): ReadonlyMap<string, TableState> {
  const providers = useListProviders();
  const { pairs, hasData } = providers;
  // The run reads the LATEST providers/units (a geometry batch rebuilds them without changing rows).
  const providersRef = useRef(providers);
  providersRef.current = providers;
  const unitDisplayOverrides = useViewerStore((s) => s.unitDisplayOverrides);
  const modelTags = useViewerStore((s) => s.modelTags);
  const modelTagAssignments = useViewerStore((s) => s.modelTagAssignments);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const zoneSets = useViewerStore((s) => s.zoneSets);
  const zoneAssignments = useViewerStore((s) => s.zoneAssignments);
  const zoneApportionment = useViewerStore((s) => s.zoneApportionment);
  const drainKey = useSyncExternalStore(subscribeDrainStaleness, apportionmentDrainStateKey);
  // A validation table resolves synchronously against the store's own report — no run, no
  // fingerprint, no frame scheduling; it is recomputed on every render whose inputs changed, the
  // same way a chart block's aggregation is (#5138).
  const validationReport = useViewerStore((s) => s.idsValidationReport);
  const models = useViewerStore((s) => s.models);

  const blocks = useMemo(() => (document?.blocks ?? []).filter((b): b is TableBlock & { source: ListTableSource } => b.kind === 'table' && b.source.kind === 'list'), [document]);
  const validationBlocks = useMemo(() => (document?.blocks ?? []).filter((b): b is TableBlock & { source: ValidationTableSource } => b.kind === 'table' && b.source.kind === 'validation'), [document]);
  const validationStates = useMemo(() => {
    const modelName = (modelId: string): string => models.get(modelId)?.name ?? modelId;
    const out = new Map<string, TableState>();
    for (const b of validationBlocks) out.set(b.id, resolveValidationTableState(b.source, validationReport, modelName));
    return out;
  }, [validationBlocks, validationReport, models]);

  // A fresh identity whenever anything a run reads changes: results are only valid under the key they were computed for.
  // The data stores (not the model objects: a streamed batch replaces those) stand for the federation.
  const dataKey = useStableKey([
    pairs.length,
    ...pairs.flatMap((p) => [p.modelId, p.store]),
    unitDisplayOverrides, modelTags, modelTagAssignments, mutationVersion, zoneSets, zoneAssignments, zoneApportionment,
  ]);
  // Providers are rebuilt on every geometry batch; only a list reading world coordinates cares.
  const geometryVersion = useVersionOf(pairs);
  // A Lens edit re-runs only the lists that read a grouping.
  const groupingVersion = useVersionOf(useViewerStore((s) => s.savedLenses));

  const fingerprints = useMemo(() => {
    const byBlock = new Map<string, string>();
    for (const b of blocks) {
      const list = b.source.list;
      byBlock.set(b.id, listFingerprint(list)
        + (listReadsGeometry(list) ? `|geometry:${geometryVersion}` : '')
        + (listReadsGroupings(list) ? `|groupings:${groupingVersion}` : '')
        + (listReadsZoneVolumes(list) ? `|zoneVolumes:${drainKey}` : ''));
    }
    return byBlock;
  }, [blocks, geometryVersion, groupingVersion, drainKey]);
  // The distinct lists to run. A document edit re-runs the effect, which then finds nothing left to do.
  const wantedList = useMemo(() => [...new Set(fingerprints.values())].sort(), [fingerprints]);

  const [results, setResults] = useState<Results>({ key: dataKey, byFingerprint: EMPTY });
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const current = results.key === dataKey ? results.byFingerprint : EMPTY;

  useEffect(() => {
    if (!hasData) return;
    const live = resultsRef.current;
    const done = live.key === dataKey ? live.byFingerprint : EMPTY;
    const wanted = wantedList.filter((fp) => !done.has(fp));
    if (wanted.length === 0) return;
    const definitions = new Map<string, ListDefinition>();
    for (const b of blocks) definitions.set(fingerprints.get(b.id)!, b.source.list);

    let cancelled = false;
    const controller = new AbortController();
    let cancelFrame: (() => void) | null = null;
    // One list per frame, in sequence: two heavy blocks must not double the stall.
    const runAt = (i: number): void => {
      if (cancelled || i >= wanted.length) return;
      cancelFrame = nextFrame(() => { void (async () => {
        if (cancelled) return;
        const fp = wanted[i];
        const list = definitions.get(fp);
        let state: TableState;
        try {
          if (!list) throw new Error('list definition missing');
          // `executeList` already applied the list's `sortBy` per model; the export model is built
          // exactly as the Lists panel builds it for its own export.
          const live = providersRef.current;
          const storeState = useViewerStore.getState();
          state = await prepareListTable(list, live.pairs, live.modelUnits, storeState, { signal: controller.signal });
          if (cancelled) return;
        } catch (err) {
          if (cancelled) return;
          // Shown in the block (preview and PDF), like the Lists panel's error box (#4317).
          console.error('[Documents] table block list run failed:', err);
          state = {
            status: 'error',
            message: err instanceof ListZoneGeometryChangedError
              ? resolveMessage('lists.panel.zoneGeometryChanged')
              : err instanceof Error ? err.message : String(err),
          };
        }
        setResults((prev) => {
          const base = prev.key === dataKey ? prev.byFingerprint : EMPTY;
          return { key: dataKey, byFingerprint: new Map(base).set(fp, state) };
        });
        runAt(i + 1);
      })(); });
    };
    runAt(0);
    return () => { cancelled = true; controller.abort(); cancelFrame?.(); };
  }, [dataKey, wantedList, fingerprints, blocks, hasData]);

  return useMemo(() => {
    const out = new Map<string, TableState>();
    for (const [blockId, fp] of fingerprints) out.set(blockId, hasData ? (current.get(fp) ?? RESOLVING) : NO_MODEL);
    for (const [blockId, state] of validationStates) out.set(blockId, state);
    for (const block of document?.blocks ?? []) {
      if (block.kind === 'table' && block.source.kind === 'comparison') out.set(block.id, resolveComparisonTableState(block.source.comparison));
    }
    return out;
  }, [fingerprints, current, hasData, validationStates, document]);
}
