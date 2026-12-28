/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isFeatureEnabled } from '@/lib/features';
import { useMemo } from 'react';
import { useStreamingThrottled } from '@/hooks/useStreamingThrottled';
import { sameModelsExceptGeometry } from '@/lib/streaming-refresh';
import { Boxes, CheckCircle2, AlertCircle, Layers } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { Separator } from '@/components/ui/separator';
import { PlainButton } from '@/components/ui/plain-button';
import { formatNumber } from '@/lib/utils';
import { resolveEntityRef, useViewerStore } from '@/store';
import { selectActiveLoadProgress, selectLoadCanceller } from '@/store/slices/loadingSlice';
import { useTranslation } from '@/i18n';
import { useIfc } from '@/hooks/useIfc';
import { useWebGPU } from '@/hooks/useWebGPU';
import { useViewportStatusSummary } from '@/hooks/useViewportStatusSummary';
import { FlavorIndicator } from '@/components/extensions/FlavorIndicator';
import { StatusBarWorkspaceChip } from './StatusBarWorkspaceChip';
import { AgentBridgeStatusSlot } from '@/components/agent-bridge/AgentBridgeStatusSlot';
import { ActivityTrayButton } from './activity/ActivityTray';
import { FpsMemoryStats, TriangleCount } from './PerformanceStats';
import { sharedEffectivePhysicalEntityIds } from '@/lib/physical-objects';
import { collectMeshedIds, countShapedObjects, sharedMeshedIds, createShapePredicate } from '@/lib/object-count';
import { useLoadWindowHold } from '@/hooks/loadWindow';
import { ownedAggregationRelationships } from '@/utils/entity-ownership';
import type { IfcDataStore } from '@ifc-lite/parser';
import { toGlobalIdFromModels } from '@/store/globalId';
import { getUnboundedStreamingModel } from '@/store/unboundedStreaming';
import type { EntityRef } from '@/store/types';
import { getLegacyMutationView } from '@/sdk/adapters/model-compat';
import { isStoreyLikeSpatialTypeName } from '@ifc-lite/data';
import { effectiveContextType } from './EntityContextMenu.effective-selection';
import { storeyContents } from '@/store/basketVisibleSet.refs';
import { shownPhase } from '@/lib/file-opening-text';

/** One loaded model's store paired with the geometry produced from it. */
interface CountedModel {
  modelId: string;
  store: IfcDataStore;
  meshedIds: ReadonlySet<number>;
  geometryReady: boolean;
}

