/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS (Information Delivery Specification) hook.
 *
 * Owns the IDS-only lifecycle: load/parse an IDS document, audit it, run
 * validation against a loaded model, and the panel-visibility/locale UI
 * state. The REPORT-DRIVEN behaviour — focus, isolate, colour overlay,
 * filter mode, exports — is generalised over `ValidationReport.source`
 * (#5138 plan §5/§6) and lives in `hooks/validation/useValidationResults.ts`,
 * shared with the rule-set ("information validation") side; this hook
 * composes it and narrows the shared `report` back to `IDSValidationReport`
 * for `UseIDSResult`'s callers, none of which have changed shape.
 */

import { beginActivity, finishActivity, updateActivity } from '@/lib/activity/activity-journal';
import { resolveIdsTargetFilter, targetFilterRefusal } from '@/lib/ids/resolve-target-filter';
import { featureRefusal } from '@/lib/feature-refusals';
import { refusalFrom, type Refusal } from '@/lib/refusal';
import { runIdsCheck } from '@/lib/validation/run-ids-check';
import { isNativeWorkflowBusy } from '@/lib/flow/run-session';
import { useCallback, useEffect, useRef } from 'react';
import { captureAnalysisStamp, stampAnalysisReport } from './useAnalysisStaleness';
import { useViewerStore } from '@/store';
import type {
  IDSAuditReport,
  IDSDocument,
  IDSValidationReport,
  SupportedLocale,
  ValidationProgress,
} from '@ifc-lite/ids';
import { isIDSValidationReport } from '@ifc-lite/ids';
import { loadIdsContent } from './ids/loadIdsContent';
import { beginDefinitionImport, isDefinitionImportReading } from '@/lib/validation/definition-import-owner';
import type { IDSBCFExportSettings, IDSExportProgress } from '@/components/viewer/IDSExportDialog';

import { resolveValidationTarget, type IdsErrorState } from './ids/resolveValidationTarget';
import { DEFAULT_FAILED_COLOR, DEFAULT_PASSED_COLOR } from './ids/idsColorSystem';
import type { IDSFocusMode } from '@/store/slices/idsSlice';
import { posthog } from '../lib/analytics';
import { errorCaptureProps } from '../lib/load-errors';
import { useValidationResults, type UseValidationResults } from './validation/useValidationResults';
import { useValidationEpoch } from './validation/useValidationEpoch';
import { captureRunIdentity, guardAnalysisRun } from './analysisRunGuard';

export interface UseIDSOptions {
  /** Automatically apply color overrides after validation */
  autoApplyColors?: boolean;
  /** Color for failed entities [R, G, B, A] (0-1 range) */
  failedColor?: [number, number, number, number];
  /** Color for passed entities [R, G, B, A] (0-1 range) */
  passedColor?: [number, number, number, number];
}

/** Everything `useIDS` adds on top of the generalised `UseValidationResults`:
 *  the IDS document lifecycle, audit, run, and panel/locale UI state. */
export interface UseIDSResult extends Omit<UseValidationResults, 'report'> {
  document: IDSDocument | null;
  auditReport: IDSAuditReport | null;
  auditing: boolean;
  /** Narrowed back to the IDS-typed report — this hook only ever produces one. */
  report: IDSValidationReport | null;
  loading: boolean;
  progress: ValidationProgress | null;
  error: IdsErrorState | null;
  locale: SupportedLocale;
  panelVisible: boolean;

  loadIDS: (xmlContent: string) => void;
  loadIDSFile: (file: File) => Promise<void>;
  clearIDS: () => void;

  runValidation: (targetModelId?: string) => Promise<IDSValidationReport | null>;
  cancelValidation: () => void;
  clearValidation: () => void;

  setPanelVisible: (visible: boolean) => void;
  togglePanel: () => void;
  setLocale: (locale: SupportedLocale) => void;
}

export function useIDS(options: UseIDSOptions = {}): UseIDSResult {
  const {
    autoApplyColors = true,
    failedColor: optionsFailedColor,
    passedColor: optionsPassedColor,
  } = options;
  const defaultFailedColor = optionsFailedColor ?? DEFAULT_FAILED_COLOR;
  const defaultPassedColor = optionsPassedColor ?? DEFAULT_PASSED_COLOR;

  const document = useViewerStore((s) => s.idsDocument);
  const definitionRevision = useViewerStore((s) => s.validationDefinitionRevision);
  const auditReport = useViewerStore((s) => s.idsAuditReport);
  const auditing = useViewerStore((s) => s.idsAuditing);
  const loading = useViewerStore((s) => s.idsLoading);
  const progress = useViewerStore((s) => s.idsProgress);
  const error = useViewerStore((s) => s.idsError);
  const locale = useViewerStore((s) => s.idsLocale);
  const panelVisible = useViewerStore((s) => s.idsPanelVisible);

  const setIdsValidationReport = useViewerStore((s) => s.setIdsValidationReport);
  const clearIdsValidationReport = useViewerStore((s) => s.clearIdsValidationReport);
  const setIdsProgress = useViewerStore((s) => s.setIdsProgress);
  const setIdsPanelVisible = useViewerStore((s) => s.setIdsPanelVisible);
  const toggleIdsPanel = useViewerStore((s) => s.toggleIdsPanel);
  const setIdsLoading = useViewerStore((s) => s.setIdsLoading);
  const setIdsAuditing = useViewerStore((s) => s.setIdsAuditing);
  const setIdsError = useViewerStore((s) => s.setIdsError);
  const setIdsLocale = useViewerStore((s) => s.setIdsLocale);
  const getMutationView = useViewerStore((s) => s.getMutationView);

  const models = useViewerStore((s) => s.models);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const activeModelId = useViewerStore((s) => s.activeModelId);

  const results = useValidationResults({
    autoApplyColors, failedColor: defaultFailedColor, passedColor: defaultPassedColor, locale,
  });
  // The store slot is generalised (#5138); `useIDS` only ever PRODUCES an IDS
  // report (the rule-set engine writes through `useInformationValidation`
  // instead), so narrow back here once for every IDS-facing caller.
  const report = results.report && isIDSValidationReport(results.report) ? results.report : null;

  // Per-call supersession guard for `runValidation()` (#2802): each call
  // captures its own epoch and every store write after an `await` checks it
  // is still the most recent call before landing, so a superseded run can
  // never resurrect a stale report or clobber a newer one's `finally`.
  const { bump: bumpEpoch, stillWanted, sourceIsCurrent } = useValidationEpoch();
  const workerAbortRef = useRef<AbortController | null>(null);

  const cancelValidation = useCallback(() => {
    bumpEpoch();
    workerAbortRef.current?.abort();
    workerAbortRef.current = null;
    if (!isDefinitionImportReading(useViewerStore, 'ids')) setIdsLoading(false);
    setIdsProgress(null);
    setIdsError(null);
  }, [bumpEpoch, setIdsLoading, setIdsProgress, setIdsError]);

  // A passive caller must not clear another caller's current validation.
  useEffect(() => {
    if (workerAbortRef.current && !sourceIsCurrent()) cancelValidation();
  }, [definitionRevision, cancelValidation, sourceIsCurrent]);

  useEffect(() => {
    const state = useViewerStore.getState();
    const entry = state.validationDefinitions.entries.find(candidate => candidate.id === state.validationDefinitions.active.ids);
    if (!state.idsDocument && entry?.kind === 'ids') loadIdsContent(useViewerStore, entry.xml, entry.id);
  }, []);

  const loadIDS = useCallback((xmlContent: string) => {
    loadIdsContent(useViewerStore, xmlContent);
  }, []);

  const loadIDSFile = useCallback(async (file: File) => {
    const owner = beginDefinitionImport(useViewerStore, 'ids', true);
    try {
      setIdsLoading(true);
      setIdsError(null);
      const content = await file.text();
      if (!owner.wanted()) return;
      void loadIdsContent(useViewerStore, content, undefined, owner);
    } catch (err) {
      if (owner.wanted()) {
        setIdsError(err instanceof Error ? refusalFrom(err) : featureRefusal('checks.idsUnread'));
        setIdsAuditing(false);
      }
    } finally {
      owner.finishedReading();
      if (owner.wanted()) setIdsLoading(false);
    }
  }, [setIdsLoading, setIdsError, setIdsAuditing]);

  const clearIDS = useCallback(() => {
    cancelValidation();
    useViewerStore.getState().deactivateValidationDefinition('ids');
  }, [cancelValidation]);

  const runValidation = useCallback(async (targetModelId?: string): Promise<IDSValidationReport | null> => {
    if (isNativeWorkflowBusy()) {
      setIdsError(featureRefusal('checks.workflowBusy'));
      return null;
    }
    if (!document) {
      setIdsError(featureRefusal('checks.noIds'));
      return null;
    }
    const target = resolveValidationTarget({ targetModelId, activeModelId, models, legacyDataStore: ifcDataStore });
    if ('error' in target) {
      setIdsError(target.error);
      return null;
    }
    const { modelId, dataStore } = target;
    const filterAtStart = useViewerStore.getState().idsTargetFilter;
    // Refused like the guards above, before a job starts: input to fix, not a failure to report (#10753).
    const filterRefusal = filterAtStart && targetFilterRefusal(filterAtStart.groups);
    if (filterRefusal) {
      setIdsError(filterRefusal);
      return null;
    }
    const myEpoch = bumpEpoch();
    workerAbortRef.current?.abort();
    const abortController = new AbortController();
    workerAbortRef.current = abortController;
    const stamp = captureAnalysisStamp();
    const cancelThisRun = () => { abortController.abort(); if (workerAbortRef.current === abortController) cancelValidation(); };
    // A teardown that changes the model set ends this run instead of only
    // resetting its flags (A1).
    // The render-time `models` / `ifcDataStore` the target was resolved from.
    const federation = guardAnalysisRun(useViewerStore, cancelThisRun, captureRunIdentity({ models, ifcDataStore }));
    const job = beginActivity({ kind: 'check', title: 'activityTray.job.validation', panel: 'validation', subject: document.info.title,
      cancel: cancelThisRun });
    let outcome: 'completed' | 'failed' | 'cancelled' = 'cancelled';
    let failure: Refusal | undefined;

    try {
      setIdsLoading(true);
      setIdsError(null);
      setIdsProgress({
        phase: 'filtering', specificationIndex: 0, totalSpecifications: document.specifications.length,
        entitiesProcessed: 0, totalEntities: 0, percentage: 0,
      });

      // Force the loading state to actually paint before the heavy work
      // below, racing the frame wait against a timer so a backgrounded tab
      // (rAF paused) can't stall the run.
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => { if (!settled) { settled = true; resolve(); } };
        requestAnimationFrame(() => requestAnimationFrame(done));
        setTimeout(done, 200);
      });
      if (!stillWanted(myEpoch)) return null;

      let lastProgressUpdate = 0;
      const onProgress = (p: ValidationProgress) => {
        if (!stillWanted(myEpoch)) return;
        const now = performance.now();
        if (p.phase === 'complete' || now - lastProgressUpdate >= 120) {
          lastProgressUpdate = now;
          setIdsProgress(p);
          if (p.totalSpecifications > 0) updateActivity(job, { progress: {
            done: Math.min(p.specificationIndex + 1, p.totalSpecifications), total: p.totalSpecifications,
          } });
        }
      };

      const entityIds = filterAtStart ? await resolveIdsTargetFilter(useViewerStore.getState(), modelId, dataStore,
        structuredClone(filterAtStart.groups), abortController.signal) : undefined;
      if (!stillWanted(myEpoch)) return null;
      if (useViewerStore.getState().idsTargetFilter !== filterAtStart) { setIdsProgress(null); return null; }
      const { report: validationReport, snapshot } = await runIdsCheck({
        document, modelId, dataStore, mutationView: getMutationView(modelId),
        locale, models, signal: abortController.signal, onProgress, entityIds,
      });

      // A newer call may have started (and even published) while this one
      // awaited the worker/main-thread validation above (#2802), and the
      // model set it read must still be loaded (A1). A refused run is still
      // this call's, so it clears its own progress (the finally ends loading).
      if (!stillWanted(myEpoch)) return null;
      if (!federation.isCurrent() || useViewerStore.getState().idsTargetFilter !== filterAtStart) { setIdsProgress(null); return null; }
      setIdsValidationReport(stampAnalysisReport(validationReport, stamp), snapshot);
      outcome = 'completed';

      posthog.capture('ids_validation_completed', {
        total_specifications: validationReport.summary.totalSpecifications,
        passed_specifications: validationReport.summary.passedSpecifications,
        failed_specifications: validationReport.summary.failedSpecifications,
        total_entities_checked: validationReport.summary.totalEntitiesChecked,
        overall_pass_rate: validationReport.summary.overallPassRate,
      });
      console.info(
        `[IDS] Validation: ${validationReport.summary.passedSpecifications}/${validationReport.summary.totalSpecifications} specs, ` +
        `${validationReport.summary.totalEntitiesPassed}/${validationReport.summary.totalEntitiesChecked} entities (${validationReport.summary.overallPassRate}%)`,
      );
      return validationReport;
    } catch (err) {
      if (!stillWanted(myEpoch) || (err instanceof Error && err.name === 'AbortError')) return null;
      failure = err instanceof Error ? refusalFrom(err) : featureRefusal('checks.failed');
      outcome = 'failed';
      setIdsError(failure);
      posthog.captureException(err, { context: 'ids_validation', ...errorCaptureProps(err) });
      console.error('[IDS] Validation error:', err);
      return null;
    } finally {
      federation.dispose();
      finishActivity(job, outcome, failure ? { detail: failure.reason, ...(failure.message && { detailMessage: failure.message }) } : {});
      if (workerAbortRef.current === abortController) workerAbortRef.current = null;
      // A superseded call must not report itself as no-longer-loading — the
      // call that superseded it is the one actually in flight (#2802).
      if (stillWanted(myEpoch)) setIdsLoading(false);
    }
  }, [
    document, ifcDataStore, models, activeModelId, locale, getMutationView,
    setIdsLoading, setIdsError, setIdsProgress, setIdsValidationReport, bumpEpoch, stillWanted, cancelValidation,
  ]);

  const clearValidation = useCallback(() => {
    cancelValidation();
    clearIdsValidationReport();
  }, [cancelValidation, clearIdsValidationReport]);

  const setPanelVisible = useCallback((visible: boolean) => { setIdsPanelVisible(visible); }, [setIdsPanelVisible]);
  const togglePanel = useCallback(() => { toggleIdsPanel(); }, [toggleIdsPanel]);
  const setLocale = useCallback((newLocale: SupportedLocale) => { setIdsLocale(newLocale); }, [setIdsLocale]);

  return {
    ...results,
    report,
    document, auditReport, auditing, loading, progress, error, locale, panelVisible,
    loadIDS, loadIDSFile, clearIDS,
    runValidation, cancelValidation, clearValidation,
    setPanelVisible, togglePanel, setLocale,
  };
}

export type { IDSFocusMode, IDSBCFExportSettings, IDSExportProgress };
