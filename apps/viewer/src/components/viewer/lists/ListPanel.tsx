/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ListPanel - Main container for the Lists feature
 *
 * Shows either:
 * - List builder (when creating/editing a list)
 * - List results table (when a list has been executed)
 * - List library (saved lists + presets)
 */

import React, { useCallback, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { ArrowLeft, Plus, Settings2, Table2, Upload } from 'lucide-react';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { Button } from '@/components/ui/button';
import { PanelHeader } from '@/components/ui/panel-header';
import { useViewerStore } from '@/store';
import {
  summariseListRows,
  importListDefinition,
  exportListDefinition,
} from '@/lib/lists';
import type { ListDefinition, ListGrouping } from '@/lib/lists';
import { executeNativeList } from '@/lib/lists/execute-native-list';
import { ListZoneGeometryChangedError } from '@/lib/zones/scene-drain-state';
import { shownSaveFailure } from '@/lib/storage/save-result';
import { carryListRun, listResultGrouping, listRunDefinition } from '@/lib/lists/run-provenance';
import { beginActivity, finishActivity } from '@/lib/activity/activity-journal';
import { analysisStampOf, useAnalysisStaleness } from '@/hooks/useAnalysisStaleness';
import { useAssistantAction } from '@/components/viewer/assistant/AssistantAction';
import { useListProviders } from './useListProviders';
import { ListBuilder } from './ListBuilder';
import { ListResultsTable } from './ListResultsTable';
import { ListErrorBox } from './ListErrorBox';
import { downloadListWorkbook } from './download-list-workbook';
import { ListLibrary } from './ListLibrary';
import { useTranslation } from '@/i18n/useTranslation';
import { formatLocaleCount } from './formatLocaleCount';

type PanelView = 'library' | 'builder' | 'results';

/** An edit settles for this long before the open result runs again. */
const AUTO_REFRESH_DELAY_MS = 200;
/** A result that took longer than this to run is not re-run on every edit; it shows as out of date instead. */
const AUTO_REFRESH_MAX_RUN_MS = 1000;

export function ListPanel() {
  const { t, locale } = useTranslation();
  const assistant = useAssistantAction();
  const pendingListDraft = useViewerStore((s) => s.pendingListDraft);
  const [view, setView] = useState<PanelView>(() => (pendingListDraft ? 'builder' : 'library'));
  const [editingList, setEditingList] = useState<ListDefinition | null>(() => pendingListDraft);

  const listDefinitions = useViewerStore((s) => s.listDefinitions);
  const activeListId = useViewerStore((s) => s.activeListId);
  const listResult = useViewerStore((s) => s.listResult);
  const listExecuting = useViewerStore((s) => s.listExecuting);
  const addListDefinition = useViewerStore((s) => s.addListDefinition);
  const updateListDefinition = useViewerStore((s) => s.updateListDefinition);
  const deleteListDefinition = useViewerStore((s) => s.deleteListDefinition);
  const setActiveListId = useViewerStore((s) => s.setActiveListId);
  const setListResult = useViewerStore((s) => s.setListResult);
  const setListExecuting = useViewerStore((s) => s.setListExecuting);
  const listError = useViewerStore((s) => s.listError);
  const listErrorShown = useViewerStore((s) => s.listErrorShown);
  const setListError = useViewerStore((s) => s.setListError);

  // A draft handed off from "Create list" (search filter) opens straight into
  // the builder for column configuration, then is cleared so it fires once.
  if (useChanged([pendingListDraft]) && pendingListDraft) {
    setEditingList(pendingListDraft);
    setView('builder');
  }
  React.useEffect(() => {
    if (!pendingListDraft) return;
    const state = useViewerStore.getState();
    if (state.pendingListDraft === pendingListDraft) {
      state.setPendingListDraft(null);
    }
  }, [pendingListDraft]);

  const importInputRef = React.useRef<HTMLInputElement>(null);
  const listRunRef = React.useRef<AbortController | null>(null);
  const refreshedFor = React.useRef('');

  // Providers + declared units per model, shared with document table blocks (#5142).
  const { pairs: modelProviderPairs, providers: allProviders, stores: allStores, modelUnits, hasData } = useListProviders();
  React.useEffect(() => () => listRunRef.current?.abort(), [modelProviderPairs]);
  const listModelIds = React.useMemo(() => modelProviderPairs.map((pair) => pair.modelId), [modelProviderPairs]);

  const handleExecuteList = useCallback((definition: ListDefinition, refresh = false) => {
    if (!hasData) return;
    listRunRef.current?.abort();
    const controller = new AbortController();
    listRunRef.current = controller;
    // A refresh of the open result is not a run the person started: it gets no Activity row.
    const job = refresh ? null : beginActivity({ kind: 'check', title: 'activityTray.job.list', panel: 'lists', subject: definition.name,
      cancel: () => controller.abort() });
    let outcome: 'completed' | 'failed' | 'cancelled' = 'cancelled';
    let detail: string | undefined;

    setListExecuting(true);
    setListError(null);
    setEditingList(definition);

    // Use requestAnimationFrame to avoid blocking UI during execution
    requestAnimationFrame(() => { void (async () => {
      try {
        if (controller.signal.aborted) return;
        const result = await executeNativeList(definition, {
          pairs: modelProviderPairs, signal: controller.signal, legacyName: t('lists.resultChrome.loadedModel'),
        });
        if (controller.signal.aborted) return;
        setActiveListId(definition.id);
        setListResult(result);
        setView('results');
        outcome = 'completed';
      } catch (err) {
        if (controller.signal.aborted) return;
        // Must be user-visible, not just logged (#4317) — e.g. a name-pattern
        // column compileNameMatcher's ReDoS guard rejects. `view` stays put
        // (never reaches 'results'), so the error box renders over it.
        console.error('[Lists] Execution failed:', err);
        detail = err instanceof ListZoneGeometryChangedError
          ? t('lists.panel.zoneGeometryChanged')
          : err instanceof Error ? err.message : String(err);
        outcome = 'failed';
        setListError(detail);
      } finally {
        if (job !== null) finishActivity(job, controller.signal.aborted ? 'cancelled' : outcome, detail ? { detail } : {});
        if (listRunRef.current === controller) {
          // A provider swap (for example remeshing) cancels an unfinished run.
          // It has not refreshed this state yet; allow the stale result to retry.
          if (refresh && controller.signal.aborted) refreshedFor.current = '';
          listRunRef.current = null;
          setListExecuting(false);
        }
      }
    })(); });
  }, [hasData, modelProviderPairs, setActiveListId, setListResult, setListExecuting, setListError, t]);

  // An open schedule follows the model (#9296): when an edit makes the shown result stale, it
  // runs again shortly after, with the grouping on screen. Once per model state, so a run that
  // fails is not retried in a loop; a list that took long to run waits for the person instead.
  const stale = useAnalysisStaleness(analysisStampOf(listResult));
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const geometryContentVersion = useViewerStore((s) => s.geometryContentVersion);
  React.useEffect(() => {
    const definition = listResult ? listRunDefinition(listResult) : null;
    const state = `${mutationVersion}:${geometryContentVersion}`;
    if (view !== 'results' || !stale || !listResult || !definition || listExecuting || refreshedFor.current === state) return;
    // Only a run known to have been quick: a missing or non-finite time is not one.
    if (!(listResult.executionTime <= AUTO_REFRESH_MAX_RUN_MS)) return;
    const timer = setTimeout(() => { refreshedFor.current = state; handleExecuteList(definition, true); }, AUTO_REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [view, stale, listResult, listExecuting, mutationVersion, geometryContentVersion, handleExecuteList]);

  const handleCreateNew = useCallback(() => {
    setEditingList(null);
    setView('builder');
  }, []);

  const handleEdit = useCallback((definition: ListDefinition) => {
    setEditingList(definition);
    setView('builder');
  }, []);

  const handleDuplicate = useCallback((definition: ListDefinition) => {
    const clone: ListDefinition = {
      ...definition,
      id: crypto.randomUUID(),
      name: t('lists.panel.copyName', { name: definition.name }),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    addListDefinition(clone);
  }, [addListDefinition, t]);

  const handleSaveList = useCallback((definition: ListDefinition) => {
    // Check if updating existing or adding new
    const exists = listDefinitions.some(d => d.id === definition.id);
    if (exists) {
      updateListDefinition(definition.id, definition);
    } else {
      addListDefinition(definition);
    }
    setView('library');
  }, [listDefinitions, addListDefinition, updateListDefinition]);

  const handleDelete = useCallback((id: string) => {
    deleteListDefinition(id);
  }, [deleteListDefinition]);

  const handleEditFromResults = useCallback(() => {
    const result = useViewerStore.getState().listResult;
    const definition = (result ? listRunDefinition(result) : null) ?? editingList;
    if (definition) {
      setEditingList(definition);
      setView('builder');
    }
  }, [editingList]);

  // Grouping/summing changed directly from the results table: update the
  // executed definition (so Settings reflects it), persist if it's saved, and
  // re-derive groups/summary over the current rows for a consistent result.
  const handleGroupingFromTable = useCallback((grouping: ListGrouping | undefined) => {
    const current = useViewerStore.getState().listResult;
    const def = (current ? listRunDefinition(current) : null) ?? editingList;
    if (!def) return;
    const next: ListDefinition = { ...def, grouping };
    setEditingList(next);
    if (listDefinitions.some((d) => d.id === def.id)) {
      updateListDefinition(def.id, { grouping });
    }
    if (current) {
      const summ = summariseListRows(next, current.rows);
      setListResult(carryListRun(current, { ...current, groups: summ.groups, summary: summ.summary }, next));
    }
  }, [editingList, listDefinitions, updateListDefinition, setListResult]);

  const handleImport = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setListError(null);
    try {
      const definition = await importListDefinition(file);
      addListDefinition(definition);
    } catch (err) {
      // Same bar as execution (#4317): a bad file must not silently no-op.
      console.error('[Lists] Import failed:', err);
      setListError(err instanceof Error ? err.message : String(err));
    }
    e.target.value = '';
  }, [addListDefinition, setListError]);

  const handleExportDefinition = useCallback((definition: ListDefinition) => {
    exportListDefinition(definition);
  }, []);

  return (
    <div className="flex flex-col h-full">
      <PanelHeader
        icon={<Table2 />}
        showHostedTitle={view !== 'library'}
        title={view === 'library' ? t('lists.panel.title') : view === 'builder'
          ? (editingList ? t('lists.panel.editList') : t('lists.panel.newList')) : t('lists.panel.results')}
        meta={view === 'results' && listResult && (
          <span className="text-xs text-muted-foreground">
            ({listRunDefinition(listResult)?.materialLayers ? t(listRunDefinition(listResult)?.materialLayers === 'components' ? 'lists.componentCount' : 'lists.layerCount', { count: listResult.totalCount }) : t('lists.panel.resultsSummary', {
              count: listResult.totalCount,
              countDisplay: formatLocaleCount(listResult.totalCount, locale),
              ms: listResult.executionTime.toFixed(0),
            })})
          </span>
        )}
        leading={view === 'builder' && (
          <Button variant="ghost" size="sm" onClick={() => setView('library')} className="h-7 px-2 text-xs">
            {t('common.cancel')}
          </Button>
        )}
        actions={view === 'library' ? [
          { id: 'list-new', label: t('lists.library.newList'), icon: <Plus className="h-4 w-4" />, disabled: !hasData, onSelect: handleCreateNew },
          { id: 'list-import', label: t('lists.library.import'), icon: <Upload className="h-4 w-4" />, onSelect: () => importInputRef.current?.click() },
          assistant,
        ] : view === 'results' ? [
          { id: 'list-edit', label: t('lists.panel.editConfiguration'), icon: <Settings2 className="h-4 w-4" />, onSelect: handleEditFromResults },
          { id: 'list-back', label: t('lists.panel.backToLists'), icon: <ArrowLeft className="h-4 w-4" />, onSelect: () => setView('library') },
          assistant,
        ] : [assistant]}
      />

      {/* Rendered over whichever view is active — #4317. */}
      {listError && <ListErrorBox message={shownSaveFailure({ message: listError, shown: listErrorShown ?? undefined })} onDismiss={() => setListError(null)} />}

      {/* Content */}
      {view === 'library' && (
        <ListLibrary
          definitions={listDefinitions}
          activeListId={activeListId}
          executing={listExecuting}
          hasData={hasData}
          onExecute={handleExecuteList}
          onCreateNew={handleCreateNew}
          onEdit={handleEdit}
          onDuplicate={handleDuplicate}
          onDelete={handleDelete}
          onWorkbook={lists => downloadListWorkbook(lists, modelProviderPairs, modelUnits, t('lists.library.modelChanged'))}
          onExport={handleExportDefinition}
        />
      )}

      {view === 'builder' && hasData && (
        <ListBuilder
          providers={allProviders}
          stores={allStores}
          modelIds={listModelIds}
          initial={editingList}
          onSave={handleSaveList}
          onCancel={() => setView('library')}
          onExecute={handleExecuteList}
        />
      )}

      {view === 'results' && listResult && (
        <ListResultsTable
          result={listResult}
          listName={listRunDefinition(listResult)?.name}
          grouping={listResultGrouping(listResult)}
          onGroupingChange={handleGroupingFromTable}
          modelUnits={modelUnits}
        />
      )}

      <HiddenFileInput
        ref={importInputRef}
        accept=".json"
        onChange={handleImport}
      />
    </div>
  );
}
