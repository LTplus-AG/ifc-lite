/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * First half of `Renderer.renderFrame`'s setup: what is visible, selected and
 * faded this frame, and the cache epochs those decide.
 * `renderer-frame-setup.ts` consumes the result.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { isEntityVisible } from './entity-visibility.js';
import type { GpuUploadOutcome } from './gpu-upload-guard.js';
import type { InteractionEffectsGovernor } from './interaction-effects-governor.js';
import { DEFAULT_GHOST_ALPHA } from './overlay-routing.js';
import type { RenderPipeline } from './pipeline.js';
import type { sourceFrustumFromRte } from './rte-frustum.js';
import type { Scene } from './scene.js';
import type { sectionExclusions } from './section-exclusions.js';
import type { SelectionHighlight, SelectionSnapshot } from './selection-highlight.js';
import type { MergedSelectionCoverage } from './selection-hydration.js';
import type { Mesh, RenderOptions } from './types.js';
import type { LastingVisibility, VisibilityEpochTracker } from './visibility-epoch.js';
import type { ResolvedVisualEnhancement, VisualEnhancementResolver } from './visual-enhancement.js';
import { XRayAlpha, type AlphaBatchLike, type XRayEpochTracker } from './xray-alpha.js';

export interface RendererFrameVisibilityHost<
    TPipeline extends Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout' | 'getBatchSelectionPipeline' | 'needsResize' | 'resize'> = RenderPipeline,
    TDevice = GPUDevice,
    TScene extends Pick<Scene, 'hasQueuedMeshes' | 'getColorOverrideGeneration' | 'dropAllPartialCaches' | 'getBatchedMeshes' | 'getTexturedMeshes' | 'getMeshes' | 'setInstancedVisibility' | 'setInstancedGhosting' | 'getColorOverrides'> = Scene,
> {
    readonly canvas: { readonly width: number; readonly height: number };
    readonly scene: TScene;
    readonly visualEnhancementResolver: Pick<VisualEnhancementResolver, 'resolve'>;
    readonly interactionEffects: Pick<InteractionEffectsGovernor, 'frame'>;
    readonly selection: Pick<SelectionSnapshot, 'update' | 'getVersion'>;
    readonly visibilityEpochs: Pick<VisibilityEpochTracker, 'update'>;
    readonly markerVisibility: Pick<LastingVisibility, 'changed'>;
    readonly xrayEpochs: Pick<XRayEpochTracker, 'update'>;
    readonly selectionHighlight: {
        resolve: (
            scene: TScene,
            input: Parameters<SelectionHighlight['resolve']>[1],
            createMesh: Parameters<SelectionHighlight['resolve']>[2],
            createMerged: Parameters<SelectionHighlight['resolve']>[3],
            gpu: { device: TDevice; pipeline: TPipeline; readonly table: ReturnType<typeof sectionExclusions>; onTableReady: () => void; onPipelineReady: () => void },
        ) => readonly Mesh[];
    };
    readonly raycastEngine: { readonly cornerMarkers: { set: (value: null) => void } };
    readonly pipeline: TPipeline | null;
    visibilityVersion: number; lastColorOverrideGen: number; xrayVersion: number;
    partialBatchEpoch: number; lastHadPartialSources: boolean;
    xrayAlpha: XRayAlpha | null; xrayAlphaEpoch: number;
    createMeshFromData: (piece: MeshData) => GpuUploadOutcome<unknown>;
    createMergedMeshes: (pieces: readonly MeshData[], merged: MergedSelectionCoverage) => boolean;
    ensureMeshResources: () => void; requestRender: () => void;
    getSectionExclusions: (device: TDevice) => ReturnType<typeof sectionExclusions>;
}

export interface PreparedRendererFrameVisibility {
    visualEnhancement: ResolvedVisualEnhancement; interacting: boolean; governorEffectsLive: boolean;
    hasIsolatedFilter: boolean; hasVisibilityFiltering: boolean;
    selectedId: number | null | undefined; selectedIds: Set<number> | undefined;
    selectedModelIndex: number | undefined; selectedExpressIds: ReadonlySet<number>;
    newVisibilityVersion: number; colorOverrideGen: number; partialEpochChanged: boolean; xrayActive: boolean;
    selectedMeshes: readonly Mesh[]; meshes: Mesh[]; xray: XRayAlpha;
    alphaForMesh: (expressId: number, fallback: number) => number;
    alphaForBatch: (batch: AlphaBatchLike, fallback: number) => number;
    colorOverrides: ReturnType<Scene['getColorOverrides']>;
}

export function prepareRendererFrameVisibility<
    TPipeline extends Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout' | 'getBatchSelectionPipeline' | 'needsResize' | 'resize'> = RenderPipeline,
    TDevice = GPUDevice,
    TScene extends Pick<Scene, 'hasQueuedMeshes' | 'getColorOverrideGeneration' | 'dropAllPartialCaches' | 'getBatchedMeshes' | 'getTexturedMeshes' | 'getMeshes' | 'setInstancedVisibility' | 'setInstancedGhosting' | 'getColorOverrides'> = Scene,
