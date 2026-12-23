/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scene a primary load replaces, kept as sources so a failed replacement
 * can reopen it.
 *
 * A primary load resets the viewer before its file has finished loading: IFC,
 * glTF and point clouds stream into the active slot as they decode, so the
 * reset cannot wait for success. Holding the old scene until then would keep
 * two scenes in GPU memory. Instead the reset records each loaded model's
 * source, and a primary that ends without a complete model (refused after the
 * reset, failed to decode, no readable entity) reopens them through the
 * canonical load path. The old scene is freed at the reset and reloaded only
 * after the failed load released its own, so two scenes are never resident.
 *
 * Not restorable, so the scene stays empty as before: a model with no source
 * (built in the viewer), models sharing one store (a composed IFCX stack), and
 * a split site-context GLB (its reopen respawns its sibling layers itself).
 * Unexported edits are not restored; a successful replacement drops them too.
 */

import type { SourceTag } from '@ifc-lite/plugin-api';
import { yieldToTimer } from '@ifc-lite/data';
import { useViewerStore } from '@/store';
import { getReportPrompt, offerErrorReport, subscribeReportPrompt, withdrawErrorReport, type ReportPrompt } from '@/lib/error-reports/context';
import { chooseSharedRtcOffset } from '@ifc-lite/geometry/world-frame';
import { isModelLoadPending, watchLoadSupersession, whenNoLoadPending } from '../modelLoadCanceller.js';
import { convergeAfterAdd, endAdd, hideUntilConverged, type AddedModel } from './federationStoredModels.js';
import type { ModelLoadOptions } from '../modelLoadOptions.js';
import type { FederatedModel } from '@/store/types';
import type { ProcessedModelRecord } from '@/lib/processed-model';
import { isStaleDeploymentLoadFailure } from '@/lib/reload-resume';

/** What reopens a model: the input `loadModel` takes. */
type ModelSource = { file: File } | { name: string; processedModel: ProcessedModelRecord };

interface ReplacedModel {
  id: string;
  name: string;
  visible: boolean;
  collapsed: boolean;
  loadedAt: number;
  source: ModelSource;
  sourceTag?: SourceTag;
  /** The load options that made the model what it was: its file handle (Refresh), a capture's placement, the kernel. */
  options: Pick<ModelLoadOptions, 'sourceHandle' | 'exactKernel' | 'gaussianPlacement' | 'gaussianUpAxis' | 'gaussianAttribution' | 'assumedLinearUnit' | 'landXmlAssumptions'>;
}

/** The loaded models a primary reset cleared, primary (lowest id range) first. */
export type ReplacedScene = readonly ReplacedModel[];

const loaded = (model: FederatedModel) => model.loadState === undefined || model.loadState === 'complete';

/** Record the models about to be cleared, or undefined when there is nothing (restorable) to reopen. */
export function captureReplacedScene(models: ReadonlyMap<string, FederatedModel>): ReplacedScene | undefined {
  const open = [...models.values()].filter(loaded).sort((a, b) => a.idOffset - b.idOffset);
  if (open.length === 0 || open.some((model) => !model.sourceFile && !model.processedModel)) return undefined;
  const stores = open.flatMap((model) => (model.ifcDataStore ? [model.ifcDataStore] : []));
  if (new Set(stores).size !== stores.length) return undefined; // layers of one composed stack
  const { sourceTags, siteContextModels } = useViewerStore.getState();
  if (open.filter((model) => siteContextModels.has(model.id)).length > 1) return undefined; // split site-context layers
  return open.map((model) => {
    const capture = model.gaussianSplat;
    return {
      id: model.id, name: model.name, visible: model.visible, collapsed: model.collapsed, loadedAt: model.loadedAt,
      sourceTag: sourceTags.get(model.id),
      source: model.sourceFile ? { file: model.sourceFile } : { name: model.name, processedModel: model.processedModel! },
      options: {
        sourceHandle: model.sourceHandle,
        // An exact model reopens exact even if the setting is now retained; a retained one takes the setting.
        exactKernel: !model.retainedGeometry,
        // As gaussianReload replays them, so a placed capture comes back where it was.
        ...(capture ? { gaussianUpAxis: capture.upAxis, gaussianAttribution: capture.attribution } : {}),
        ...(capture?.placementOrigin === 'explicit' ? { gaussianPlacement: [...(capture.sourcePlacement ?? capture.placement)] } : {}),
        // A LandXML source with no declared <Units> loaded under the unit the user chose (#5175): replay it.
        ...(model.landXmlDocument?.units?.assumed ? { assumedLinearUnit: model.landXmlDocument.units.linearUnit } : {}),
        // And under exactly the georeference assumptions it applied, not whatever the standing settings say now.
        ...(model.landXmlDocument ? { landXmlAssumptions: {
          sharedVerticalDatum: model.landXmlAssumptionsApplied?.includes('sharedVerticalDatum') ?? false,
          epsgFromName: model.landXmlAssumptionsApplied?.includes('epsgFromName') ?? false,
        } } : {}),
      },
    };
  });
}

