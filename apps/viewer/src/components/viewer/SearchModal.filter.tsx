/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SearchModalFilter — chip-based structured-rule filtering.
 *
 * Owns the run lifecycle: assembles per-model arguments, folds the
 * inline search query into a Tier-1/Tier-0 candidate set when present,
 * runs the path-B evaluator (chunked + cancellable + progress), and
 * renders the result table. The chip-editing UI lives in
 * `SearchModalFilterBuilder`; that's a UI-only sibling that reads /
 * writes the same slice state.
 *
 * No DuckDB. No SQL editor. The path-B evaluator handles 4M-entity
 * models via `selectIterationSource` (byType / byStorey index
 * prefilter under AND + op:in), cheap-first per-entity rule ordering,
 * and async chunked yielding — so a single Run button is the whole
 * story.
 */

import { useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { useTranslation } from '@/i18n';
import { totalRuleCount } from '@ifc-lite/rules';
import {
  collectFilterResultGlobalIds,
  expandFilterRowsThroughAggregation,
  scanFilterResultRows,
} from '@/lib/search/isolate-filter-result';
import { toast } from '@/components/ui/toast';
import { SearchModalFilterBuilder } from './SearchModal.filter.builder';
import { FilterErrorBox, FilterResultTable } from './SearchModal.filter.resultTable';
import { FilterRunBar } from './SearchModal.filter.runBar';
import { useSearchFilterRunner } from './useSearchFilterRunner';
import { useSearchFilterRowActions } from './useSearchFilterRowActions';

export function SearchModalFilter() {
  const { t } = useTranslation();
  const {
    searchFilter,
    searchFilterResult,
    searchFilterRunning,
    searchFilterError,
    searchQuery,
    setSearchFilterResult,
    setSearchFilterError,
    models,
    activeModelId,
    setSelectedEntity,
    setSelectedEntityId,
    setSelectedEntityIds,
    isolateEntities,
    isolatedEntities,
    typeVisibility,
    toggleTypeVisibility,
    enterVimCycle,
    cameraCallbacks,
    setPendingListDraft,
    setListPanelVisible,
    setSearchModalOpen,
    autoRunPending,
    setAutoRunPending,
  } = useViewerStore(
    useShallow((s) => ({
      searchFilter: s.searchFilter,
      searchFilterResult: s.searchFilterResult,
      searchFilterRunning: s.searchFilterRunning,
      searchFilterError: s.searchFilterError,
      searchQuery: s.searchQuery,
      setSearchFilterResult: s.setSearchFilterResult,
      setSearchFilterError: s.setSearchFilterError,
      models: s.models,
      activeModelId: s.activeModelId,
      setSelectedEntity: s.setSelectedEntity,
      setSelectedEntityId: s.setSelectedEntityId,
      setSelectedEntityIds: s.setSelectedEntityIds,
      isolateEntities: s.isolateEntities,
      isolatedEntities: s.isolatedEntities,
      typeVisibility: s.typeVisibility,
      toggleTypeVisibility: s.toggleTypeVisibility,
      enterVimCycle: s.enterVimCycle,
      cameraCallbacks: s.cameraCallbacks,
      setPendingListDraft: s.setPendingListDraft,
      setListPanelVisible: s.setListPanelVisible,
      setSearchModalOpen: s.setSearchModalOpen,
      autoRunPending: s.searchFilterAutoRunPending,
      setAutoRunPending: s.setSearchFilterAutoRunPending,
    })),
  );

  const activeModel = activeModelId ? models.get(activeModelId) : undefined;
  const activeStore = activeModel?.ifcDataStore ?? null;
  const multiModel = models.size > 1;
  const filterRuleCount = totalRuleCount(searchFilter.groups);

  const { progress, limitHit, outdated, runFilter, withCurrentResult, cancelFilter } = useSearchFilterRunner({
    searchFilter,
    searchFilterResult,
    searchFilterRunning,
    searchQuery,
    filterRuleCount,
    autoRunPending,
    setAutoRunPending,
    setSearchFilterResult,
    setSearchFilterError,
    noRulesErrorMessage: t('searchModal.filterRun.noRulesError'),
  });

  const { selectionKeyIndex, handleRowClick, handleExport, handleCreateList } = useSearchFilterRowActions({
    searchFilter,
    searchFilterResult,
    withCurrentResult,
    filterRuleCount,
    models,
    activeModelId,
    setSelectedEntity,
    setSelectedEntityId,
    setSelectedEntityIds,
    enterVimCycle,
    cameraCallbacks,
    setPendingListDraft,
    setListPanelVisible,
    setSearchModalOpen,
  });

  /** Isolate the filter result's elements in the 3D view — same store
   *  channel (`isolateEntities` / `isolatedEntities`) HierarchyPanel uses
   *  for type/material/group isolation, so undo rides the existing
   *  "Clear type filter" ×  affordance for free. Federated results resolve
   *  each row through ITS OWN model_id column (see
   *  `collectFilterResultGlobalIds`), so a multi-model result isolates
   *  correctly across every source model, not just the active one — and a
   *  row whose model was unloaded after the run is skipped rather than
   *  colliding with another model's id space (#2532 review). Geometry-less
   *  assemblies are resolved to their geometry-bearing parts via
   *  `cameraCallbacks.resolveHighlightIds` (#2531) before isolating, or a
   *  result made of assemblies would blank the view. */
  const handleIsolateResult = useCallback(() => withCurrentResult(({ result, limitHit: rowLimit }) => {
    if (result.rows.length === 0) return;
    const defaultModelId = activeModelId ?? 'default';

    const globalIds = collectFilterResultGlobalIds(result, defaultModelId, (modelId, expressId) => {
      const isSpecial = modelId === 'legacy' || modelId === 'default' || modelId === '__legacy__';
      // toGlobalIdFromModels falls back to the raw expressId for an unknown
      // modelId (store/globalId.ts:31-34) — fine for the single-model
      // aliases, wrong for a federated row whose source model is no longer
      // loaded, where that raw id can collide with a still-loaded model's
      // id space. Skip those rows instead.
      if (!isSpecial && !models.has(modelId)) return null;
      return toGlobalIdFromModels(models, modelId, expressId);
    });

    if (globalIds.length === 0) {
      toast.error(t('searchModal.filterRun.nothingToIsolate'));
      return;
    }

    // A geometry-less assembly (IfcElementAssembly, an IfcStair used as a
    // container, …) owns no mesh: the renderer resolves `isolatedEntities`
    // against mesh ids directly, so isolating its bare id blanks the view.
    // Resolve through the same Viewport channel the Search tab's commit and
    // frameSelection use (`resolveHighlightIds`, backed by
    // expandToGeometryBearingIds — #2531): a geometry-bearing id passes
    // through untouched and deduplicated, a geometry-less one is replaced by
    // its geometry-bearing aggregated parts.
    const resolved = cameraCallbacks.resolveHighlightIds?.(globalIds) ?? [];
    let isolationIds = resolved;
    let fallbackPartTypes: ReadonlySet<string> | null = null;
    if (resolved.length === 0) {
      // Nothing resolved: either the renderer has not registered its
      // callbacks yet, or every matched row looks geometry-less to it. The
      // resolver checks bounds against the mesh list minus the ids type
      // visibility hides (Viewport's `typeHidden`), so an
      // assembly whose only parts are currently hidden types (IfcSpace,
      // IfcOpeningElement, ...) lands here even though it IS renderable once
      // those toggles flip (#2660 review). Expand through the aggregation
      // graph directly -- data-store side, visibility-blind -- so those
      // parts join the isolation set, and feed their types into the
      // matchedTypes gate below so the toggles actually flip. The raw ids
      // stay in the set: rows without aggregated parts keep their own mesh
      // ids that way, and isolating an empty set would hide the ENTIRE
      // model, which is strictly worse than the pre-resolution behaviour.
      //
      // Residual gap, documented rather than closed: when SOME rows resolve,
      // hidden-type parts of the ones that do not are still dropped, and a
      // second press after the toggles flipped recomputes a resolver-based
      // set (so it re-isolates instead of clearing). Both need the resolver
      // to see UNFILTERED geometry, which is Viewport plumbing shared with
      // frameSelection and the Search tab -- out of scope here.
      const expansion = expandFilterRowsThroughAggregation(result, defaultModelId, {
        relationshipsFor: (modelId) => models.get(modelId)?.ifcDataStore?.relationships,
        typeNameFor: (modelId, expressId) =>
          models.get(modelId)?.ifcDataStore?.entities.getTypeName(expressId) ?? null,
        toGlobalId: (modelId, expressId) =>
          models.has(modelId) ? toGlobalIdFromModels(models, modelId, expressId) : null,
      });
      fallbackPartTypes = expansion.partTypes;
      const merged = new Set(globalIds);
      for (const id of expansion.partGlobalIds) merged.add(id);
      isolationIds = [...merged];
    }

    // isolateEntities is a same-set TOGGLE (visibilitySlice.ts, `isolateEntities`):
    // pressing "Isolate in 3D" again on the identical result un-isolates
    // rather than re-isolating. Detect that up front so the un-isolate press
    // only clears — it must not also select/frame the id set and close the
    // modal as if a fresh isolation had just landed (#2532 review). Compared
    // against the RESOLVED ids, which are what the first press stored.
    const alreadyIsolated = isolatedEntities !== null &&
      isolatedEntities.size === isolationIds.length &&
      isolationIds.every((id) => isolatedEntities.has(id));

    if (alreadyIsolated) {
      isolateEntities(isolationIds);
      setSelectedEntityIds([]);
      toast.info(t('searchModal.filterRun.isolationCleared'));
      setSearchModalOpen(false);
      return;
    }

    // Sibling isolate paths (PropertiesPanel.handleIsolateGroupMembers,
    // HierarchyPanel's group isolation) flip the relevant hidden-by-default
    // type-visibility toggle BEFORE isolating, or the isolated set renders
    // nothing (#1075 / PR #1094 review) — the renderer independently drops
    // these types (store/constants.ts TYPE_VISIBILITY_SEMANTIC_DEFAULTS)
    // regardless of what isolateEntities is given. The Filter tab can match
    // any class, so apply the same gate here rather than blanking the view.
    const matchedTypes = new Set<string>();
    for (const row of scanFilterResultRows(result, defaultModelId)) {
      if (row.ifcType) matchedTypes.add(row.ifcType);
    }
    // Aggregated parts pulled in by the fallback above are isolated too, so
    // their types must clear the same gate -- a result of bare assemblies
    // over hidden-type parts would otherwise flip nothing and still blank.
    if (fallbackPartTypes) {
      for (const partType of fallbackPartTypes) matchedTypes.add(partType);
    }
    if (matchedTypes.has('IfcSpace') && !typeVisibility.spaces) toggleTypeVisibility('spaces');
    if (matchedTypes.has('IfcSpatialZone') && !typeVisibility.spatialZones) toggleTypeVisibility('spatialZones');
    if (matchedTypes.has('IfcOpeningElement') && !typeVisibility.openings) toggleTypeVisibility('openings');
    if (matchedTypes.has('IfcVirtualElement') && !typeVisibility.virtualElements) toggleTypeVisibility('virtualElements');

    isolateEntities(isolationIds);
    // Select the full isolated set (not just one row) so the frame below
    // encloses every isolated element. A single `setSelectedEntityIds` call
    // replaces both `selectedEntityIds` and `selectedEntityId` wholesale
    // (selectionSlice.ts:160-163), so no leading clear is needed here. The
    // MATCHED ids go last: `selectedEntityId` becomes the array's final
    // element, so the primary selection (what the Properties panel shows via
    // useModelSelection) stays a row the filter actually matched instead of
    // whichever expanded part happened to come out of the resolver last --
    // the same #1133 convention as SearchModal.text.tsx's commit
    // (`[...renderableParts, globalId]`) and HierarchyPanel's group isolate
    // (#2660 review). The Set dedups the overlap.
    setSelectedEntityIds([...isolationIds, ...globalIds]);

    if (rowLimit !== null) {
      toast.info(t('searchModal.filterRun.isolatingLimited', { limit: rowLimit.toLocaleString() }));
    }

    // frameEntities takes the explicit id set directly rather than reading it
    // back off selection state, and — unlike frameSelection — guards against
    // a degenerate/NaN bound (Viewport.tsx:1029-1033), so a non-geometric id
    // in the mix can't fling the camera off-model.
    if (cameraCallbacks.frameEntities) {
      window.setTimeout(() => cameraCallbacks.frameEntities?.(isolationIds), 50);
    }
    // Close the modal so the framing is actually visible — same reasoning
    // as handleRowClick above (dialog overlay is `fixed inset-0 bg-scrim/80`,
    // ui/dialog.tsx:23; PR #2396 is the regression this guards against).
    setSearchModalOpen(false);
  }), [
    withCurrentResult,
    activeModelId,
    models,
    isolatedEntities,
    typeVisibility,
    toggleTypeVisibility,
    setSelectedEntityIds,
    isolateEntities,
    cameraCallbacks,
    setSearchModalOpen,
    t,
  ]);

  if (!activeStore) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {t('searchModal.filterRun.noModelLoaded')}
      </div>
    );
  }

  const canRun = filterRuleCount > 0;

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {/* ── Builder (chip palette) ─────────────────────────────────────── */}
      {/* Bounded height so a long rules list scrolls with the wheel instead of
          growing unbounded and pushing the result table off-screen. (#1462) */}
      <div className="max-h-[45vh] shrink-0 overflow-y-auto border-b">
        <SearchModalFilterBuilder />
      </div>

      {/* ── Run bar: status · run/cancel · export ──────────────────────── */}
      <FilterRunBar
        ruleCount={filterRuleCount}
        groupCount={searchFilter.groups.length}
        combinator={searchFilter.groups[0]?.combinator ?? 'AND'}
        limit={searchFilter.limit}
        running={searchFilterRunning}
        canRun={canRun}
        progress={progress}
        limitHit={limitHit}
        result={searchFilterResult}
        outdated={outdated}
        onCreateList={handleCreateList}
        onIsolateResult={handleIsolateResult}
        onExport={handleExport}
        onRun={runFilter}
        onCancel={cancelFilter}
      />

      {multiModel && (
        <div className="border-b bg-muted/50 px-3 py-1.5 text-2xs text-muted-foreground">
          {t('searchModal.filterRun.multiModelNote', { count: models.size })}
        </div>
      )}

      {/* ── Result area: error stacks above the last good table ────────── */}
      {searchFilterError && <FilterErrorBox raw={searchFilterError} />}
      <FilterResultTable
        result={searchFilterResult}
        selectionKeyIndex={selectionKeyIndex}
        onRowClick={handleRowClick}
      />
    </div>
  );
}
