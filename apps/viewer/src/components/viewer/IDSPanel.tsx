/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDSPanel - IDS (Information Delivery Specification) validation panel
 *
 * Provides:
 * - Load IDS files
 * - Run validation against loaded models
 * - View validation results with pass/fail status
 * - Filter by specification, status
 * - Click to select entities in 3D view
 * - Isolate failed/passed entities
 * - Multi-language support (EN/DE/FR)
 */

import React, { useCallback, useState, useMemo, useRef, useEffect } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { FileText, Trash2, Upload } from 'lucide-react';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { useIDS } from '@/hooks/useIDS';
import { resolveValidationTarget, shownIdsError } from '@/hooks/ids/resolveValidationTarget';
import { useViewerStore } from '@/store';
import { endIdsRowFocusPresentation } from '@/lib/ids/visibility-ownership';
import { IDSCorrectionDialog, getCorrectableRequirements } from './IDSCorrectionDialog';
import { IDSTargetFilter } from './IDSTargetFilter';
import { useTranslation } from '@/i18n';
import { IDSPanelResults } from './IDSPanelResults';
import { IDSPanelStates, idsProgressState } from './IDSPanelStates';
import { useAssistantAction } from './assistant/AssistantAction';
import { AnalysisPanel, AnalysisPanelChrome } from './analysis/AnalysisPanel';
import { DefinitionLibraryToolbar } from './validation/DefinitionLibraryToolbar';
import { takePendingIdsFile, useValidationSourceChoice } from '@/lib/validation/validation-source-choice';

// ============================================================================
// Types
// ============================================================================

interface IDSPanelProps {
  onClose?: () => void;
  /** True when mounted inside `ValidationPanel`'s shared header (#5138):
   *  the title and close button are ValidationPanel's job then, so this
   *  hides IDSPanel's own copies of them. The load-new/clear action buttons
   *  stay — they are IDS-specific actions, not chrome. Defaults to false,
   *  so every existing standalone usage (and every IDSPanel.*.test.tsx) is
   *  unaffected. */
  embedded?: boolean;
}
// ============================================================================
// Main Panel Component
// ============================================================================

