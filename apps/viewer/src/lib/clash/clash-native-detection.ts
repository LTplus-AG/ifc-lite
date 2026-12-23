/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { releasedGeometryMetadataVersion } from '@/lib/geometry-backing/released-geometry-metadata';
import { clashElementCache, keepClashElements } from '@/lib/clash/element-cache';
import { carryDetectedLift, detectedLiftHolds, settleDetectedLift } from '@/lib/clash/level-shift';
import { beginAbortableRun, releaseAbortableRun } from '@/hooks/analysisRunCancellation';
import { captureAnalysisStamp, stampAnalysisReport, type AnalysisStamp } from '@/hooks/useAnalysisStaleness';
import { jobPlacementIsCurrent } from '@/lib/model-placement/placement-snapshot';
import { useViewerStore } from '@/store';
import type { ClashPreset } from '@/store/slices/clashSlice';
import type { PrecomputedClashProjection } from '@/store/slices/clash-result-projection';
import {
  createClashEngine,
  rulesFromPresets,
  groupDuplicateSets,
  findDuplicates,
  type ClashElement,
  type ClashResult,
  type ClashRule,
} from '@ifc-lite/clash';
import { gatherClashElements } from '@/lib/clash/gather-elements';
import { ClashSetFilterRefusal, withResolvedClashSetFilters } from '@/lib/clash/set-filter-resolve';
import { rememberFederationIdentity, type ClashFederationIdentity } from '@/lib/clash/federation-identity';
import { federationIsCurrent } from '@/lib/federation/federation-identity';
import { definedModelTagIdsOf, evaluatorModelsFromState } from '@/lib/model-tags/evaluator-models';
import { captureModelTagInputs, rememberModelTagInputs, type ClashModelTagInputs } from '@/lib/clash/model-tag-inputs';
import { allElementsRule, rememberRunRequest, type ClashRunRequest } from '@/lib/clash/run-request';
import { HostClashRuleRefusal, hostClashRulesToEngine, hostRuleMemberships } from '@/lib/clash/host-rules';
import { posthog } from '@/lib/analytics';
import { ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { hasRetainedShapeOnlyModel } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_CLASH_REFUSAL_MESSAGE } from '@/store/unboundedStreaming';
import { notifyClashRunComplete, type ClashRunHostContext } from '@/lib/clash/host-run-publish';
import { errorCaptureProps } from '@/lib/load-errors';
import { nextFrameOrTimeout } from '@/utils/frameWait';
import { getGlobalRenderer } from '@/hooks/useBCF';

function canUseClashWorkerPool(): boolean {
  return typeof Worker !== 'undefined' && typeof getGlobalRenderer()?.getScene()?.getInstancedClashSnapshot === 'function';
}

const isWorkerStartupFailure = (err: unknown): boolean =>
  err instanceof Error && err.name === 'ClashWorkerUnavailableError';

function buildWorkerHostInputs(
  workerOut: { exclusions: { toLegacyExclusionSet: () => Set<string> }; rules: readonly ClashRule[]; buildElementTypes: () => Array<{ model: string; key: string; tag: string }> },
  tagInputs: ClashModelTagInputs | null,
  presets: ClashRunHostContext['presets'],
): Pick<ClashRunHostContext, 'exclusions' | 'tagInputs' | 'presets' | 'rules' | 'elementTypes'> {
  return {
    tagInputs, presets, rules: workerOut.rules,
    get exclusions() { return workerOut.exclusions.toLegacyExclusionSet(); },
    get elementTypes() { return workerOut.buildElementTypes(); },
  };
}

