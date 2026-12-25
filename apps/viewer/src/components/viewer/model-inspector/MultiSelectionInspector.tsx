/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { editRefusalError } from '@/lib/edit-refusals';
import { useViewerStore } from '@/store';
import { createDataMutationBatch } from '@/store/slices/mutation-data-batch';
import { useTranslation } from '@/i18n';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { mutationDenial } from '@/store/mutation-permission';
import { effectiveTreeEntityName } from '../hierarchy/effectiveTypeEntities';
import { effectiveListTypeName } from '@/lib/lists/effective-provider-entities';
import { entityName } from '@/lib/commands/modeling/authored-kinds';
import { Button } from '@/components/ui/button';
import { CommitField } from './InspectorControls';
import { runInspectorEdit } from './inspector-edits';

/** #9389: show the whole selection; a shared Name edit is one transaction. */
export function MultiSelectionInspector({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const state = useViewerStore();
  const selection = [...state.selectedEntityIds].map(globalId => ({ globalId, ...resolveEntityRef(globalId) }));
  const items = selection.flatMap(ref => {
    const { globalId } = ref;
    const store = state.models.get(ref.modelId)?.ifcDataStore;
    const view = state.mutationViews.get(ref.modelId);
    if (!store || view?.isDeleted(ref.expressId)) return [];
    return [{
      ...ref, globalId,
      name: entityName({ dataStore: store, view }, ref.expressId),
      label: effectiveTreeEntityName(store, view, ref.expressId),
      type: effectiveListTypeName(store, view, ref.expressId),
    }];
  });
  const itemsById = new Map(items.map(item => [item.globalId, item]));
  const common = items.every(item => item.name === items[0]?.name) ? items[0]?.name ?? '' : '';
  const multipleModels = new Set(selection.map(ref => ref.modelId)).size > 1;
  // Missing data is a refusal, never permission to edit a readable subset.
  const refusedSelection = multipleModels || items.length !== selection.length;
  const denied = refusedSelection || items.length === 0 || items.some(item => mutationDenial(state, item.modelId) !== null);
  return <div data-multi-selection-inspector className="flex h-full min-h-0 flex-col">
    <div className="flex items-center gap-2 border-b border-border p-3">
      <h2 className="flex-1 text-xs font-medium">{t('modelInspector.multiple', { count: selection.length })}</h2>
      {onClose && <Button size="sm" variant="ghost" onClick={onClose}>{t('modelInspector.close')}</Button>}
    </div>
    <div className="space-y-2 border-b border-border p-3">
      <CommitField value={common} ariaLabel={t('modelInspector.name.label')} readOnly={denied}
        onCommit={name => !denied && runInspectorEdit(items[0].modelId, tx => {
          const batch = createDataMutationBatch(() => tx.store, items[0].modelId);
          try {
            for (const item of items) {
              if (!batch.setAttribute(item.expressId, 'Name', name, item.name)) throw editRefusalError('editRefusal.rename', { id: String(item.expressId) });
            }
            batch.commit(tx.batchId);
          } catch (error) {
            batch.commit(tx.batchId, { mirror: false });
            throw error;
          }
          return [];
        })} />
      {refusedSelection && <output className="block text-xs text-foreground">{t('modelInspector.multipleModels')}</output>}
      <Button size="sm" variant="outline" onClick={() => state.showWorkspacePanel('properties')}>{t('common.properties')}</Button>
    </div>
    <ul className="min-h-0 flex-1 overflow-y-auto p-2">
      {selection.map(ref => {
        const item = itemsById.get(ref.globalId);
        return <li key={ref.globalId}>
          {item ? <Button size="sm" variant="ghost" className="h-auto w-full justify-start whitespace-normal text-left"
            onClick={() => state.setSelectedEntityId(item.globalId)}>
            {item.label} · {item.type} #{item.expressId}
          </Button> : <span className="block px-3 py-2 text-xs text-foreground">
            {t('modelInspector.unavailable')} #{ref.expressId}
          </span>}
        </li>;
      })}
    </ul>
  </div>;
}