export function IDSPanel({ onClose, embedded = false }: IDSPanelProps) {
  const assistant = useAssistantAction();
  const { t, locale } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const ids = useIDS();
  const {
    // State
    document,
    report,
    loading,
    progress,
    error,
    // Actions
    loadIDSFile,
    clearIDS,
    runValidation,
    cancelValidation,
    clearValidation,
    focusEntity,
  } = ids;

  // Validation runs against one model at a time. When a federation is loaded,
  // surface which model the results reflect and let the user switch (#1591).
  const activeModelId = useViewerStore((s) => s.activeModelId);
  // Full model list for the target-model picker (federation): lets the user
  // see which model the results reflect and switch to validate another one.
  const idsModels = useViewerStore((s) => s.models);
  // Only offer models that actually carry parsed IFC data. Geometry-only,
  // mid-load or cache-restored models have no `ifcDataStore` and cannot be
  // validated — listing them would let the user pick a model whose report
  // would silently reflect a different model's data (#1702 C1).
  const idsModelList = useMemo(
    () => Array.from(idsModels.values()).filter((m) => m.ifcDataStore != null),
    [idsModels],
  );

  // Leaving the panel ends the ROW focus presentation (#2867): an isolate- or
  // ghost-mode focus would otherwise leave the model isolated on, or faded
  // around, an element whose panel is gone — the same reason `ClashPanel` has
  // an unmount cleanup. Ownership-scoped, so a presentation belonging to
  // clash, the spaces X-ray or IDS's own set-level isolate buttons is left
  // exactly as the user left it.
  useEffect(() => () => {
    endIdsRowFocusPresentation(useViewerStore.getState());
  }, []);

  // Which specification's "Correct Property" dialog is open, if any (#3929).
  const [correctionSpecId, setCorrectionSpecId] = useState<string | null>(null);
  const correctionSpecResult = report?.specificationResults.find(
    (s) => s.specification.id === correctionSpecId
  );

  // Only a scalar property requirement with an exact pset/property name is
  // correctable (#3929) — auto-correct is IDS-only (#5138: a rule-set spec
  // has no `IDSRequirement.facet` to read a pset/property name off), so this
  // is computed here, where `report` is still IDS-typed, rather than inside
  // the now-generalised `SpecificationCard`.
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const getMutationView = useViewerStore((s) => s.getMutationView);
  const correctableSpecIds = useMemo(() => {
    if (!report) return undefined;
    const mutationView = getMutationView(report.modelInfo[0].modelId);
    const out = new Set<string>();
    for (const specResult of report.specificationResults) {
      if (specResult.failedCount > 0 && getCorrectableRequirements(specResult, mutationView?.isDeleted.bind(mutationView)).length > 0) {
        out.add(specResult.specification.id);
      }
    }
    return out;
    // Deleting an entity changes isDeleted without replacing the view or the report.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, getMutationView, mutationVersion]);

  // Handle file selection
  const handleFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await loadIDSFile(file);
    }
    // Reset input for re-selection of same file
    e.target.value = '';
  }, [loadIDSFile]);

  // Opens the picker inside the user's click: Safari drops an `input.click()`
  // that runs after an await, so nothing async may come first (#8802).
  const handleLoadIdsClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  // The Data validation IDS card's "Load IDS file" picks the file itself
  // (synchronously, in its own click) and hands it here to load.
  const pendingIdsFile = useValidationSourceChoice((state) => state.pendingIdsFile);
  useEffect(() => {
    if (!pendingIdsFile) return;
    const file = takePendingIdsFile();
    if (file) void loadIDSFile(file);
  }, [pendingIdsFile, loadIDSFile]);

  // Handle entity click. The row's focus MODE (highlight / isolate / ghost) is
  // the user's persistent choice, applied by `focusEntity` — activating a row
  // used to select, colour nothing extra and frame, which in a dense model
  // left the element indistinguishable from the failures around it (#2867).
  const handleEntityClick = useCallback((modelId: string, expressId: number) => {
    focusEntity(modelId, expressId);
  }, [focusEntity]);

  const reportModelId = report?.modelInfo[0]?.modelId ?? null;
  const validating = loading && progress !== null;

  // Before the first run, default to the same parsed model as useIDS.
  // With a report, keep a different choice only while it runs (#1702).
  // A refused switch may never enter loading at all.
  const [chosenModelId, setChosenModelId] = useState<string | undefined>();
  const sourceChanged = useChanged([document, report]);
  if (chosenModelId && (sourceChanged || (report && !loading) || !idsModels.get(chosenModelId)?.ifcDataStore)) {
    setChosenModelId(undefined);
  }
  const defaultTarget = resolveValidationTarget({ activeModelId, models: idsModels, legacyDataStore: null });
  const targetModelId = chosenModelId ?? reportModelId ?? ('modelId' in defaultTarget ? defaultTarget.modelId : undefined);
  const missingTarget = targetModelId && !idsModels.get(targetModelId)?.ifcDataStore;
  const controls = (
    <>
      <DefinitionLibraryToolbar kind="ids" onImport={handleLoadIdsClick} />
      {document && (idsModels.size > 1 || missingTarget) && idsModelList.length > 0 && (
        <label className="flex min-w-0 items-center gap-2 px-3 pt-3 text-xs">
          <span className="shrink-0">{t('idsPanel.validate')}</span>
          <select
            value={targetModelId}
            onChange={event => {
              const modelId = event.target.value;
              setChosenModelId(modelId);
              if (report) {
                ids.clearIsolation();
                void runValidation(modelId);
              }
            }}
            disabled={loading}
            aria-label={t('idsPanel.modelToValidate')}
            className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-xs disabled:opacity-50"
          >
            {missingTarget && <option disabled value={targetModelId}>{t('idsPanel.modelToValidate')}</option>}
            {idsModelList.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
        </label>
      )}
      {document && <IDSTargetFilter modelId={targetModelId} />}
    </>
  );

  return (
    <AnalysisPanel
      assistant={assistant}
      icon={<FileText />}
      title={t('idsPanel.title')}
      embedded={embedded}
      // Embedded with no document, nothing of the header (title, load/clear
      // actions) applies yet, and ValidationPanel's own header sits above.
      headerHidden={embedded && !document}
      chromeInBody={embedded && report !== null}
      onClose={onClose}
      run={document ? {
        hasResult: reportModelId !== null,
        running: validating,
        busy: loading && !validating,
        onRerun: () => { void runValidation(reportModelId ?? undefined); },
        onCancel: cancelValidation,
        rerunLabel: t('idsPanel.rerun'),
        cancelLabel: t('idsPanel.cancel'),
      } : undefined}
      onClearResults={document ? clearValidation : undefined}
      actions={document ? [
        { id: 'ids-load', label: t('idsPanel.loadNew'), icon: <Upload className="h-4 w-4" />, onSelect: handleLoadIdsClick },
        { id: 'ids-unload', label: t('idsPanel.unload'), icon: <Trash2 className="h-4 w-4" />, onSelect: () => { clearIDS(); clearValidation(); } },
      ] : undefined}
      dialogs={document && <HiddenFileInput ref={fileInputRef} accept=".ids,.xml" onChange={handleFileSelect} />}
      error={error ? shownIdsError(error, t) : null}
      progress={loading && progress ? idsProgressState(progress, t, locale) : null}
      staleFor={report}
    >
      <div className="flex-1 min-h-0 flex flex-col">
        {!report && (
          <div className="min-h-0 flex-1 overflow-auto">
            {controls}
            <IDSPanelStates
              ids={ids}
              targetModelId={targetModelId}
              fileInputRef={fileInputRef}
              onFileSelect={handleFileSelect}
              onLoadClick={handleLoadIdsClick}
            />
          </div>
        )}
        <IDSPanelResults
          results={ids}
          summaryControls={<><AnalysisPanelChrome />{controls}</>}
          auditReport={ids.auditReport}
          validating={loading}
          onEntityClick={handleEntityClick}
          onCorrect={setCorrectionSpecId}
          correctableSpecIds={correctableSpecIds}
        />
      </div>

      {report && correctionSpecResult && (
        <IDSCorrectionDialog
          open={correctionSpecId != null}
          onOpenChange={(open) => { if (!open) setCorrectionSpecId(null); }}
          specResult={correctionSpecResult}
          modelId={report.modelInfo[0].modelId}
          onRevalidate={runValidation}
        />
      )}
    </AnalysisPanel>
  );
}