/** Run refusals this module reports through clashError, each with its clashErrorKind (#10871). */
const CLASH_NO_GEOMETRY = 'No model geometry is loaded. Load an IFC model first.';
const DUPLICATE_SCAN_INCOMPLETE = 'Some model geometry was unavailable during the duplicate scan. Try again or reload the model.';
const CLASH_ALL_RULES_DISABLED = 'All rules are disabled — enable at least one in Clash settings (⚙).';
const CLASH_RULE_GONE = 'That rule no longer exists — pick a rule to run, or restore it in Clash settings (⚙).';
const CLASH_NO_HOST_RULES = 'No project rule is selected — select at least one to run.';
const CLASH_SHAPE_ONLY = 'A model\'s retained geometry is still loading, incomplete or shape-only. Wait for it, or reload it with the exact kernel.';
interface RunRefs {
  runEpochRef: { current: number };
  runAbortRef: { current: AbortController | null };
  discardSolidPresentation: () => void;
  publish?: (write: () => boolean) => boolean;
}
export function createClashDetection({ runEpochRef, runAbortRef, discardSolidPresentation, publish }: RunRefs) {
  const stillWanted = (epoch: number) => runEpochRef.current === epoch;
  const elementsByIdentity = clashElementCache;
  /**
   * Gathering waits for cached models. If the storeys move meanwhile, models read before and after are at
   * different heights, so read once more. Storeys that move again are left to `settleDetectedLift`; a run
   * whose placement or edits moved on is refused at publish, so it is not read again.
   */
  const gatherElements = async (owns: () => boolean, signal: AbortSignal): ReturnType<typeof gatherClashElements> => {
    const gathered = await gatherClashElements(undefined, undefined, signal);
    const state = useViewerStore.getState();
    const again = owns() && !detectedLiftHolds(gathered.federationIdentity, state) && jobPlacementIsCurrent(gathered.federationIdentity, state);
    return again ? gatherClashElements(undefined, undefined, signal) : gathered;
  };
  const PAINT_FRAME_WAIT_MS = 250;
  /**
   * Every runner here, and so every re-run, refuses a shape-only model as the panel's disabled run buttons do.
   * Checked after the frame wait, before gathering: a refused run still supersedes one in flight, and a model
   * that turned shape-only meanwhile is caught.
   */
  const refusedShapeOnly = (): boolean => {
    const state = useViewerStore.getState();
    if (hasUnboundedStreamingModel(state.models)) {
      state.setClashError(UNBOUNDED_CLASH_REFUSAL_MESSAGE, 'unavailable');
      return true;
    }
    if (!hasRetainedShapeOnlyModel(state.models)) return false;
    state.setClashError(CLASH_SHAPE_ONLY, 'unavailable');
    return true;
  };
  /** Not all shapes could be read (#14760): say so, never a result over the rest. The message names the model, so no telemetry. */
  const refuseUnreadable = (err: ModelShapesUnreadableError): void => {
    console.error('[clash] a model could not be read completely', err.cause ?? err);
    useViewerStore.getState().setClashError(err.message, 'unavailable');
  };
  const publishClashResult = (
    federationIdentity: ClashFederationIdentity,
    res: ClashResult,
    owns: () => boolean,
    stamp: AnalysisStamp,
    request: ClashRunRequest | null,
    hostInputs: Pick<ClashRunHostContext, 'exclusions' | 'tagInputs' | 'presets' | 'rules' | 'elementTypes'>,
    precomputed?: PrecomputedClashProjection,
  ): boolean => {
    if (!owns()) return false;
    const state = useViewerStore.getState();
    if (!federationIsCurrent(federationIdentity, state.models) || !jobPlacementIsCurrent(federationIdentity, state))
      return false;
    const write = () => {
      rememberFederationIdentity(res, federationIdentity);
      carryDetectedLift(federationIdentity, res);
      rememberRunRequest(res, request);
      state.setClashResult(stampAnalysisReport(res, stamp), precomputed);
      state.bumpClashRunSeq();
      return true;
    };
    const published = publish ? publish(write) : write();
    // A host that stores runs (ViewerHandle.onClashRunComplete) gets the run document; no-op otherwise.
    if (published) {
      const current = useViewerStore.getState();
      // Presets as they were when the run STARTED: an edit during the run must not relabel its findings.
      // The user's exclusion rules as they apply to this result now. Built off this tick (see the module).
      // Copy the worker getters without evaluating them or capturing the full store.
      const live = { models: current.models, exclusionRules: current.clashExclusions, reviews: current.clashReviews };
      const ctx = Object.defineProperties(live, Object.getOwnPropertyDescriptors(hostInputs)) as typeof live & typeof hostInputs;
      void notifyClashRunComplete(res, ctx);
    }
    return published;
  };
  const run = async (
    /** The rules, or how to build them from the gathered elements (explicit members); a build may throw HostClashRuleRefusal. */
    rulesOrBuild: ClashRule[] | ((elements: ReadonlyArray<Pick<ClashElement, 'model' | 'key' | 'ref' | 'tag'>>) => ClashRule[]),
    tagInputs: ClashModelTagInputs | null = null,
    request: ClashRunRequest | null = null,
    prepared?: ReturnType<typeof beginAbortableRun>,
    presets: ClashRunHostContext['presets'] = [],
  ): Promise<void> => {
    const {
      runEpoch: myEpoch,
      controller: abortController,
      guard,
    } = prepared ?? beginAbortableRun(runEpochRef, runAbortRef);
    const owns = (): boolean => stillWanted(myEpoch) && guard.isCurrent();
    const stamp = captureAnalysisStamp(true);
    const state = useViewerStore.getState();
    discardSolidPresentation();
    state.setClashRunning(true);
    state.setClashError(null);
    state.setClashProgress({ phase: 'broad', rule: '', done: 0, total: 0 });
    try {
      await nextFrameOrTimeout(PAINT_FRAME_WAIT_MS);
      if (!owns()) return;
      if (refusedShapeOnly()) return;

      if (canUseClashWorkerPool()) {
        try {
          const { runClashWithWorkers } = await import('@/lib/clash/clash-worker-runner');
          if (!owns()) return;
          const workerOut = await runClashWithWorkers({
            rulesOrBuild, tolerance: state.clashTolerance, signal: abortController.signal,
            onProgress: (p) => { if (owns()) useViewerStore.getState().setClashProgress(p); },
          });
          if (!owns()) return;
          if (!workerOut) { state.setClashError(CLASH_NO_GEOMETRY, 'unavailable'); return; }
          guard.track(workerOut.federationIdentity);
          settleDetectedLift(workerOut.federationIdentity, useViewerStore.getState());
          const { prepareClashPublishAsync } = await import('@/lib/clash/clash-publish-prep');
          const cur = useViewerStore.getState();
          const precomputed = await prepareClashPublishAsync(
            workerOut.result, cur.clashExclusions, cur.clashClusterEpsilon, cur.clashSortBy,
            { signal: abortController.signal },
          );
          if (!owns()) return;
          const hostInputs = buildWorkerHostInputs(workerOut, tagInputs, presets);
          if (!publishClashResult(workerOut.federationIdentity, workerOut.result, owns, stamp, request, hostInputs, precomputed)) return;
          elementsByIdentity.current = new Map();
          rememberModelTagInputs(workerOut.result, tagInputs);
          state.setClashSelectedId(null);
          posthog.capture('clash_detection_run', { clash_count: workerOut.result.clashes.length, rule_count: workerOut.rules.length, mode: request?.kind === 'host' ? 'host' : state.clashMode });
          return;
        } catch (err) {
          if (!isWorkerStartupFailure(err) || !owns()) throw err;
          console.warn('[clash] worker pool unavailable; falling back to main-thread engine', err);
        }
      }

      const { elements, exclusions, federationIdentity } = await gatherElements(owns, abortController.signal);
      if (!owns()) return;
      guard.track(federationIdentity);
      if (elements.length === 0) {
        state.setClashError(CLASH_NO_GEOMETRY, 'unavailable');
        return;
      }
      const rules = typeof rulesOrBuild === 'function' ? rulesOrBuild(elements) : rulesOrBuild;
      const engine = createClashEngine({ backend: 'ts' });
      const res = await engine.run(elements, rules, {
        exclusions,
        tolerance: state.clashTolerance,
        signal: abortController.signal,
        onProgress: (p) => {
          if (owns()) useViewerStore.getState().setClashProgress(p);
        },
      });
      const oneHeight = settleDetectedLift(federationIdentity, useViewerStore.getState());
      if (!publishClashResult(federationIdentity, res, owns, stamp, request, { exclusions, tagInputs, presets, rules, elementTypes: elements })) return;
      // Storeys that moved while the engine ran took shared arrays along: such copies have no one height.
      if (oneHeight) keepClashElements(res, elements);
      else elementsByIdentity.current = new Map();
      rememberModelTagInputs(res, tagInputs);
      state.setClashSelectedId(null);
      posthog.capture('clash_detection_run', {
        clash_count: res.clashes.length,
        rule_count: rules.length,
        // Host rules carry a mode each; the panel's toggle does not apply to them.
        mode: request?.kind === 'host' ? 'host' : state.clashMode,
      });
    } catch (err) {
      if (!stillWanted(myEpoch)) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (err instanceof ModelShapesUnreadableError) return refuseUnreadable(err);
      if (err instanceof HostClashRuleRefusal) {
        state.setClashError(err.message, err.kind);
        return;
      }
      console.error('[clash] detection run failed', err);
      state.setClashError(err instanceof Error ? err.message : String(err), 'internal');
      posthog.captureException(err, { context: 'clash_detection', ...errorCaptureProps(err) });
    } finally {
      releaseAbortableRun(abortController, runAbortRef);
      if (stillWanted(myEpoch)) {
        state.setClashRunning(false);
        state.setClashProgress(null);
      }
    }
  };
  const runPresets = async (presets: ClashPreset[], request: ClashRunRequest): Promise<void> => {
    // The definitions this run uses, frozen now: the host's run document must describe these, not later edits.
    const presetSnapshot = structuredClone(presets);
    const state = useViewerStore.getState();
    const models = evaluatorModelsFromState(state);
    const tagInputs = captureModelTagInputs(presets, state.modelTagAssignments);
    const rules = rulesFromPresets(
      presets,
      state.clashMode,
      state.clashMode === 'clearance' ? state.clashClearance : undefined,
      state.clashReportTouch,
    );
    const prepared = beginAbortableRun(runEpochRef, runAbortRef);
    const myEpoch = prepared.runEpoch;
    state.setClashError(null);
    state.setClashRunning(true);
    let resolved: ClashRule[];
    try {
      resolved = await withResolvedClashSetFilters(rules, presets, models, state.toGlobalId, {
        definedModelTagIds: definedModelTagIdsOf(state),
      });
    } catch (err) {
      if (!stillWanted(myEpoch)) return;
      state.setClashError(err instanceof Error ? err.message : String(err), err instanceof ClashSetFilterRefusal ? 'refused' : 'internal');
      releaseAbortableRun(prepared.controller, runAbortRef);
      state.setClashRunning(false);
      return;
    }
    if (!stillWanted(myEpoch)) return;
    return run(resolved, tagInputs, request, prepared, presetSnapshot);
  };
  const runMatrix = (): Promise<void> => {
    const enabled = useViewerStore.getState().clashPresets.filter((p) => p.enabled);
    if (enabled.length === 0) {
      useViewerStore.getState().setClashError(CLASH_ALL_RULES_DISABLED, 'unavailable');
      return Promise.resolve();
    }
    return runPresets(enabled, { kind: 'matrix' });
  };
  /** The host's rules (a round's matrix) the user has selected, each with its own tolerance and slots. */
  const runHostRules = (): Promise<void> => {
    const selected = useViewerStore.getState().clashHostRules?.rules.filter((rule) => rule.enabled) ?? [];
    if (selected.length === 0) {
      useViewerStore.getState().setClashError(CLASH_NO_HOST_RULES, 'unavailable');
      return Promise.resolve();
    }
    // The store replaces rules rather than mutating them, so `selected` stays as the run started.
    return run((elements) => hostClashRulesToEngine(selected, elements), null, { kind: 'host' }, undefined, hostRuleMemberships(selected));
  };
  const runAll = (): Promise<void> => {
    const state = useViewerStore.getState();
    return run([allElementsRule(state.clashMode, state.clashClearance, state.clashReportTouch)], null, { kind: 'all' });
  };
  const runPreset = (presetId: string): Promise<void> => {
    const preset = useViewerStore.getState().clashPresets.find((p) => p.id === presetId);
    if (!preset) {
      useViewerStore
        .getState()
        .setClashError(CLASH_RULE_GONE, 'unknown-target');
      return Promise.resolve();
    }
    return runPresets([preset], { kind: 'preset', presetId, name: preset.name });
  };
  const runDuplicates = async (): Promise<void> => {
    const { runEpoch: myEpoch, controller: abortController, guard } = beginAbortableRun(runEpochRef, runAbortRef);
    const owns = (): boolean => stillWanted(myEpoch) && guard.isCurrent();
    const stamp = captureAnalysisStamp(true);
    const state = useViewerStore.getState();
    discardSolidPresentation();
    state.setClashRunning(true);
    state.setClashError(null);
    state.setClashProgress({ phase: 'broad', rule: 'duplicates', done: 0, total: 0 });
    try {
      await nextFrameOrTimeout(PAINT_FRAME_WAIT_MS);
      if (!owns()) return;
      if (refusedShapeOnly()) return;
      if (canUseClashWorkerPool()) {
        try {
          const { runDuplicatesWithWorkers } = await import('@/lib/clash/clash-duplicates-worker');
          if (!owns()) return;
          const workerOut = await runDuplicatesWithWorkers({
            positionTolerance: state.clashDuplicateTolerance, signal: abortController.signal,
            onProgress: (p) => { if (owns()) useViewerStore.getState().setClashProgress(p); },
          });
          if (!owns()) return;
          if (workerOut === 'empty') return state.setClashError(CLASH_NO_GEOMETRY, 'unavailable');
          if (workerOut === 'incomplete') return state.setClashError(DUPLICATE_SCAN_INCOMPLETE, 'unavailable');
          guard.track(workerOut.federationIdentity);
          settleDetectedLift(workerOut.federationIdentity, useViewerStore.getState());
          const { prepareClashPublishAsync } = await import('@/lib/clash/clash-publish-prep');
          const cur = useViewerStore.getState();
          const precomputed = await prepareClashPublishAsync(
            workerOut.result, cur.clashExclusions, cur.clashClusterEpsilon, cur.clashSortBy,
            { skipClusters: true, signal: abortController.signal },
          );
          if (!owns()) return;
          if (workerOut.geometryRevision !== releasedGeometryMetadataVersion()) return state.setClashError(DUPLICATE_SCAN_INCOMPLETE, 'unavailable');
          const hostInputs = buildWorkerHostInputs(workerOut, null, []);
          if (!publishClashResult(workerOut.federationIdentity, workerOut.result, owns, stamp, { kind: 'duplicates' }, hostInputs, precomputed)) return;
          elementsByIdentity.current = new Map();
          const sets = groupDuplicateSets(workerOut.result);
          state.setClashGroups(sets);
          state.setClashSelectedId(null);
          posthog.capture('clash_duplicate_scan', { duplicate_count: sets.length, pair_count: workerOut.result.clashes.length });
          return;
        } catch (err) {
          if (!isWorkerStartupFailure(err) || !owns()) throw err;
          console.warn('[clash] duplicate worker unavailable; falling back to main-thread scan', err);
        }
      }
      const { elements, exclusions, federationIdentity } = await gatherElements(owns, abortController.signal);
      if (!owns()) return;
      if (elements.length === 0) {
        state.setClashError(CLASH_NO_GEOMETRY, 'unavailable');
        return;
      }
      const oneHeight = settleDetectedLift(federationIdentity, useViewerStore.getState());
      const res = findDuplicates(elements, {
        exclusions,
        positionTolerance: state.clashDuplicateTolerance,
      });
      if (!publishClashResult(federationIdentity, res, owns, stamp, { kind: 'duplicates' }, { exclusions, tagInputs: null, presets: [], rules: [], elementTypes: elements })) return;
      if (oneHeight) keepClashElements(res, elements);
      else elementsByIdentity.current = new Map();
      const sets = groupDuplicateSets(res);
      state.setClashGroups(sets);
      state.setClashSelectedId(null);
      posthog.capture('clash_duplicate_scan', {
        duplicate_count: sets.length,
        pair_count: res.clashes.length,
      });
    } catch (err) {
      if (!stillWanted(myEpoch)) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (err instanceof ModelShapesUnreadableError) return refuseUnreadable(err);
      console.error('[clash] duplicate scan failed', err);
      state.setClashError(err instanceof Error ? err.message : String(err), 'internal');
      posthog.captureException(err, { context: 'clash_duplicates', ...errorCaptureProps(err) });
    } finally {
      releaseAbortableRun(abortController, runAbortRef);
      if (stillWanted(myEpoch)) {
        state.setClashRunning(false);
        state.setClashProgress(null);
      }
    }
  };
  return { run, runAll, runMatrix, runHostRules, runPreset, runDuplicates };
}
