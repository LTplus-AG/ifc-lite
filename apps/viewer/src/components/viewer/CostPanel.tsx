/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CostPanel — IFC 5D cost inspector & estimate starter (#4858, parent #4322).
 *
 * Consumes the merged read model (`packages/parser/src/cost-evaluator.ts`)
 * and its SDK/viewer surface (`apps/viewer/src/sdk/adapters/cost-adapter.ts`)
 * exactly as scripting's `bim.cost` does. When a model has no cost data yet,
 * renders a full-width empty state matching the 4D schedule pattern (create
 * estimate first, import CSV second), writing real IFC4/IFC4X3 cost entities
 * through `createCostStoreBackend` with one-step undo and STEP export.
 *
 * Selection is federation-safe: a clicked item resolves its assigned targets
 * via `getAssignedTargets` and translates them through `FederationRegistry`
 * (`selectCostTargets`).
 */

import '@/i18n/catalogues/cost-estimate.register';
import { Calculator, Coins, Download, Upload } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { PanelHeader } from '@/components/ui/panel-header';
import { useTranslation } from '@/i18n/useTranslation';
import { buildCostCsvReport } from '@/lib/analysis/export-csv';
import { getAssignedTargets, type EntityRefLike } from '@/lib/cost/cost-tree';
import { selectCostTargets } from '@/lib/cost/select-targets';
import { collectCostElementGroups } from '@/lib/cost/cost-estimate-generator';
import { checkCostAuthoringEligibility } from '@/lib/cost/cost-estimate-writer';
import { costAuthoringBlockMessage } from './cost/cost-authoring-ui';
import { downloadFile } from '@/lib/export/download';
import { trackExportCompleted } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { hasUnboundedStreamingModel, isUnboundedStreamingStore } from '@/store/unboundedStreaming';
import { getAllModelEntries, getModelForRef } from '@/sdk/adapters/model-compat';
import { normalizeMutationModelId } from '@/sdk/adapters/mutation-view';
import { useAssistantAction } from './assistant/AssistantAction';
import { CostCsvImportDialog } from './cost/CostCsvImportDialog';
import { CostDetail } from './cost/CostDetail';
import { CostEmptyState } from './cost/CostEmptyState';
import { CostTreeView } from './cost/CostTreeView';
import { CreateCostEstimateDialog } from './cost/CreateCostEstimateDialog';
import { useCostBackend } from './cost/useCostBackend';
import { useCostModels } from './cost/useCostModels';

export interface CostPanelProps {
  onClose?: () => void;
}

export function CostPanel({ onClose }: CostPanelProps) {
  const { t } = useTranslation();
  const assistantAction = useAssistantAction();
  const entries = useCostModels();
  const backend = useCostBackend();

  const models = useViewerStore(s => s.models);
  const ifcDataStore = useViewerStore(s => s.ifcDataStore);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const loading = useViewerStore(s => s.loading);
  const editEnabled = useViewerStore(s => s.editEnabled);
  const canCollabEdit = useViewerStore(s => s.canCollabEdit);
  const serverPropertiesRuns = useViewerStore(s => s.serverPropertiesRuns);
  const mutationViews = useViewerStore(s => s.mutationViews);
  const mutationVersion = useViewerStore(s => s.mutationVersion);

  const [selectedRef, setSelectedRef] = useState<EntityRefLike | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const hasModel = models.size > 0 || !!ifcDataStore;
  const targetModelId = activeModelId ?? getAllModelEntries({ models, ifcDataStore })[0]?.[0] ?? null;
  const targetModel = targetModelId ? getModelForRef({ models, ifcDataStore }, targetModelId) : undefined;
  const streamed = isUnboundedStreamingStore(targetModel?.ifcDataStore) || hasUnboundedStreamingModel(models);

  const hasAnyCostData = entries.some(entry => entry.graph?.HasCostData === true);
  const allUnavailable = entries.length > 0 && entries.every(entry => entry.graph === null);

  const eligibility = useMemo(
    () => checkCostAuthoringEligibility(
      { editEnabled, canCollabEdit, models, ifcDataStore, serverPropertiesRuns, mutationViews },
      targetModelId,
    ),
    [editEnabled, canCollabEdit, models, ifcDataStore, serverPropertiesRuns, mutationViews, targetModelId],
  );

  const hasElementsToGroup = useMemo(() => {
    if (hasAnyCostData || !eligibility.eligible || !targetModel?.ifcDataStore) return true;
    const normalizedId = normalizeMutationModelId({ models }, eligibility.modelId);
    const view = mutationViews.get(normalizedId);
    return collectCostElementGroups(targetModel.ifcDataStore, view, 'class').groups.length > 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutationVersion invalidates in-place edits in mutationViews
  }, [hasAnyCostData, eligibility, targetModel?.ifcDataStore, models, mutationViews, mutationVersion]);

  const blockedMessage = useMemo(() => {
    if (!hasModel || streamed || allUnavailable) return undefined;
    if (!eligibility.eligible) {
      return eligibility.reason.kind === 'no-model' ? undefined : costAuthoringBlockMessage(eligibility, t);
    }
    if (!hasElementsToGroup) return t('costEstimate.empty.blockedNoElements');
    return undefined;
  }, [hasModel, streamed, allUnavailable, eligibility, hasElementsToGroup, t]);

  const canCreate = eligibility.eligible && hasElementsToGroup;
  const canImport = eligibility.eligible;

  const handleExport = useCallback(() => {
    try {
      const report = buildCostCsvReport(entries, backend.evaluateItem);
      if (!report) return;
      downloadFile(report.content, report.filename, 'text/csv;charset=utf-8');
      trackExportCompleted({ format: 'csv', surface: 'cost_panel', row_count: report.rows });
      setExportError(null);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
    }
  }, [entries, backend]);

  const handleSelectItem = useCallback((modelId: string, ref: EntityRefLike) => {
    setSelectedRef(ref);
    const entry = entries.find(e => e.modelId === modelId);
    if (entry?.graph) {
      const targets = getAssignedTargets(entry.graph, ref);
      if (targets.length > 0) selectCostTargets(targets, { frame: false });
    }
  }, [entries]);

  const handleSelectTargets = useCallback((refs: EntityRefLike[]) => {
    selectCostTargets(refs, { frame: true });
  }, []);

  const handleCreatedOrImported = useCallback((modelId: string, firstItemExpressId?: number) => {
    if (firstItemExpressId !== undefined) {
      setSelectedRef({ modelId, expressId: firstItemExpressId });
    }
  }, []);

  const selectedEntry = selectedRef ? entries.find(e => e.modelId === selectedRef.modelId) : undefined;

  return (
    <div className="flex h-full flex-col">
      <PanelHeader
        icon={<Coins />}
        title={t('costPanel.title')}
        actions={[
          {
            id: 'cost-create',
            label: t('costEstimate.actions.create'),
            icon: <Calculator className="h-4 w-4" />,
            onSelect: () => setCreateOpen(true),
            disabled: !canCreate,
          },
          {
            id: 'cost-import',
            label: t('costEstimate.actions.importCsv'),
            icon: <Upload className="h-4 w-4" />,
            onSelect: () => setImportOpen(true),
            disabled: !canImport,
          },
          {
            id: 'cost-export',
            label: t('costPanel.exportCsv'),
            icon: <Download className="h-4 w-4" />,
            onSelect: handleExport,
            disabled: !entries.some(entry => (entry.graph?.CostItems.length ?? 0) > 0),
          },
          assistantAction,
        ]}
        onClose={onClose}
      />

      {exportError && <div role="alert" className="px-3 py-1 text-xs text-destructive">{exportError}</div>}

      <CreateCostEstimateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        defaultModelId={targetModelId ?? undefined}
        onCreated={handleCreatedOrImported}
      />
      <CostCsvImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        defaultModelId={targetModelId ?? undefined}
        onImported={handleCreatedOrImported}
      />

      {!hasAnyCostData ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <CostEmptyState
            loading={loading}
            hasModel={hasModel}
            streamed={streamed}
            unavailable={allUnavailable}
            canCreate={canCreate}
            canImport={canImport}
            blockedMessage={blockedMessage}
            onCreate={() => setCreateOpen(true)}
            onImport={() => setImportOpen(true)}
          />
        </div>
      ) : (
        <div className="@container flex flex-1 min-h-0 flex-col overflow-hidden @md:flex-row">
          <div className="max-h-1/2 overflow-y-auto border-b border-border @md:max-h-none @md:w-1/2 @md:border-b-0 @md:border-r">
            <CostTreeView entries={entries} selectedRef={selectedRef} onSelectItem={handleSelectItem} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto @md:w-1/2">
            {selectedRef && selectedEntry?.graph ? (
              <CostDetail
                graph={selectedEntry.graph}
                itemRef={selectedRef}
                backend={backend}
                onSelectTargets={handleSelectTargets}
              />
            ) : (
              <div className="p-3 text-xs text-muted-foreground">{t('costPanel.selectPrompt')}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
