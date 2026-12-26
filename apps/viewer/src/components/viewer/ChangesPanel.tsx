/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useState } from 'react';
import { Bot, Focus, History, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PanelHeader } from '@/components/ui/panel-header';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { isFeatureEnabled } from '@/lib/features';
import { mutationDenialKey } from '@/store/mutation-permission';
import { selectChangedEntity } from '@/lib/changes/select-changed-entity';
import { useModelChangeReceipts } from '@/lib/actions/receipts';
import { agentChangeLabelFor, useAgentChangeLabels } from '@/lib/changes/agent-change-labels';
import { ReceiptList } from './actions/ReceiptList';
import { inverseMutationTargets, pruneInverseMutationTargets } from '@/store/slices/mutation-inverse-registry';
import { changeOperations, type ChangeOperation } from '@/lib/changes/change-operations';
import { revertChangeOperation, type RevertRefusal } from '@/lib/changes/revert-change-operation';
import { ExportChangesButton } from './ExportChangesButton';
import { ExportDialog } from './ExportDialog';
import { useAssistantAction } from './assistant/AssistantAction';
import { useChangedModels } from '@/hooks/useUnexportedChanges';
import { totalChangeCount } from '@/lib/export/model-changes';

function refusalKey(reason: RevertRefusal): TranslationKey {
  switch (reason) {
    case 'workflow-running':
    case 'layer-publishing':
    case 'switched-off':
    case 'properties-loading':
    case 'properties-failed':
    case 'id-space-exhausted':
    case 'unbounded-read-only': return mutationDenialKey(reason);
    case 'stale': return 'changesPanel.revertStale';
    case 'edit-mode':
    case 'collab-role':
    case 'model-unavailable': return 'changesPanel.revertPermission';
    case 'newer-conflict': return 'changesPanel.revertUnavailable';
    case 'shared-room': return 'changesPanel.revertSharedRoom';
    case 'missing-view':
    case 'unsupported': return 'changesPanel.revertUnsupported';
  }
}

/** Active undo operations, one federated batch per row, with per-entity Jump. */
export function ChangesPanel({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const assistantAction = useAssistantAction();
  const undoStacks = useViewerStore(state => state.undoStacks);
  const mutationBatchTags = useViewerStore(state => state.mutationBatchTags);
  const mutationVersion = useViewerStore(state => state.mutationVersion);
  const models = useViewerStore(state => state.models);
  const activeModelId = useViewerStore(state => state.activeModelId);
  const hasExportableChanges = totalChangeCount(useChangedModels()) > 0;
  const deltaLabel = models.get(activeModelId ?? '')?.schemaVersion === 'IFC5'
    ? t('exportDialog.changesOnlyLabel.ifc5') : t('exportDialog.changesOnlyLabel.default');
  const [error, setError] = useState<TranslationKey | null>(null);
  const rows = useMemo(() => {
    pruneInverseMutationTargets(useViewerStore);
    return changeOperations(undoStacks, mutationBatchTags, inverseMutationTargets(useViewerStore));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the inverse targets are read from the live store, and an edit can change them without replacing the undo stacks
  }, [undoStacks, mutationBatchTags, mutationVersion]);

  const receipts = useModelChangeReceipts(state => state.entries);
  const agentLabels = useAgentChangeLabels(state => state.byBatch);
  const reviewedTitle = (operation: ChangeOperation) =>
    receipts.find(receipt => receipt.batches.some(batch => operation.id === `batch:${batch.batchId}`))?.title;
  const revert = (operation: ChangeOperation) => {
    const result = revertChangeOperation(useViewerStore, operation);
    setError(result.ok ? null : refusalKey(result.reason));
  };

  return <div className="flex h-full min-h-0 flex-col" aria-label={t('changesPanel.title')}>
    <PanelHeader
      icon={<History />}
      title={t('changesPanel.title')}
      meta={<span className="text-xs text-muted-foreground">
        <span aria-hidden="true">({rows.length})</span>
        <span className="sr-only">{t('changesPanel.rowCount', { count: rows.length })}</span>
      </span>}
      actions={[assistantAction]}
      onClose={onClose}
      closeLabel={t('changesPanel.close')}
    />
    {error && <p role="alert" className="px-3 pt-2 text-xs text-destructive">{t(error)}</p>}
    {/* The list scrolls on its own; in a panel too low for it, list and receipts scroll together (#14517). */}
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="min-h-24 flex-1 overflow-y-auto">
        {rows.length === 0
          ? <p className="p-3 text-xs text-muted-foreground">{t('changesPanel.empty')}</p>
          : <ol className="divide-y">{rows.map(operation => {
            const agent = agentChangeLabelFor(agentLabels, operation.id);
            return <li key={operation.id} className="space-y-2 p-3" data-change-author={agent ? 'agent' : undefined}>
            <div className="flex items-center gap-2">
              {agent && <Bot className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
              <span className="min-w-0 flex-1 truncate text-xs font-medium">
                {agent ? t('changesPanel.byAgent', { field: agent })
                  : reviewedTitle(operation) ?? operation.modelIds.map(id => models.get(id)?.name ?? id).join(', ')}
              </span>
              <span className="text-2xs text-muted-foreground">{t('changesPanel.rowCount', { count: operation.mutations.length })}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => revert(operation)}>
                <RotateCcw className="h-3 w-3" aria-hidden="true" />{t('changesPanel.revert')}
              </Button>
            </div>
            {operation.entities.length === 0 && <p className="text-xs text-muted-foreground">{
              operation.mutations.every(mutation => mutation.attributeName?.startsWith('georef.'))
                ? t('changesPanel.georeference') : t('changesPanel.modelMetadata')
            }</p>}
            <ul className="space-y-1">{operation.entities.map(({ modelId, entityId }) => {
              const model = models.get(modelId);
              const type = model?.ifcDataStore?.entities.getTypeName(entityId) ?? 'IFC';
              const entity = t('changesPanel.entity', { type, id: entityId });
              const name = model?.ifcDataStore?.entities.getName(entityId);
              return <li key={`${modelId}:${entityId}`}>
                <PlainButton row className="flex items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-accent"
                  aria-label={t('changesPanel.jump', { entity, model: model?.name ?? modelId })}
                  onClick={() => selectChangedEntity(modelId, entityId)}>
                  <Focus className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{entity}{name ? ` — ${name}` : ''}</span>
                </PlainButton>
              </li>;
            })}</ul>
          </li>;
          })}</ol>}
      </div>
      <div className="shrink-0"><ReceiptList /></div>
    </div>
    {isFeatureEnabled('export.files') && <div className="flex flex-wrap gap-2 border-t p-3">
      <ExportChangesButton surface="changes_panel" trigger={<Button type="button" size="sm" disabled={!hasExportableChanges}>{t('exportChangesButton.buttonLabel')}</Button>} />
      <ExportDialog surface="changes_panel" initialChangesOnly trigger={<Button type="button" variant="outline" size="sm" disabled={rows.length === 0}>{deltaLabel}</Button>} />
    </div>}
  </div>;
}
