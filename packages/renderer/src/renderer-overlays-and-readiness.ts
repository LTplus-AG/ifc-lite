/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Overlay forwarding, GPU-instancing toggle, section-plane frame queries,
 * readiness/device gating, color-frame capture gating, and destroy lifecycle
 * extracted from `Renderer`.
 */

import type { WebGPUDevice } from './device.js';
import type { RenderPipeline } from './pipeline.js';
import type { RendererColorFrame, requestRendererColorFrame } from './renderer-color-readback.js';
import type { RendererOverlays } from './renderer-overlays.js';
import type { Scene } from './scene.js';
import type { LineVertices } from './section-2d-line-buffer.js';
import type { CutPolygon2D, DrawingLine2D, LineOverlayChannel, LineOverlayOptions } from './section-2d-overlay.js';
import type { resolveSectionPlaneFrames, SectionFrameInput, SectionPlaneFrame } from './section-plane-frames.js';
import type { SymbolicFillInput, SymbolicTextInput } from './symbolic-overlay-pipelines.js';

export interface RendererGpuInstancingHost {
    readonly scene: Pick<Scene, 'setGpuInstancing'>;
    requestRender: () => void;
}

/**
 * Toggle GPU-driven instancing (`gpu-instance-pool.ts`).
 * Requests a render before delegating to `scene.setGpuInstancing` (which
 * returns `false` when instanced geometry already exists).
 */
export function setRendererGpuInstancing(
    host: RendererGpuInstancingHost,
    enabled: boolean,
    minOccurrences = 0,
): boolean {
    host.requestRender();
    return host.scene.setGpuInstancing(enabled, minOccurrences);
}

/**
 * Upload 2D section drawing data for 3D overlay rendering (cardinal-axis or
 * custom-plane basis, #243).
 */
export function uploadRendererSection2DOverlay(
    overlays: Pick<RendererOverlays, 'uploadSection2DOverlay'>,
    polygons: CutPolygon2D[],
    lines: DrawingLine2D[],
    axis: 'down' | 'front' | 'side',
    position: number,
    sectionRange?: { min?: number; max?: number },
    flipped: boolean = false,
    customPlane?: {
        origin: [number, number, number];
        tangent: [number, number, number];
        bitangent: [number, number, number];
    },
    planeId?: string,
): void {
    overlays.uploadSection2DOverlay(polygons, lines, axis, position, sectionRange, flipped, customPlane, planeId);
}

/** Clear the primary 2D section overlay or a named extra cutting plane (#7545). */
export function clearRendererSection2DOverlay(
    overlays: Pick<RendererOverlays, 'clearSection2DOverlay'>,
    planeId?: string,
): void {
    overlays.clearSection2DOverlay(planeId);
}

/**
 * Resolve every section plane's world frame (#7545) from the last rendered
 * section bounds/rotation and optional caller-supplied plane overrides.
 */
export function getRendererSectionPlaneFrames(
    sectionFrameInput: SectionFrameInput | null,
    planes: Pick<SectionFrameInput, 'primary' | 'extras'> | undefined,
    resolveFrames: typeof resolveSectionPlaneFrames,
): SectionPlaneFrame[] {
    return sectionFrameInput
        ? resolveFrames(planes ? { ...sectionFrameInput, ...planes } : sectionFrameInput)
        : [];
}

/** Clear extra cutting-plane caps whose id is not listed in `keep` (#7545). */
export function clearRendererSection2DExtraOverlays(
    overlays: Pick<RendererOverlays, 'clearSection2DExtraOverlays'>,
    keep: readonly string[] = [],
): void {
    overlays.clearSection2DExtraOverlays(keep);
}

/**
 * Set or clear (`null`) one standalone 3D line overlay channel.
 * `annotation` (#653) and `alignment` grow scene bounds; `grid` (#967) and
 * `dxf` (#2043) are reference layers that do not.
 */
export function setRendererLineOverlay(
    overlays: Pick<RendererOverlays, 'setLineOverlay'>,
    channel: LineOverlayChannel,
    vertices: LineVertices | null,
    options?: LineOverlayOptions,
): void {
    overlays.setLineOverlay(channel, vertices, options);
}

/** Show or clear (`null`) the wireframe AABB clash-overlap box (#1277, #5490). */
export function setRendererClashOverlapBox(
    overlays: Pick<RendererOverlays, 'setClashOverlapBox'>,
    box: { min: [number, number, number]; max: [number, number, number]; color?: [number, number, number, number] } | null,
): void {
    overlays.setClashOverlapBox(box);
}