>(
    host: RendererFrameVisibilityHost<TPipeline, TDevice, TScene>,
    options: RenderOptions,
    device: TDevice,
    sourceCullFrustum: ReturnType<typeof sourceFrustumFromRte>,
): PreparedRendererFrameVisibility {
    const visualEnhancement = host.visualEnhancementResolver.resolve(options.visualEnhancement);
    // Post effects during interaction (orbit/pan/zoom) are governed
    // adaptively: they stay on while the interactive frame cadence holds
    // (the pass costs well under a ms on discrete/Apple GPUs at CSS
    // resolution) and degrade to the legacy effects-off behaviour only
    // on machines that measurably miss frames — integrated GPUs at large
    // canvases. See InteractionEffectsGovernor.
    const interacting = options.isInteracting === true;
    // Frames rendered while geometry is still streaming in carry upload
    // jank unrelated to steady-state cost — exclude them from the
    // governor's verdict so early navigation can't degrade a session.
    const timingUnstable = options.isStreaming === true || host.scene.hasQueuedMeshes();
    const governorEffectsLive = host.interactionEffects.frame(
        interacting, performance.now(), timingUnstable, options.interactionFrameIntervalMs ?? 0,
    );

    const hasHiddenFilter = Boolean(options.hiddenIds && options.hiddenIds.size > 0);
    const hasIsolatedFilter = options.isolatedIds !== null && options.isolatedIds !== undefined;
    const hasVisibilityFiltering = hasHiddenFilter || hasIsolatedFilter;

    // Build the selected-id set once per frame so the X-Ray override paths
    // can keep highlighted entities at full alpha without per-site checks.
    // Built BEFORE the epoch bookkeeping below, which consumes it: selection
    // decides which entities are exempt from fading, so it is an input to the
    // X-Ray split and must reach the sub-batch cache epoch.
    const selectedId = options.selectedId;
    const selectedIds = options.selectedIds;
    const selectedModelIndex = options.selectedModelIndex;
    const selectedExpressIds = host.selection.update(selectedId, selectedIds, options.isInteracting === true);
    const itemFilterExpressId = (options.selectedItemId !== undefined && selectedId !== undefined && selectedId !== null) ? selectedId : undefined;
    const itemFilterItemId = itemFilterExpressId !== undefined ? options.selectedItemId : undefined; // #4382

    // ─── Visibility / override epoch bookkeeping ────────────────────────
    // The tracker compares hide/isolate CONTENT against a snapshot, so both
    // in-place mutation of the caller's Set and a fresh identical Set per
    // frame behave correctly (see RenderOptions.hiddenIds). Bumping
    // `_visibilityVersion` invalidates the per-batch visibility cache.
    //
    // The partial sub-batch epoch must carry EVERYTHING that decides a
    // sub-batch's membership — hide/isolate, colour-override promotion, and
    // the X-Ray split incl. selection (#4129) — because
    // `getOrCreatePartialBatch`'s fast path returns the cached clone without
    // ever inspecting the id set it was handed. A missing input therefore
    // shows up as a stale subset on screen, not as an extra rebuild.
    const newVisibilityVersion = host.visibilityEpochs.update(options.hiddenIds, options.isolatedIds);
    const visibilityChanged = newVisibilityVersion !== host.visibilityVersion;
    host.visibilityVersion = newVisibilityVersion;
    // hide, isolate, model, class and storey all resolve here; a resting pointer runs no pick to retire them (#12126)
    if (host.markerVisibility.changed(newVisibilityVersion, options.hiddenIds, options.isolatedIds, options.restoreEvictedForCapture === true)) {
        host.raycastEngine.cornerMarkers.set(null);
    }
    const colorOverrideGen = host.scene.getColorOverrideGeneration();
    const xrayVersion = host.xrayEpochs.update(options, selectedExpressIds, host.selection.getVersion());
    const partialEpochChanged = visibilityChanged || colorOverrideGen !== host.lastColorOverrideGen || xrayVersion !== host.xrayVersion;
    if (partialEpochChanged) {
        host.lastColorOverrideGen = colorOverrideGen;
        host.xrayVersion = xrayVersion;
        host.partialBatchEpoch++;
    }

    // Every source of partial sub-batches is off (all-visible AND no X-Ray)
    // — release the clones wholesale, or ~model-sized VRAM stays pinned till
    // the next model reload (see `partial-batch-cache.ts`). Slots orphaned
    // WHILE X-Ray is still on are the narrower `retireUnusedAlphaSlots` case.
    const xrayActive = (options.transparencyOverrides?.size ?? 0) > 0 || options.ghostExceptIds != null;
    const hasPartialSources = hasVisibilityFiltering || xrayActive;
    if (host.lastHadPartialSources && !hasPartialSources) {
        host.scene.dropAllPartialCaches(true); // keeps evicted parents' last subsets: they may stand in (#9227)
    }
    host.lastHadPartialSources = hasPartialSources;

    // Resolve before snapshotting meshes: retire old copies and borrow only live textured buffers.
    const selectedMeshes = host.selectionHighlight.resolve(
        host.scene,
        {
            selected: selectedExpressIds, selectionVersion: host.selection.getVersion(),
            hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds, visibilityVersion: newVisibilityVersion,
            modelIndex: selectedModelIndex, itemFilterExpressId, itemFilterItemId,
            pool: host.scene.getBatchedMeshes().length > 0 || host.scene.getTexturedMeshes().length > 0,
        },
        (piece) => host.createMeshFromData(piece).ok,
        (pieces, merged) => host.createMergedMeshes(pieces, merged),
        {
            device, pipeline: host.pipeline!, get table() { return host.getSectionExclusions(device); },
            onTableReady: () => host.requestRender(), onPipelineReady: () => host.requestRender(),
        },
    );

    let meshes = host.scene.getMeshes();

    // Mirror hide/isolate onto the instanced occurrences (the flat path filters
    // its mesh list by hiddenIds/isolatedIds below; the instanced pass can't, so
    // it carries a per-instance hidden flag the shader discards on). Diffed → a
    // no-op when visibility is unchanged.
    host.scene.setInstancedVisibility(options.hiddenIds, options.isolatedIds);

    // X-Ray *context* mode (`ghostExceptIds`) feeds the same machinery, so it
    // routes through the transparent pipeline with no extra call sites — and
    // avoids building a Map over every element just to fade "the rest".
    const ghostAlpha = options.ghostAlpha ?? DEFAULT_GHOST_ALPHA;
    // X-Ray reaches the instanced pass too (#2606). Without this, ghosting
    // stopped at the flat geometry: on a model whose facade is instanced,
    // the user asked to fade the building and got a solid facade standing
    // in front of a ghosted interior.
    host.scene.setInstancedGhosting(options.ghostExceptIds ?? null, selectedExpressIds, ghostAlpha, options.transparencyOverrides);
    if (host.xrayAlpha === null || host.xrayAlphaEpoch !== host.partialBatchEpoch) {
        host.xrayAlpha = new XRayAlpha(options, selectedExpressIds);
        host.xrayAlphaEpoch = host.partialBatchEpoch;
    }
    const xray = host.xrayAlpha;
    const alphaForMesh = (expressId: number, fallback: number): number => xray.forEntity(expressId, fallback);
    const alphaForBatch = (batch: AlphaBatchLike, fallback: number): number => xray.forBatch(batch, fallback);

    // Lens / Pset color overrides: when an entity has an override, force
    // its base draw through the opaque pipeline (unless the user faded it,
    // #13179), where the colour table paints it (#6076), or an entity whose default
    // pipeline is transparent (IfcSpace, IfcOpeningElement, glass, …)
    // would never show it. See issue #677. Pure routing decision lives in
    // overlay-routing.ts and is unit-tested there.
    const colorOverrides = host.scene.getColorOverrides();

    // Ensure all existing meshes have GPU resources
    host.ensureMeshResources();

    // Frustum culling (if enabled and spatial index available)
    if (options.enableFrustumCulling && options.spatialIndex) {
        try {
            const visibleIds = new Set(options.spatialIndex.queryFrustum(sourceCullFrustum));
            meshes = meshes.filter(mesh => visibleIds.has(mesh.expressId));
        } catch (error) {
            // Fallback: render all meshes if frustum culling fails
            console.warn('Frustum culling failed:', error);
        }
    }

    // Visibility filtering. Shares `isEntityVisible` with the instanced pass
    // and with the Cesium world view, which renders through its own glTF
    // pipeline and so cannot inherit this filter for free (#2578).
    if ((options.hiddenIds && options.hiddenIds.size > 0) || options.isolatedIds != null) {
        meshes = meshes.filter(mesh => isEntityVisible(mesh.expressId, options.hiddenIds, options.isolatedIds));
    }

    // Resize depth texture if needed
    if (host.pipeline!.needsResize(host.canvas.width, host.canvas.height)) {
        host.pipeline!.resize(host.canvas.width, host.canvas.height);
    }

    return {
        visualEnhancement, interacting, governorEffectsLive, hasIsolatedFilter, hasVisibilityFiltering,
        selectedId, selectedIds, selectedModelIndex, selectedExpressIds, newVisibilityVersion,
        colorOverrideGen, partialEpochChanged, xrayActive, selectedMeshes, meshes, xray,
        alphaForMesh, alphaForBatch, colorOverrides,
    };
}