export function StatusBar() {
  const { t } = useTranslation();
  const { loading, geometryResult, ifcDataStore, models } = useIfc();
  const progress = useViewerStore(selectActiveLoadProgress);
  const selectedStoreys = useViewerStore((s) => s.selectedStoreys);
  const activeStorey = useViewerStore((s) => s.activeStorey);
  const selectedEntities = useViewerStore((s) => s.selectedEntities);
  const activeStreamCanceller = useViewerStore(selectLoadCanceller);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const showPerformanceStats = useViewerStore((s) => s.showPerformanceStats);
  const webgpu = useWebGPU();
  // The storey pill and the hidden/ghosted count moved here from
  // `ViewportOverlays` (#5504, charter #5478 item 22); mobile keeps its own
  // copy since it has no status bar (`ViewerLayout.tsx`'s
  // `{!isMobile && <StatusBar />}`).
  const { storeyNames, objectCounts } = useViewportStatusSummary();

  // Every model whose objects this bar speaks for, paired with its own
  // geometry. Federated models each carry their own store and meshes; legacy
  // single-model mode has one pair on the top-level hook.
  // Held while geometry streams (#6411): every publish is a new `models` Map
  // and the count below walks every mesh, twice a second on a large load.
  // Only geometry is held; metadata or a model change passes at once.
  const countSource = useStreamingThrottled(useMemo(
    () => ({ models, ifcDataStore, geometryResult }),
    [models, ifcDataStore, geometryResult],
  ), (held, next) => held.ifcDataStore === next.ifcDataStore && sameModelsExceptGeometry(held.models, next.models));
  // A model that is loading is left out until the load settles (loadWindow.ts):
  // its walk ran inside the drain and finalize that end the load. A model that
  // had settled before keeps its count while another model loads.
  const loadHold = useLoadWindowHold();
  // A streamed model keeps no entity lists or meshes to count, so it never settles into a number.
  const streaming = getUnboundedStreamingModel(models);
  const { countedModels, heldModels } = useMemo<{ countedModels: CountedModel[]; heldModels: number }>(() => {
    const { models, ifcDataStore, geometryResult } = countSource;
    if (models.size > 0) {
      const out: CountedModel[] = [];
      let held = 0;
      const resolveInModel = useViewerStore.getState().resolveGlobalIdInModel;
      for (const model of models.values()) {
        // Held first: a model that is loading has no store yet, and must still show the dash, not a 0.
        if (loadHold.isHeld(model.id)) { held++; continue; }
        if (!model.ifcDataStore || model.isUnboundedStreaming) continue;
        const toLocalId = (id: number): number => {
          const ref = resolveInModel(model.id, id);
          return ref?.expressId ?? id;
        };
        out.push({
          modelId: model.id,
          store: model.ifcDataStore,
          // Without an id offset the drawn ids are the model's own: share the hierarchy's scan of them.
          meshedIds: model.geometryResult && model.idOffset === 0
            ? sharedMeshedIds(model.geometryResult) : collectMeshedIds(model.geometryResult, toLocalId),
          geometryReady: model.geometryResult != null,
        });
      }
      return { countedModels: out, heldModels: held };
    }
    if (loadHold.isHeld('legacy')) return { countedModels: [], heldModels: 1 };
    if (!ifcDataStore) return { countedModels: [], heldModels: 0 };
    return { countedModels: [{
      modelId: 'legacy',
      store: ifcDataStore,
      meshedIds: geometryResult ? sharedMeshedIds(geometryResult) : new Set<number>(),
      geometryReady: geometryResult != null,
    }], heldModels: 0 };
  }, [countSource, loadHold]);
  // Nothing settled to count yet: a dash, never a provisional 0.
  const countPending = heldModels > 0 && countedModels.length === 0;

  // PERF: `state.models` is a NEW Map on every streaming batch commit
  // (`appendGeometryBatch` in dataSlice.ts rebuilds it to swap one model's
  // geometryResult), so nothing memoised on it survives a stream. A model's
  // `ifcDataStore` identity IS stable across those commits, so the expensive
  // half — the schema walk over the whole effective entity set — is shared per
  // store, view and mutation version with the viewport summary and the model
  // metadata panel (NEW-4). Streaming only reruns the cheap mesh-set lookup;
  // an edit invalidates the physical-id set.
  const physicalIdsByModel = useMemo(() => {
    const result = new Map<string, ReadonlySet<number>>();
    for (const { modelId, store } of countedModels) {
      const view = models.size > 0 ? mutationViews.get(modelId) ?? null
        : getLegacyMutationView(mutationViews) ?? null;
      result.set(modelId, sharedEffectivePhysicalEntityIds(store, view, mutationVersion));
    }
    return result;
  }, [countedModels, models.size, mutationViews, mutationVersion]);
  const totalObjects = useMemo(() => {
    let total = 0;
    for (const { modelId, store, meshedIds, geometryReady } of countedModels) {
      const physicalIds = physicalIdsByModel.get(modelId) ?? new Set<number>();
      const view = models.size > 0 ? mutationViews.get(modelId) ?? null
        : getLegacyMutationView(mutationViews) ?? null;
      total += countShapedObjects(physicalIds, {
        relationships: ownedAggregationRelationships(store, view),
        meshedIds,
        geometryReady,
      });
    }
    return total;
  }, [countedModels, models.size, mutationViews, physicalIdsByModel]);

  // `selectedStoreys` can contain legacy/local ids from HierarchyPanel or
  // renderer/global ids from other store clients. Resolve global ids through
  // the canonical federation helper. For local ids, the model-aware
  // `activeStorey` disambiguates a single row and `selectedEntities` preserves
  // every constituent of a unified row whose local ids collide.
  //
  // `byStorey` is the raw relationship membership (contained elements, and
  // those the storey aggregates that nothing contains) — no schema filter and
  // no geometry filter — so counting its length answered a different question
  // from every other "objects" number in the app, and a
  // storey holding a group-artifact proxy with `Representation = $` read one
  // higher than the trees (#4655).
  const visibleElements = useMemo(() => {
    if (selectedStoreys.size === 0) return totalObjects;
    const modelsById = new Map(countedModels.map((model) => [model.modelId, model]));
    const selectedRefs = new Map<string, EntityRef>();
    const addStoreyRef = (ref: EntityRef): boolean => {
      const model = modelsById.get(ref.modelId);
      if (!model?.store.spatialHierarchy) return false;
      const view = models.size > 0 ? mutationViews.get(ref.modelId) ?? null
        : getLegacyMutationView(mutationViews) ?? null;
      if (view?.isDeleted(ref.expressId) ||
        !isStoreyLikeSpatialTypeName(effectiveContextType(model.store, view, ref.expressId))) return false;
      selectedRefs.set(`${ref.modelId}:${ref.expressId}`, ref);
      return true;
    };
    const selectionMatchesRef = (selection: number, ref: EntityRef): boolean =>
      selection === ref.expressId ||
      selection === toGlobalIdFromModels(models, ref.modelId, ref.expressId);

    for (const storeyId of selectedStoreys) {
      const explicitRefs = selectedEntities.filter((ref) => selectionMatchesRef(storeyId, ref));
      let addedExplicitRef = false;
      for (const ref of explicitRefs) {
        if (addStoreyRef(ref)) addedExplicitRef = true;
      }
      if (addedExplicitRef) continue;
      if (activeStorey && selectionMatchesRef(storeyId, activeStorey) && addStoreyRef(activeStorey)) {
        continue;
      }
      if (addStoreyRef(resolveEntityRef(storeyId))) continue;
      // Legacy/raw selection with no model-aware companion. Preserve the old
      // fallback, but include every matching model rather than silently taking
      // the first colliding local id.
      for (const model of countedModels) {
        addStoreyRef({ modelId: model.modelId, expressId: storeyId });
      }
    }

    const predicates = new Map<string, (expressId: number) => boolean>();
    let count = 0;
    for (const { modelId, expressId: storeyId } of selectedRefs.values()) {
      const owner = modelsById.get(modelId);
      if (!owner) continue;
      const view = models.size > 0 ? mutationViews.get(modelId) ?? null
        : getLegacyMutationView(mutationViews) ?? null;
      const storeyElements = storeyContents(owner.store, view, storeyId);
      let hasShape = predicates.get(modelId);
      if (!hasShape) {
        hasShape = createShapePredicate({
          relationships: ownedAggregationRelationships(owner.store, view),
          meshedIds: owner.meshedIds,
          geometryReady: owner.geometryReady,
        });
        predicates.set(modelId, hasShape);
      }
      const physicalIds = physicalIdsByModel.get(modelId);
      for (const expressId of storeyElements) {
        if (physicalIds?.has(expressId) && hasShape(expressId)) count++;
      }
    }
    // A selection naming no storey this session can resolve says nothing about
    // the model — fall back to the whole-model total. A storey that resolves
    // and genuinely holds no objects reports 0, which is the answer.
    return selectedRefs.size > 0 ? count : totalObjects;
    // An edit in place reaches this through `physicalIdsByModel`, which is rebuilt on every mutation version.
  }, [selectedStoreys, activeStorey, selectedEntities, countedModels, models, mutationViews, physicalIdsByModel, totalObjects]);

  return (
    <footer className="h-7 px-3 border-t border-divider bg-panel flex items-center justify-between text-xs text-muted-foreground">
      {/* Left: Status */}
      <div className="flex items-center gap-3">
        {/* The viewport card owns the explanation and Retry (#5851).
            The preview can release the foreground spinner before indexing ends (#14726). */}
        {loading ? (
          <span className="text-primary">{(progress && shownPhase(progress, t)) || t('shellChrome.statusBar.loadingFallback')}</span>
        ) : streaming?.loadState === 'error' ? (
          <span>{t('resultStatus.failed')}</span>
        ) : streaming?.metadataLoadState === 'bootstrapping' ? (
          <span className="text-primary">{t('fileOpening.phase.unboundedBuildingIndex')}</span>
        ) : (
          <span>{t('shellChrome.statusBar.ready')}</span>
        )}
        {/* Cancel: shown while a model load (#5849) or point-cloud stream
            has published a canceller; the loading card uses the same selector.
            `h-6` keeps the 24px target minimum (WCAG 2.5.8, #5826) inside
            the 28px bar; `py-0.5` on the 14px label made it 20px (#8802). */}
        {activeStreamCanceller && (
          <PlainButton
            onClick={() => activeStreamCanceller()}
            className="inline-flex h-6 items-center px-2 rounded border border-destructive/40 text-destructive text-2xs uppercase tracking-wider hover:bg-destructive hover:text-destructive-foreground"
            title={t('shellChrome.statusBar.cancelStreamTitle')}
          >
            {t('common.cancel')}
          </PlainButton>
        )}

        {/* Storey pill — moved from `ViewportOverlays` (#5504). Passive, so a
            model with no storey selection carries no extra chrome. */}
        {storeyNames && storeyNames.length > 0 && (
          <>
            <Separator orientation="vertical" className="h-3.5" />
            <div className="flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-primary" />
              <span className="font-medium text-foreground">
                {storeyNames.length === 1
                  ? storeyNames[0]
                  : t('viewportLighting.overlays.storeyCount', { count: storeyNames.length })}
              </span>
            </div>
          </>
        )}

        {/* Hidden/ghosted count — moved from `ViewportOverlays` (#5504).
            Reports what is WITHHELD, not a ratio: see that component's
            history for why. */}
        {(objectCounts.hidden > 0 || objectCounts.ghosted > 0) && (
          <>
            <Separator orientation="vertical" className="h-3.5" />
            <span className="tabular-nums">
              {[
                objectCounts.hidden > 0 && t('shellChrome.statusBar.hiddenCount', { count: objectCounts.hidden }),
                objectCounts.ghosted > 0 && t('shellChrome.statusBar.ghostedCount', { count: objectCounts.ghosted }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </>
        )}
      </div>

      {/* Center: Model Stats */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-1.5">
          <Boxes className="h-3.5 w-3.5" />
          {/* A dash until the load settles, never a provisional 0. Tabular figures and a
              minimum width wide enough for the dash and a typical count, so the
              dash-to-number swap does not shift the bar; a long count (for example
              "1 / 1,000,000") still widens it. */}
          <span className="inline-block min-w-24 tabular-nums" data-testid="status-element-count" aria-busy={countPending || undefined}
            title={streaming ? t('properties.modelMetadata.trianglesStreaming') : undefined}>
            {countPending || streaming ? '—' : formatNumber(visibleElements)}
            {selectedStoreys.size > 0 && totalObjects !== visibleElements && (
              <span className="opacity-60"> / {formatNumber(totalObjects)}</span>
            )}
            {' '}{t('shellChrome.statusBar.elementsCount', { count: visibleElements })}
          </span>
        </div>

        {showPerformanceStats && (
          <>
            <Separator orientation="vertical" className="h-3.5" />
            <TriangleCount models={models} geometryResult={geometryResult} />
          </>
        )}
      </div>

      {/* Right: Performance */}
      <div className="flex items-center gap-3">
        {showPerformanceStats && (
          <>
            <FpsMemoryStats />
            <Separator orientation="vertical" className="h-3.5" />
          </>
        )}

        <div className="flex items-center gap-1">
          {webgpu.checking ? (
            <Spinner size="sm" className="text-muted-foreground" />
          ) : webgpu.supported ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-foreground" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 text-foreground" />
          )}
          <span className={!webgpu.supported && !webgpu.checking ? 'text-destructive' : ''}>
            {t(
              webgpu.checking
                ? 'shellChrome.statusBar.webgpuChecking'
                : webgpu.supported
                  ? 'shellChrome.statusBar.webgpuLabel'
                  : 'shellChrome.statusBar.noWebgpuLabel',
            )}
          </span>
        </div>

        <Separator orientation="vertical" className="h-3.5" />

        <AgentBridgeStatusSlot />
        <StatusBarWorkspaceChip />
        <ActivityTrayButton />
        {isFeatureEnabled('automate.extensions') && (
          <FlavorIndicator onClick={() => useViewerStore.getState().setFlavorDialogRequested(true)} />
        )}

        <Separator orientation="vertical" className="h-3.5" />

        <span>{t('shellChrome.statusBar.appVersion', { version: __APP_VERSION__ })}</span>
      </div>

    </footer>
  );
}
