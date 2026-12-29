/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useBulkExecutionScroll } from './useBulkExecutionScroll';
import { useDialogOperation } from './authoring-operation';
import { bulkDraftKey, useBulkCompletedDraft, useBulkTargetSource } from './useBulkDraft';
import { useToolDialog, type ToolDialogProps } from './useToolDialog';

/**
 * Bulk Property Editor - Query builder UI for mass property updates
 * Full integration with BulkQueryEngine
 */

import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { Filter, Tag } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Separator } from '@/components/ui/separator';
import { useViewerStore } from '@/store';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { PropertyValueType, yieldForPaint } from '@ifc-lite/data';
import {
  type BulkAction,
  type BulkQueryPreview,
  type BulkQueryResult,
} from '@ifc-lite/mutations';
import { useTranslation } from '@/i18n';
import type { FilterGroupEditorState } from './FilterGroupEditor';
import { BulkTargetSection } from './BulkTargetSection';
import { BulkEditorFooter } from './BulkEditorFooter';
import { BulkPreviewAlert } from './BulkPreviewAlert';
import { emptyFilterGroup } from '@ifc-lite/rules';
import { resolveBulkQueryIds, useBulkQueryTargets } from './useBulkQueryTargets';

import { parseBulkSetAttributeValue, parseBulkSetPropertyValue, type BulkParseResult } from './bulk-property-value';
import { BulkExecutionResult, type BulkRuntimeFailure } from './BulkExecutionResult';
import { BulkExecutionProgress } from './BulkExecutionProgress';
import { BulkActionConfig } from './bulk-property-editor-action-config';
import { useBulkTargets } from './useBulkTargets';
import { useBulkEditorEngines } from './useBulkEditorEngines';
import { startBulkOperationActivity } from './bulk-operation-activity';
import { runBulkTargetBatches } from './bulk-target-run';
import { useBulkPropertySuggestions } from './useBulkPropertySuggestions';
import { bulkActionToModelChanges } from '@/lib/actions/bulk-changes';
import type { ChangeConversion } from '@/lib/actions/change-conversion';
import { ChangeReviewDialog } from './actions/ChangeReviewDialog';

export { parseBulkSetPropertyValue } from './bulk-property-value';

type ActionType = 'SET_PROPERTY' | 'DELETE_PROPERTY' | 'SET_ATTRIBUTE';