/** How a primary load ended, read in its `finally`. */
interface PrimaryLoadEnd {
  /** This load reset the viewer (its scene is the one recorded). */
  initialized: boolean;
  /** No newer load took over, including a resource retry, which carries the scene itself. */
  current: boolean;
  /** The user cancelled the load: a cancel keeps today's empty viewer. Declining a size prompt is a refusal, not this. */
  cancelled: boolean;
  modelId: string;
  file: File | undefined;
  /** Resolves once the failed load's geometry processors are freed (a resource retry's and every earlier attempt's); a still-running parse defers a free. */
  freed?: Promise<unknown>;
}

/** Whether a primary that reset the viewer failed with nothing else loaded, so its scene should be reopened. */
function shouldRestore(end: PrimaryLoadEnd, models: ReadonlyMap<string, FederatedModel>): boolean {
  if (!end.initialized || !end.current || end.cancelled) return false;
  if (end.file && isStaleDeploymentLoadFailure(end.file)) return false; // the page reload reopens this file
  const own = models.get(end.modelId);
  // The reset always registers the primary's row: a missing one was removed on purpose.
  if (!own || loaded(own) || own.loadError === 'cancelled') return false;
  // Federated adds that joined the new scene and loaded stay; reopening would clear them.
  return ![...models.values()].some((model) => model.id !== end.modelId && loaded(model));
}

/**
 * The report offer a failed reopen raised. Each reopen carries `onLoadError`, which the loader calls right
 * before that load's error card and offer (`reportLoadFailure`), so the offer emitted in the same turn is
 * the reopen's; other loads and renderer offers never are. A correlation attached to it later keeps it so.
 */
function watchReopenOffers() {
  let expecting = false, latest: ReportPrompt | null = null, previous = getReportPrompt();
  const correlates = (offer: ReportPrompt, next: ReportPrompt) => !next.open && next.context.errorCode === offer.context.errorCode
    && next.context.sourceFile === offer.context.sourceFile && !offer.context.correlation && !!next.context.correlation;
  const stop = subscribeReportPrompt(() => {
    const prompt = getReportPrompt();
    if (prompt && (expecting || (latest !== null && previous === latest && correlates(latest, prompt)))) latest = prompt;
    expecting = false;
    previous = prompt;
  });
  return {
    stop,
    onLoadError: () => { expecting = true; queueMicrotask(() => { expecting = false; }); }, // a suppressed offer emits nothing
    current: () => (latest !== null && getReportPrompt() === latest ? latest : null),
  };
}

type ReopenTarget =
  | { kind: 'primary'; modelId: string }
  | { kind: 'federated'; modelId: string; name: string; visible: boolean; collapsed: boolean; loadedAt: number; sharedRtcOffset?: { x: number; y: number; z: number } };

/** The failure UI a reopen's reset clears: the card, its Retry, the LandXML prompts and the error-report offer. */
function failureUi() {
  const { error, lastLoadRetry, landXmlUnitsRefusal, landXmlAssumptionRefusal } = useViewerStore.getState();
  const report = getReportPrompt();
  /** `reopenOffer`: the offer a failed reopen raised, if any. It goes, so the offer names the failure the card shows. */
  return (reopenOffer: ReportPrompt | null) => {
    const state = useViewerStore.getState();
    state.setError(error);
    state.setLastLoadRetry(lastLoadRetry);
    state.setLandXmlUnitsRefusal(landXmlUnitsRefusal);
    state.setLandXmlAssumptionRefusal(landXmlAssumptionRefusal);
    const replaceable = reopenOffer !== null && getReportPrompt() === reopenOffer;
    if (replaceable) withdrawErrorReport(reopenOffer); // also a fileless one, and a file's offer would refuse a context without one
    // An unrelated offer raised meanwhile (a lost device, say) stays; a dismissed original stays dismissed.
    if (report && (getReportPrompt() === null || replaceable)) offerErrorReport(report.context);
  };
}

/**
 * Decide, in a primary load's `finally` and before anything drops its failed
 * row, whether the scene it replaced comes back. Returns the restore to call
 * right after that drop, or undefined. The restore defers its work by a task,
 * so a caller reading the store after `await loadFile` still sees the failure.
 *
 * The restore reopens the recorded scene, its first model as the primary and
 * the rest federated, in order, then puts the failure that caused it back on
 * screen (the reopen's reset cleared it). It stops as soon as a newer primary
 * starts, the user cancels, or the reopened primary does not come back, and
 * it never throws: a failed restore leaves the failure showing.
 */