/** Show or clear (`null`) 3D clash contact line segments. */
export function setRendererClashContactLines(
    overlays: Pick<RendererOverlays, 'setClashContactLines'>,
    lines: { vertices: LineVertices; color?: [number, number, number, number] } | null,
): void {
    overlays.setClashContactLines(lines);
}

/** Show or clear (`null`) the opaque clash true-intersection solid mesh. */
export function setRendererClashIntersectionSolid(
    overlays: Pick<RendererOverlays, 'setClashIntersectionSolid'>,
    solid: { positions: Float32Array | Float64Array; origin?: [number, number, number]; indices: Uint32Array; color?: [number, number, number, number] } | null,
): void {
    overlays.setClashIntersectionSolid(solid);
}

/** Upload filled IfcAnnotation regions for the symbolic overlay (#653). */
export function uploadRendererAnnotationFills3D(
    overlays: Pick<RendererOverlays, 'uploadAnnotationFills3D'>,
    fills: readonly SymbolicFillInput[],
): void {
    overlays.uploadAnnotationFills3D(fills);
}

/** Upload IfcAnnotation text labels for the symbolic overlay (#653). */
export function uploadRendererAnnotationTexts3D(
    overlays: Pick<RendererOverlays, 'uploadAnnotationTexts3D'>,
    texts: readonly SymbolicTextInput[],
): void {
    overlays.uploadAnnotationTexts3D(texts);
}

/** Check whether the 2D section overlay currently holds geometry to render. */
export function hasRendererSection2DOverlay(
    overlays: Pick<RendererOverlays, 'hasSection2DOverlay'>,
): boolean {
    return overlays.hasSection2DOverlay();
}

export interface RendererReadinessStateHost<TPipeline = RenderPipeline> {
    readonly device: Pick<WebGPUDevice, 'isInitialized' | 'getDevice'>;
    isReadyFlag: () => boolean;
    isDeviceLost: () => boolean;
    getPipeline: () => TPipeline | null;
}

/**
 * Check if the renderer is initialized and usable.
 * Requires `ready` (clears synchronously on `init()`), `!deviceLost` (a lost
 * device stays initialized while becoming unusable), `device.isInitialized()`,
 * and a live pipeline.
 */
export function isRendererReady<TPipeline = RenderPipeline>(
    host: RendererReadinessStateHost<TPipeline>,
): boolean {
    return host.isReadyFlag()
        && !host.isDeviceLost()
        && host.device.isInitialized()
        && host.getPipeline() !== null;
}

/**
 * Return the active `GPUDevice`, or `null` when uninitialized or device-lost
 * so callers never attempt uploads on a zombie device.
 */
export function getRendererGPUDevice(
    host: Pick<RendererReadinessStateHost, 'device' | 'isDeviceLost'>,
): GPUDevice | null {
    if (!host.device.isInitialized() || host.isDeviceLost()) {
        return null;
    }
    return host.device.getDevice();
}

export interface RendererColorFrameCaptureHost {
    readonly device: Pick<WebGPUDevice, 'isInitialized'>;
    isDestroyed: () => boolean;
    isDeviceLost: () => boolean;
    requestRender: () => void;
}

/** Capture the next submitted frame's bounded color pixels when the renderer is live. */
export function captureRendererColorFrame(
    owner: object,
    host: RendererColorFrameCaptureHost,
    diagnostic: boolean,
    requestFrame: typeof requestRendererColorFrame,
): Promise<RendererColorFrame | null> {
    return requestFrame(
        owner,
        !host.isDestroyed() && !host.isDeviceLost() && host.device.isInitialized(),
        () => host.requestRender(),
        diagnostic,
    );
}

export interface RendererDestroyHost {
    bumpInitGeneration: () => void;
    setDestroyed: (destroyed: boolean) => void;
    cancelColorFrame: () => void;
    disconnectCanvasCssSize: () => void;
    teardown: () => void;
    rejectReadyWaiters: () => void;
}

/**
 * Destroy the renderer, invalidating any in-flight `init()` (#2465), cancelling
 * pending color-frame captures, disconnecting canvas observers, tearing down
 * GPU resources, and rejecting parked `whenReady()` waiters.
 */
export function destroyRenderer(host: RendererDestroyHost): void {
    host.bumpInitGeneration();
    host.setDestroyed(true);
    host.cancelColorFrame();
    host.disconnectCanvasCssSize();
    host.teardown();
    host.rejectReadyWaiters();
}