export function BulkPropertyEditor(props: ToolDialogProps) {
  const { t } = useTranslation();
  const models = useViewerStore(s => s.models);

  const { trigger } = props;
  const [open, setOpen] = useToolDialog(props);
  const [targetSource, setTargetSource] = useBulkTargetSource(open);
  const targetGroups = useBulkTargets(open, targetSource, models);
  // Resolved at render so a locale switch (stable `t`, new string) invalidates the model memos.
  const {
    modelList, selectedModelId, setSelectedModelId, selectedModel, queryEngine, targetEngines, captureTargets,
  } = useBulkEditorEngines(open, targetSource, targetGroups, models, t('bulkPropertyEditor.currentModel'));
  // The engine writes directly to a mutation view, so its live callback and the Execute affordance
  // both consult the same viewer permission policy. Read reactively: a transient gate (a layer
  // publish, #12340) clears without another change to the model.
  const editDenialReason = useMutationDenialReason(targetSource === 'query' ? [selectedModelId] : [...targetGroups.keys()], 'data');
  const canEditInSession = editDenialReason === null;

  const [queryFilterState, setQueryFilterState] = useState<FilterGroupEditorState>({
    groups: [emptyFilterGroup()], activeGroup: 0,
  });
  const queryGroups = queryFilterState.groups;

  // Action configuration
  const [actionType, setActionType] = useState<ActionType>('SET_PROPERTY');
  const [targetPset, setTargetPset] = useState('');
  const [targetProp, setTargetProp] = useState('');
  const [targetValue, setTargetValue] = useState('');
  const [valueType, setValueType] = useState<PropertyValueType>(PropertyValueType.String);

  // Execution state
  const [isExecuting, setIsExecuting] = useState(false);
  const [executeProgress, setExecuteProgress] = useState<{ done: number; total: number } | null>(null);
  const executeCancelRef = useRef(false);
  const executeAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => { executeCancelRef.current = true; executeAbortRef.current?.abort(); }, []);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [previewResult, setPreviewResult] = useState<BulkQueryPreview | null>(null);
  const [executeResult, setExecuteResult] = useState<BulkQueryResult | null>(null);
  const [validationFailure, setValidationFailure] = useState<Extract<BulkParseResult, { ok: false }> | null>(null);
  const [runtimeFailures, setRuntimeFailures] = useState<BulkRuntimeFailure[]>([]);
  useBulkExecutionScroll(scrollAreaRef, executeResult, executeProgress);

  const isCurrent = useDialogOperation(open, targetSource === 'query' ? `query:${selectedModelId}` : targetSource);
  if (useChanged([isCurrent])) {
    setIsExecuting(false);
    setExecuteProgress(null);
    setExecuteResult(null);
    setRuntimeFailures([]);
  }
  useEffect(() => () => { executeAbortRef.current?.abort(); executeAbortRef.current = null; }, [isCurrent]);

  const { ids: queryIds, computing: isComputing, error: queryError } = useBulkQueryTargets(
    open && targetSource === 'query', isExecuting, selectedModelId, queryGroups,
  );
  const { psetOptions, propOptions } = useBulkPropertySuggestions(targetSource, selectedModel, queryIds, targetPset);

  const liveMatchCount = targetSource === 'query' ? queryIds.length
    : [...targetGroups.values()].reduce((count, ids) => count + ids.length, 0);
  const targetsReady = targetSource === 'query' ? !!queryEngine && !isComputing && !queryError : targetEngines.size === targetGroups.size;


  // Build action for the query engine; returns a failure (parseBulkSetPropertyValue)
  // instead of a fabricated-value action — callers must refuse the whole operation.
  const buildAction = useCallback((): { ok: true; action: BulkAction } | Extract<BulkParseResult, { ok: false }> => {
    let action: BulkAction;
    if (actionType === 'SET_PROPERTY') {
      const parsed = parseBulkSetPropertyValue(targetValue, valueType, t);
      if (!parsed.ok) return parsed;
      action = { type: 'SET_PROPERTY', psetName: targetPset, propName: targetProp, value: parsed.value, valueType };
    } else if (actionType === 'DELETE_PROPERTY') {
      action = { type: 'DELETE_PROPERTY', psetName: targetPset, propName: targetProp };
    } else {
      const parsed = parseBulkSetAttributeValue(targetValue, t);
      if (!parsed.ok) return parsed;
      action = { type: 'SET_ATTRIBUTE', attribute: targetProp, value: parsed.value };
    }
    return { ok: true, action };
  }, [actionType, targetPset, targetProp, targetValue, valueType, t]);

  const draftKey = useMemo(() => bulkDraftKey(targetSource, selectedModelId, queryGroups, targetGroups, buildAction()),
    [targetSource, selectedModelId, queryGroups, targetGroups, buildAction]);
  const { executeDirty, completeDraft, resetDraft } = useBulkCompletedDraft(draftKey);
  const reviewCurrent = useDialogOperation(open, draftKey);

  // Preview query
  const handlePreview = useCallback(() => {
    if (!isCurrent() || !targetsReady) return;

    setPreviewResult(null);
    setExecuteResult(null);
    setValidationFailure(null);
    setRuntimeFailures([]);

    const built = buildAction();
    // Refuse rather than build around a fabricated value; same Alert Execute uses.
    if (!built.ok) {
      setValidationFailure(built);
      setRuntimeFailures([]);
      return setExecuteResult({ mutations: [], affectedEntityCount: 0, success: false });
    }

    try {
      const result = { matchedEntityIds: targetSource === 'query' ? queryIds : [], matchedCount: liveMatchCount, estimatedMutations: liveMatchCount };
      setPreviewResult(result);
    } catch (error) {
      console.error('Preview failed:', error);
      setPreviewResult({ matchedEntityIds: [], matchedCount: 0, estimatedMutations: 0 });
    }
  }, [isCurrent, targetsReady, targetSource, liveMatchCount, queryIds, buildAction]);

  const handleExecute = useCallback(async () => {
    if (!isCurrent() || !targetsReady || liveMatchCount === 0 || !canEditInSession || executeAbortRef.current) return;

    const built = buildAction();
    // Refuse before touching a single entity — one bad value must not half-apply across the selection.
    if (!built.ok) {
      setValidationFailure(built);
      setRuntimeFailures([]);
      return setExecuteResult({ mutations: [], affectedEntityCount: 0, success: false });
    }
    const action = built.action;

    setIsExecuting(true);
    setExecuteResult(null);
    setValidationFailure(null);
    setRuntimeFailures([]);
    setExecuteProgress({ done: 0, total: 0 });
    executeCancelRef.current = false;
    const controller = new AbortController();
    executeAbortRef.current = controller;
    const ownsOperation = () => isCurrent() && executeAbortRef.current === controller;
    const runTargets = captureTargets();
    const acceptsResults = () => ownsOperation() && runTargets.isCurrent();
    const activity = startBulkOperationActivity(controller, executeAbortRef, executeCancelRef, t);

    await yieldForPaint();

    try {
      const ids = targetSource === 'query'
        ? await resolveBulkQueryIds(useViewerStore.getState(), selectedModelId, queryGroups, controller.signal)
        : null;
      if (!acceptsResults()) { controller.abort(); throw new DOMException('Authoring operation retired', 'AbortError'); }
      const targets = ids
        ? ids.map((id) => ({ modelId: selectedModelId, id }))
        : [...targetGroups].flatMap(([modelId, group]) => group.map((id) => ({ modelId, id })));
      const total = targets.length;
      setExecuteProgress({ done: 0, total });

      const { result, failures } = await runBulkTargetBatches({
        targets,
        action,
        getEngine: id => acceptsResults() ? runTargets.getEngine(id) : undefined,
        isCancelled: () => !acceptsResults() || controller.signal.aborted || executeCancelRef.current,
        onProgress: (done, count) => { if (!acceptsResults()) return; activity.progress(done, count); if (acceptsResults()) setExecuteProgress({ done, total: count }); },
        modelUnavailable: (modelId) => t('bulkPropertyEditor.modelUnavailable', { modelId }),
        entityError: (id, detail) => t('bulkPropertyEditor.entityError', {
          id, detail: detail ?? t('bulkPropertyEditor.unknownError'),
        }),
      });
      activity.finish(result, failures);
      if (!acceptsResults()) return;
      setExecuteResult(result);
      setRuntimeFailures(failures);
      if (result.success) completeDraft(draftKey, runTargets);
    } catch (error) {
      activity.fail(error);
      if (!acceptsResults()) return;
      if (controller.signal.aborted) {
        setExecuteResult({ mutations: [], affectedEntityCount: 0, success: false });
        setRuntimeFailures([{ kind: 'cancelled', done: 0, total: 0 }]);
        return;
      }
      console.error('Execute failed:', error);
      setExecuteResult({
        mutations: [],
        affectedEntityCount: 0,
        success: false,
        errors: [error instanceof Error ? error.message : t('bulkPropertyEditor.unknownError')],
      });
      setValidationFailure(null);
      setRuntimeFailures([{ kind: 'execute', detail: error instanceof Error ? error.message : undefined }]);
    } finally {
      if (ownsOperation()) {
        executeAbortRef.current = null; setIsExecuting(false); setExecuteProgress(null);
      }
    }
  }, [targetGroups, targetSource, targetsReady,
    liveMatchCount, canEditInSession, queryGroups, buildAction, selectedModelId, t, isCurrent, captureTargets, draftKey, completeDraft]);

  // Review as changes (P15): the same targets and action as a checked batch with current values expected.
  const [review, setReview] = useState<ChangeConversion | null>(null);
  const handleReview = useCallback(async () => {
    if (!isCurrent() || !targetsReady || executeAbortRef.current) return;
    const built = buildAction();
    if (!built.ok) { setValidationFailure(built); return setExecuteResult({ mutations: [], affectedEntityCount: 0, success: false }); }
    const controller = new AbortController(); executeAbortRef.current = controller;
    const ownsOperation = () => isCurrent() && executeAbortRef.current === controller;
    const runTargets = captureTargets();
    const acceptsResults = () => ownsOperation() && reviewCurrent() && runTargets.isCurrent() && !controller.signal.aborted;
    try {
      const ids = targetSource === 'query' ? await resolveBulkQueryIds(useViewerStore.getState(), selectedModelId, queryGroups, controller.signal) : null;
      if (!acceptsResults()) return;
      const targets = ids ? ids.map((expressId) => ({ modelId: selectedModelId, expressId }))
        : [...targetGroups].flatMap(([modelId, group]) => group.map((expressId) => ({ modelId, expressId })));
      const field = actionType === 'SET_ATTRIBUTE' ? targetProp : `${targetPset}.${targetProp}`;
      setReview(bulkActionToModelChanges(useViewerStore.getState(), targets, built.action, t('tableChanges.bulkTitle', { field })));
    } catch (error) {
      if (!acceptsResults()) return;
      console.error('[bulk-edit] review targets failed', error);
      setRuntimeFailures([{ kind: 'execute', detail: error instanceof Error ? error.message : undefined }]);
    } finally { if (ownsOperation()) executeAbortRef.current = null; }
  }, [buildAction, targetSource, selectedModelId, queryGroups, targetGroups, actionType, targetPset, targetProp, t,
    isCurrent, targetsReady, captureTargets, reviewCurrent]);

  // Reset form
  const handleReset = useCallback(() => {
    setQueryFilterState({ groups: [emptyFilterGroup()], activeGroup: 0 });
    setTargetPset('');
    setTargetProp('');
    setTargetValue('');
    setPreviewResult(null);
    setExecuteResult(null);
    setValidationFailure(null);
    setRuntimeFailures([]);
    resetDraft();
  }, [resetDraft]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {(props.open === undefined || trigger) && <DialogTrigger asChild>
        {trigger || (
          <Button variant="outline" size="sm">
            <Filter className="h-4 w-4 mr-2" />
            {t('bulkPropertyEditor.trigger')}
          </Button>
        )}
      </DialogTrigger>}
      <DialogContent onCloseAutoFocus={props.onCloseAutoFocus} className="sm:max-w-2xl max-h-[85vh] flex flex-col p-0 gap-0">
        <DialogHeader className="px-6 pt-6 pb-4 shrink-0 border-b">
          <DialogTitle className="flex items-center gap-2">
            <Filter className="h-5 w-5" />
            {t('bulkPropertyEditor.title')}
          </DialogTitle>
          <DialogDescription>
            {t('bulkPropertyEditor.description')}
          </DialogDescription>
        </DialogHeader>

        <div ref={scrollAreaRef} className="flex-1 overflow-y-auto px-6 py-4">
        <div className="space-y-6">
          <BulkTargetSection
            targetSource={targetSource}
            onTargetSourceChange={setTargetSource}
            selectedModelId={selectedModelId}
            onSelectedModelChange={setSelectedModelId}
            modelList={modelList}
            liveMatchCount={liveMatchCount}
            isComputing={isComputing}
            queryError={queryError}
            isExecuting={isExecuting}
            queryFilterState={queryFilterState}
            onQueryFilterChange={setQueryFilterState}
            schemaVersion={selectedModel?.ifcDataStore?.schemaVersion}
          />


          <Separator />

          {/* Action Configuration */}
          <div className="space-y-4">
            <Label className="text-sm font-medium flex items-center gap-2">
              <Tag className="h-4 w-4" />
              {t('bulkPropertyEditor.action')}
            </Label>

            <BulkActionConfig
              onTargetSourceChange={setTargetSource}
              actionType={actionType}
              onActionTypeChange={setActionType}
              targetPset={targetPset}
              onTargetPsetChange={setTargetPset}
              targetProp={targetProp}
              onTargetPropChange={setTargetProp}
              targetValue={targetValue}
              onTargetValueChange={setTargetValue}
              valueType={valueType}
              onValueTypeChange={setValueType}
              psetOptions={psetOptions}
              propOptions={propOptions}
            />
          </div>

          {/* Preview Result */}
          {previewResult && <BulkPreviewAlert preview={previewResult} />}

          {/* Execute Progress */}
          {isExecuting && executeProgress && <BulkExecutionProgress {...executeProgress} />}

          {/* Execute Result */}
          {executeResult && <BulkExecutionResult
            result={executeResult}
            validationFailure={validationFailure}
            runtimeFailures={runtimeFailures}
          />}
        </div>
        </div>

        <BulkEditorFooter
          editDenialReason={editDenialReason}
          isExecuting={isExecuting}
          targetsReady={targetsReady}
          actionReady={liveMatchCount > 0 && !!targetProp && (actionType === 'SET_ATTRIBUTE' || !!targetPset)}
          executeDirty={executeDirty}
          liveMatchCount={liveMatchCount}
          onCancel={() => { executeCancelRef.current = true; executeAbortRef.current?.abort(); }}
          onReset={handleReset}
          onPreview={handlePreview}
          onReview={() => void handleReview()}
          onExecute={() => void handleExecute()}
        />
        <ChangeReviewDialog conversion={review} origin="bulk-editor" onClose={() => setReview(null)} />
      </DialogContent>
    </Dialog>
  );
}
