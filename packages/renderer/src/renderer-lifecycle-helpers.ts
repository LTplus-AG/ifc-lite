/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Authored-owner staging, overlay theme repainting, external tile-layer wiring,
 * and GPU teardown helpers that `Renderer` and its base classes
 * (`renderer-layer-*.ts`) call.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import type { Picker } from './picker.js';
import type { ExternalTileLayer } from './external-tile-layer.js';
import type { OverlayTheme } from './overlay-theme.js';
import { remapOverrideColors } from './scene-derived-batches.js';
import { rendererDeviceLostError } from './device-recovery.js';

interface Destroyable {
    destroy(): void;
}

interface TileLayerHandle extends Destroyable {
    getResidentGpuBytes(): number;
}

interface SelectionColorPipeline {
    readonly selectionColorUniform: { update(rgba: OverlayTheme['selection']): void };
}

export interface RendererOwnerHost<TPipeline = RenderPipeline, TDevice = GPUDevice> {
    readonly deviceLost: boolean;
    readonly device: { isInitialized(): boolean; getDevice(): TDevice };
    readonly pipeline: TPipeline | null;
    readonly scene: {
        prepareAuthoredOwner(
            parts: readonly MeshData[],
            device: TDevice,
            pipeline: TPipeline,
        ): { commit: () => void; dispose: () => void };
    };
    refreshPlacementBounds(): void;
    invalidateBVHCache(): void;
    requestRender(): void;
}

export interface RendererThemeHost<
    TPipeline extends SelectionColorPipeline = RenderPipeline,
    TDevice = GPUDevice,
> {
    readonly previous: OverlayTheme;
    readonly theme: OverlayTheme;
    getPipeline(): TPipeline | null;
    readonly overlays: { setTheme(theme: OverlayTheme): void };
    readonly scene: {
        getColorOverrides(): ReadonlyMap<number, readonly [number, number, number, number]> | null;
        setColorOverrides(
            overrides: Map<number, [number, number, number, number]>,
            device: TDevice,
            pipeline: TPipeline,
        ): void;
    };
    getGPUDevice(): TDevice | null;
    requestRender(): void;
}

export interface RendererTileLayerHost<TLayer extends TileLayerHandle = ExternalTileLayer> {
    getCurrent(): TLayer | null;
    setCurrent(layer: TLayer | null): void;
    getParkedPipeline(): Destroyable | null;
    readonly scene: { setExternalGpuBytesProvider(provider: (() => number) | null): void };
    setLiveRendering(enabled: boolean): Promise<boolean>;
    requestRender(): void;
}

export interface RendererTeardownHost {
    readonly clearScene: boolean;
    isDestroyed(): boolean;
    readonly scene: {
        setQuantizedBatches(enabled: boolean): void;
        setExternalGpuBytesProvider(provider: (() => number) | null): void;
    };
    readonly selectionHighlight: { clear(): void };
    bumpLiveTicket(): void;
    getParkedPipeline(): Destroyable | null;
    clearParkedPipeline(): void;
    getPipeline(): Destroyable | null;
    clearPipeline(): void;
    readonly gpuTessellation: { reset(): void };
    getPicker(): Destroyable | null;
    clearPicker(): void;
    readonly pickingManager: { setPicker(picker: Picker | null): void };
    getDepthProbe(): Destroyable | null;
    clearDepthProbe(): void;
    getPostPasses(): Destroyable | null;
    clearPostPasses(): void;
    getRasterResolve(): Destroyable | null;
    clearRasterResolve(): void;
    readonly hoverMeshes: { release(): void };
    readonly hoverBatches: { clear(): void };
    readonly entityLayers: { clear(): void };
    getSkyPass(): Destroyable | null;
    clearSkyPass(): void;
    getShadowPass(): Destroyable | null;
    clearShadowPass(): void;
    readonly drawStream: Destroyable;
    getExternalTileLayer(): Destroyable | null;
    clearExternalTileLayer(): void;
    readonly overlays: Destroyable;
    readonly referenceImages: Destroyable;
    getPointCloudNextHandleId(): number;
    setPointCloudNextHandleId(next: number): void;
    bumpPointCloudStreamEpoch(): void;
    getPointCloudRenderer(): { readonly handleIds?: { current(): number }; clear(): void } | null;
    clearPointCloudRenderer(): void;
    readonly pickSources: { noteEmbeddedChanged(assets: readonly never[]): void };
    getDeviationComputer(): Destroyable | null;
    readonly gaussianLayer: { release(clearScene: boolean, destroyed: boolean): void };
    readonly raycastEngine: { clearCaches(): void };
    readonly device: Destroyable;
    releaseGpuTiming(): void;
    notifyLiveExit(): void;
    cancelQuantizedProbe(): void;
}