export function planReplacedSceneRestore(
  scene: ReplacedScene | undefined,
  end: PrimaryLoadEnd,
  reopen: (source: ModelSource, target: ReopenTarget, options: ReplacedModel['options'] & Pick<ModelLoadOptions, 'onLoadError' | 'supersessionExempt' | 'disableOptionalStreaming'>) => Promise<void>,
): (() => Promise<void>) | undefined {
  if (!scene || !shouldRestore(end, useViewerStore.getState().models)) return undefined;
  // From the decision on: a newer primary that replaces the scene (any path) or a user Cancel ends it.
  const meanwhile = watchLoadSupersession('primary');
  const cancels = useViewerStore.getState().loadCancelSeq;
  const overruled = () => meanwhile.signal.aborted || useViewerStore.getState().loadCancelSeq !== cancels;
  return async () => {
    // Called right after the failed row's discard: a row still here that the user removes later was removed on purpose.
    const kept = useViewerStore.getState().models.has(end.modelId);
    await yieldToTimer(); // a timer task, behind the failed load's own: its caller reads the failure first
    // Both waits below end early when a newer primary or a Cancel overrules the restore.
    const quit = new AbortController();
    const unsubscribe = useViewerStore.subscribe((state) => { if (state.loadCancelSeq !== cancels) quit.abort(); });
    meanwhile.signal.addEventListener('abort', () => quit.abort(), { once: true });
    if (overruled()) quit.abort();
    // The failed load's processor is freed first (a main-thread parse still holding it defers that), so this
    // path never holds two.
    if (end.freed && !quit.signal.aborted) await new Promise<void>((resolve) => {
      quit.signal.addEventListener('abort', () => resolve(), { once: true });
      void end.freed!.then(() => resolve());
    });
    // A federated add that joined the failed primary may still be loading: it decides first. Wait until
    // nothing is in flight, then one more task so the last load's caller reads its own outcome first.
    while (isModelLoadPending() && !quit.signal.aborted) {
      await whenNoLoadPending(quit.signal);
      await yieldToTimer();
    }
    unsubscribe();
    meanwhile.stop();
    const { models } = useViewerStore.getState();
    if (overruled() || (kept && !models.has(end.modelId)) || [...models.values()].some(loaded)) return; // something else is the scene now
    // Read now, not when planned: after a wait, the card shows the latest failure.
    const restoreFailureUi = failureUi();
    const reopenOffers = watchReopenOffers();
    // Aborted by a newer primary only: each reopen carries it as exempt, and a resource retry inherits that
    // with the reopen's options, so neither aborts it. Federated loads never abort a primary watch.
    const newer = watchLoadSupersession('primary');
    const takenOver = () => newer.signal.aborted || useViewerStore.getState().loadCancelSeq !== cancels;
    const joined = new Map<string, AddedModel>();
    try {
      for (const [index, model] of scene.entries()) {
        if (takenOver()) return;
        // A federated model joins the reopened scene's shared RTC origin, as `useIfcFederation.addModel` does.
        const reopening = reopen(model.source, index === 0 ? { kind: 'primary', modelId: model.id }
          : { kind: 'federated', modelId: model.id, name: model.name, visible: model.visible, collapsed: model.collapsed, loadedAt: model.loadedAt,
            sharedRtcOffset: chooseSharedRtcOffset(useViewerStore.getState().models.values()) }, {
            ...model.options, ...(index === 0 && scene.length > 1 ? { disableOptionalStreaming: true } : {}),
            ...(index > 0 ? { onModelRegistered: () => { joined.set(model.id, hideUntilConverged(model.id)); } } : {}),
            onLoadError: reopenOffers.onLoadError, supersessionExempt: newer.signal,
          });
        await reopening;
        if (takenOver()) return;
        const state = useViewerStore.getState(), reopened = state.models.get(model.id);
        if (!reopened || !loaded(reopened)) {
          if (index === 0) break; // the primary did not come back: no federated models without it
          continue;
        }
        // Then the frame converges, as after any federated add (#4897).
        const added = joined.get(model.id);
        if (added && !await convergeAfterAdd(added)) continue;
        if (takenOver()) return;
        // clearAllModels emptied the source tags; revision checks need them back (as realign-loaded-models does).
        if (model.sourceTag) state.setSourceTag(model.id, model.sourceTag);
        if (index === 0) {
          // Federated targets carry these; anchor selection and Refresh order models by loadedAt.
          state.updateModel(model.id, { loadedAt: model.loadedAt });
          if (reopened.name !== model.name) state.setModelName(model.id, model.name);
          if (model.collapsed) state.setModelCollapsed(model.id, true);
          if (!model.visible) state.setModelVisibility(model.id, false);
        }
      }
      restoreFailureUi(reopenOffers.current());
    } catch (error) {
      console.warn('[primaryReplacement] reopening the replaced scene failed:', error);
      if (!takenOver()) restoreFailureUi(reopenOffers.current());
    } finally {
      for (const added of joined.values()) endAdd(added);
      newer.stop();
      reopenOffers.stop();
    }
  };
}