/** Stage one new authored owner and return commit/dispose handles. */
export function prepareRendererAuthoredOwner<TPipeline = RenderPipeline, TDevice = GPUDevice>(
    host: RendererOwnerHost<TPipeline, TDevice>,
    parts: readonly MeshData[],
): { commit: () => void; dispose: () => void } {
    if (host.deviceLost || !host.device.isInitialized() || !host.pipeline) {
        throw host.deviceLost ? rendererDeviceLostError() : new Error('Renderer is not initialized.');
    }
    const prepared = host.scene.prepareAuthoredOwner(parts, host.device.getDevice(), host.pipeline);
    return {
        commit: () => {
            prepared.commit();
            host.refreshPlacementBounds();
            host.invalidateBVHCache();
            host.requestRender();
        },
        dispose: prepared.dispose,
    };
}

/** Validate textured owner requirements and stage through the provided `prepareAuthored` delegate. */
export function prepareRendererTexturedOwner(
    prepareAuthored: (parts: readonly MeshData[]) => { commit: () => void; dispose: () => void },
    mesh: MeshData,
): { commit: () => void; dispose: () => void } {
    if (!mesh.uvs || !(mesh.texture || (mesh.textureRef && mesh.textureBitmap))) {
        throw new Error('A new textured owner requires an image and UVs.');
    }
    return prepareAuthored([mesh]);
}

/** Apply overlay theme updates and repaint any installed clash-pair color overrides (#5490). */
export function applyRendererOverlayTheme<
    TPipeline extends SelectionColorPipeline = RenderPipeline,
    TDevice = GPUDevice,
>(host: RendererThemeHost<TPipeline, TDevice>): void {
    host.getPipeline()?.selectionColorUniform.update(host.theme.selection);
    host.overlays.setTheme(host.theme);
    const installed = host.scene.getColorOverrides();
    const repainted = installed && remapOverrideColors(installed, [
        [host.previous.clashA, host.theme.clashA],
        [host.previous.clashB, host.theme.clashB],
    ]);
    const device = host.getGPUDevice();
    const pipeline = host.getPipeline();
    if (repainted && device && pipeline) {
        host.scene.setColorOverrides(repainted, device, pipeline);
        host.requestRender();
    }
}

/** Install or replace the external tile layer and sync scene GPU byte accounting. */
export function replaceRendererExternalTileLayer<TLayer extends TileLayerHandle = ExternalTileLayer>(
    host: RendererTileLayerHost<TLayer>,
    layer: TLayer | null,
): void {
    if (layer && host.getParkedPipeline()) void host.setLiveRendering(false);
    // Read live after setLiveRendering(false) so any layer installed synchronously
    // by a live-exit listener is destroyed before replacement.
    const current = host.getCurrent();
    if (current && current !== layer) {
        current.destroy();
    }
    host.setCurrent(layer);
    host.scene.setExternalGpuBytesProvider(layer ? () => layer.getResidentGpuBytes() : null);
    host.requestRender();
}

/**
 * Release every GPU object owned by the renderer without invalidating an
 * in-flight init. Every mutable handle is read lazily through getters so
 * synchronous reentrancy from `notifyLiveExit()` cannot leak intermediate
 * resources or lose the `pointCloudNextHandleId` watermark.
 */
export function teardownRendererResources(host: RendererTeardownHost): void {
    host.releaseGpuTiming();
    host.selectionHighlight.clear();
    host.bumpLiveTicket();
    host.getParkedPipeline()?.destroy();
    host.clearParkedPipeline();
    host.notifyLiveExit();
    host.getPipeline()?.destroy();
    host.clearPipeline();
    host.gpuTessellation.reset();
    host.cancelQuantizedProbe();
    host.scene.setQuantizedBatches(false);

    // Clear PickingManager's reference too so stray clicks cannot drive a destroyed picker (#1901).
    host.getPicker()?.destroy();
    host.clearPicker();
    host.pickingManager.setPicker(null);
    host.getDepthProbe()?.destroy();
    host.clearDepthProbe();

    host.getPostPasses()?.destroy();
    host.clearPostPasses();
    host.getRasterResolve()?.destroy();
    host.clearRasterResolve();
    host.hoverMeshes.release();
    host.hoverBatches.clear();
    host.entityLayers.clear();
    host.getSkyPass()?.destroy();
    host.clearSkyPass();
    host.getShadowPass()?.destroy();
    host.clearShadowPass();
    host.drawStream.destroy();
    host.getExternalTileLayer()?.destroy();
    host.clearExternalTileLayer();
    host.scene.setExternalGpuBytesProvider(null);

    host.overlays.destroy();
    host.referenceImages.destroy();

    const pointCloudRenderer = host.getPointCloudRenderer();
    host.setPointCloudNextHandleId(pointCloudRenderer?.handleIds?.current() ?? host.getPointCloudNextHandleId());
    host.bumpPointCloudStreamEpoch();
    pointCloudRenderer?.clear();
    host.pickSources.noteEmbeddedChanged([]);
    host.clearPointCloudRenderer();

    // Done before device.destroy() so GPU calls inside destroy() still see a valid device.
    host.getDeviationComputer()?.destroy();
    host.gaussianLayer.release(host.clearScene, host.isDestroyed());
    host.raycastEngine.clearCaches();

    host.device.destroy();
}
