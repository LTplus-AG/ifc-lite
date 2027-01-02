/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Owns the section, line and symbolic overlay GPU resources and their draw order. */

import { AnnotationPicker } from './annotation-picking.js';
import type { Camera } from './camera.js';
import { SectionPlaneRenderer } from './section-plane.js';
import {
    Section2DOverlayRenderer,
    LINE_OVERLAY_CHANNELS,
    type CutPolygon2D,
    type DrawingLine2D,
    type LineOverlayChannel,
} from './section-2d-overlay.js';
import { SymbolicOverlays } from './renderer-symbolic-overlays.js';
import type { SymbolicFillInput, SymbolicTextInput } from './symbolic-overlay-pipelines.js';
import { ClashSolidPipeline } from './clash-solid-pipeline.js';
import { anchoredAabbEdgeLineList } from './aabb-edges.js';
import { uploadSectionCap } from './section-cap-upload.js';
import { drawSectionOverlays, type ModelBounds } from './render-section-draw.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import type { RenderOptions } from './types.js';
import type { ExtraClipPlane } from './clip-types.js';
import { clipStatePlanes } from './clip-half-spaces.js';
import type { PickClipState } from './pick-types.js';
import type { LineOverlayOptions } from './section-2d-types.js';
import type { DeviceRecoveryOmission } from './device-recovery.js';
import { lineVertexFloatCount, type LineVertices } from './section-2d-line-buffer.js';
import type { OverlayTheme } from './overlay-theme.js';
import { OverlayThemeApplier, type ThemedClashSolidInput } from './overlay-theme-uniforms.js';

/**
 * The slice of `Renderer` the overlays need. Deliberately narrow:
 * the overlays own their GPU objects outright, and borrow only the model-bounds
 * bookkeeping that the rest of the renderer also owns.
 */
export interface OverlayHost {
    /** The renderer's cached model AABB, or null before any geometry. */
    getModelBounds(): ModelBounds | null;
    /** Grow (or seed) the model AABB from a flat `[x,y,z,...]` buffer. */
    expandModelBoundsWithFlatVertices(positions: Float32Array, stride: number): void;
    /** Fold f32-local overlay vertices through their source f64 anchor. */
    expandModelBoundsWithAnchoredLineVertices(
        positions: Float32Array,
        origin: readonly [number, number, number],
        stride: number,
    ): void;
    /** Push the current model AABB to the camera's near/far fit. */
    syncCameraSceneBounds(): void;
    /** Mark the viewport dirty for the next animation frame. */
    requestRender(): void;
}

/** Everything the overlay draw pass reads from the frame in flight. */
export interface OverlayDrawContext {
    options: RenderOptions;
    viewProj: Float32Array;
    /** The bounds this frame resolved the section slider against. */
    modelBounds: ModelBounds | null;
    camera: Camera;
    /** Viewport in CSS px (buffer / `pixelRatio`, see `SectionDrawContext`), as glyph sizes are. */
    canvasWidth: number;
    canvasHeight: number;
    pixelRatio?: number;
    relativeToEyeFrame?: RelativeToEyeFrame;
    rteViewProj?: Float32Array;
    rteCamera?: readonly [number, number, number];
    /** See `SectionDrawContext`: the cutting planes beyond the first, and the primary as a clip. */
    extraPlanes?: readonly ExtraClipPlane[];
    primaryPlane?: ExtraClipPlane | null;
    /**
     * Everything that clips the model this frame (the picker's clip, without its per-entity
     * exemptions), so the section-clipped overlays lose what the model loses (#8767).
     */
    clip?: PickClipState | null;
}

/**
 * Whether setting a channel grows the scene AABB.
 *
 * The one behavioural difference between the line-overlay channels, and the reason
 * `setLineOverlay` is a table lookup rather than a plain forward. The
 * per-channel rationale is on `Renderer.setLineOverlay`, which is what
 * consumers read in the emitted `.d.ts`; it is not repeated here.
 *
 * The rule is "does this content DEFINE the model's extent, so that a file
 * containing only it must still be framable". It is NOT "is it behind a
 * visibility toggle" — annotations sit behind `ifcAnnotationsVisible` too and
 * they DO expand. Anyone adding a channel should answer the first
 * question, not the second.
 *
 * IfcGrid and IfcAnnotation content used to share one buffer feeding
 * `setLineOverlay('annotation', ...)`, so an annotations-off / grid-on
 * session could reach `annotation` carrying only grid lines and inflate the
 * bounds that `grid: false` exists to protect (#3359). Fixed:
 * `apps/viewer/src/hooks/symbolic-line-channels.ts` keeps the two channels
 * separate and uploads each to its like-named channel, so this table's
 * per-channel keying now matches the content it is keyed by.
 */
const CHANNEL_EXPANDS_MODEL_BOUNDS: Record<LineOverlayChannel, boolean> = {
    annotation: true,
    alignment: true,
    grid: false,
    dxf: false,
    // A LandXML source may consist entirely of authored terrain lines.
    terrain: true,
    roads: false, // Drawn on a terrain that already has its own extent.
    trees: false,
    centreline: false, // Selected source never reframes the model or camera.
};

export class RendererOverlays {
    readonly annotationPicker = new AnnotationPicker();
    private gpuConfig: { device: GPUDevice; format: GPUTextureFormat; sampleCount: number } | null = null;
    private sectionPlaneRenderer: SectionPlaneRenderer | null = null;
    private section2DOverlayRenderer: Section2DOverlayRenderer | null = null;
    private symbolicInitialized = false;
    // The overlay theme (#5484) — see overlay-theme-uniforms.ts.
    private readonly themeApplier = new OverlayThemeApplier();
    private readonly symbolic: SymbolicOverlays;
    private clashSolidPipeline: ClashSolidPipeline | null = null;
    /**
     * Channels whose current upload asked to be clipped like the model (#8767), opt-in like
     * `SymbolicFillInput.sectionClipped`: the IfcAnnotation lines do, reference layers do not.
     */
    private readonly sectionClippedChannels = new Set<LineOverlayChannel>();
    private readonly extentLineChannels = new Set<LineOverlayChannel>();

    constructor(private readonly host: OverlayHost) {
        this.symbolic = new SymbolicOverlays(host);
    }
    hasExtentOverlays(): boolean { return this.extentLineChannels.size > 0 || this.symbolic.hasExtentOverlays(); }

    /** Snapshot which transient GPU-only layers will be dropped by recovery. */
    recoveryOmissions(): DeviceRecoveryOmission[] {
        const omissions: DeviceRecoveryOmission[] = [];
        const overlay = this.section2DOverlayRenderer;
        if (overlay?.hasGeometry()) omissions.push('section-2d-overlay');
        if (overlay && (LINE_OVERLAY_CHANNELS.some((channel) => overlay.hasLineOverlay(channel)) || overlay.hasClashBoxLines3D() || (this.clashSolidPipeline?.hasGeometry() ?? false))) {
            omissions.push('line-overlays');
        }
        if (this.symbolic.hasGeometry()) omissions.push('symbolic-overlays');
        return omissions;
    }

    /** Record GPU parameters; overlay pipelines compile lazily on first use. */
    init(device: GPUDevice, format: GPUTextureFormat, sampleCount: number): void {
        this.destroy();
        this.gpuConfig = { device, format, sampleCount };
    }

    private ensureSectionPlane(): SectionPlaneRenderer | null {
        if (!this.sectionPlaneRenderer && this.gpuConfig) {
            this.sectionPlaneRenderer = new SectionPlaneRenderer(this.gpuConfig.device, this.gpuConfig.format, this.gpuConfig.sampleCount);
            this.themeApplier.reapply(this.sectionPlaneRenderer, null);
        }
        return this.sectionPlaneRenderer;
    }
    private ensureSection2D(): Section2DOverlayRenderer | null {
        if (!this.section2DOverlayRenderer && this.gpuConfig) {
            this.section2DOverlayRenderer = new Section2DOverlayRenderer(this.gpuConfig.device, this.gpuConfig.format, this.gpuConfig.sampleCount);
            this.themeApplier.reapply(null, this.section2DOverlayRenderer);
        }
        return this.section2DOverlayRenderer;
    }
    private ensureSymbolic(): boolean {
        if (!this.symbolicInitialized && this.gpuConfig) { this.symbolic.init(this.gpuConfig.device, this.gpuConfig.format, this.gpuConfig.sampleCount); this.symbolicInitialized = true; }
        return this.symbolicInitialized;
    }
    private ensureClashSolid(): ClashSolidPipeline | null {
        if (!this.clashSolidPipeline && this.gpuConfig) this.clashSolidPipeline = new ClashSolidPipeline(this.gpuConfig.device, this.gpuConfig.format, this.gpuConfig.sampleCount);
        return this.clashSolidPipeline;
    }

    /** Release every overlay GPU resource. Idempotent, like `Renderer.destroy()`. */
    destroy(): void {
        this.gpuConfig = null; this.symbolicInitialized = false; this.annotationPicker.clear(); this.extentLineChannels.clear();
        this.sectionPlaneRenderer?.destroy(); this.sectionPlaneRenderer = null;
        this.section2DOverlayRenderer?.dispose(); this.section2DOverlayRenderer = null;
        this.symbolic.destroy();
        this.clashSolidPipeline?.destroy(); this.clashSolidPipeline = null;
    }

    /**
     * Draw every overlay into the frame's render pass, in the documented order.
     * Called from the encode region right before `pass.end()`.
     */
    draw(pass: GPURenderPassEncoder, ctx: OverlayDrawContext): void {
        const { viewProj, camera } = ctx;
        const needsSection = Boolean(
            (ctx.options.sectionPlane && ctx.options.sectionPlane.showGizmo !== false)
            || ctx.options.sectionPlane?.enabled
            || (ctx.extraPlanes && ctx.extraPlanes.length > 0),
        );
        const sectionPlane = needsSection ? this.ensureSectionPlane() : this.sectionPlaneRenderer;
        if (sectionPlane || this.section2DOverlayRenderer) {
            drawSectionOverlays(pass, sectionPlane, this.section2DOverlayRenderer, ctx);
        }

        // Standalone IFC annotation overlay (issue #653). The line
        // vertices were pre-lifted to world space at upload time, so
        // this draw happens regardless of whether a section plane is
        // active — annotations are a free-floating "drawing layer"
        // that sits at each annotation's storey elevation.
        //
        // This block was previously nested inside the `if (options.sectionPlane && ...)`
        // guard above, contradicting its own comment. Loading an
        // annotation-only model with no section plane meant the entire
        // overlay was skipped at draw time even though 9000+ vertices
        // had been uploaded successfully. Pulled out to its own block.
        //
        // Order: fills (background) → lines (outlines on top) →
        // texts (labels above everything).
        // The section-clipped overlays (#8767) discard what the model's own clip removes.
        const clippedBy = clipStatePlanes(ctx.clip);
        this.symbolic.drawFills(pass, viewProj, ctx.rteViewProj, ctx.rteCamera, clippedBy);
        // `LINE_OVERLAY_CHANNELS` is in draw order: annotation, alignment,
        // grid, DXF, LandXML, roads, trees, centreline. Centreline uses always-visible depth;
        // within each depth mode, draw order breaks depth ties.
        const overlay = this.section2DOverlayRenderer;
        if (overlay) {
            for (const channel of LINE_OVERLAY_CHANNELS) {
                if (overlay.hasLineOverlay(channel)) {
                    overlay.drawLineOverlay(pass, viewProj, channel, ctx.rteViewProj, ctx.rteCamera,
                        this.sectionClippedChannels.has(channel) ? clippedBy : undefined, [ctx.canvasWidth, ctx.canvasHeight]);
                }
            }
            if (overlay.hasClashBoxLines3D()) {
                overlay.drawClashBoxLines3D(pass, viewProj, ctx.rteViewProj, ctx.rteCamera);
            }
        }
        // Drawn after the box/contact lines and — crucially — after every
        // ghosted (depth-non-writing) element in the main pass, so the true
        // overlap volume shows opaque through both ghosted parents rather
        // than being buried inside them.
        if (this.clashSolidPipeline?.hasGeometry()) {
            this.clashSolidPipeline.render(pass, viewProj, ctx.rteViewProj, ctx.rteCamera);
        }
        this.symbolic.drawTexts(
            pass,
            viewProj,
            ctx.canvasWidth,
            ctx.canvasHeight,
            camera,
            ctx.rteViewProj,
            ctx.rteCamera,
            clippedBy.length > 0 ? ctx.clip : null,
        );
    }

    /** See `Renderer.uploadSection2DOverlay` for the published contract. */
    uploadSection2DOverlay(
        polygons: CutPolygon2D[],
        lines: DrawingLine2D[],
        axis: 'down' | 'front' | 'side',
        position: number,  // 0-100 percentage
        sectionRange?: { min?: number; max?: number },  // Same storey-based range as section plane
        flipped: boolean = false,
        customPlane?: {
            origin:    [number, number, number];
            tangent:   [number, number, number];
            bitangent: [number, number, number];
        },
        planeId?: string,
    ): void {
        const overlay = polygons.length > 0 || lines.length > 0 ? this.ensureSection2D() : this.section2DOverlayRenderer;
        if (overlay && uploadSectionCap(overlay, this.host.getModelBounds(), planeId, polygons, lines, axis, position, sectionRange, flipped, customPlane)) {
            this.host.requestRender();
        }
    }

    /** See `Renderer.clearSection2DOverlay` for the published contract. */
    clearSection2DOverlay(planeId?: string): void {
        const overlay = this.section2DOverlayRenderer;
        if (!overlay) return;
        if (planeId === undefined) overlay.clearGeometry();
        else overlay.clearExtraGeometry(new Set(overlay.extraGeometryKeys().filter((key) => key !== planeId)));
        this.host.requestRender();
    }

    /** Drop the caps of every cutting plane beyond the first whose id is not in `keep` (#7545). */
    clearSection2DExtraOverlays(keep: readonly string[] = []): void {
        const overlay = this.section2DOverlayRenderer;
        // Any held key, not only keys with geometry: an upload that built nothing still holds one of the seven slots.
        if (!overlay || overlay.extraGeometryKeys().length === 0) return;
        overlay.clearExtraGeometry(new Set(keep));
        this.host.requestRender();
    }

    /** See `Renderer.setOverlayTheme` for the published contract. */
    setTheme(theme: OverlayTheme): void {
        this.themeApplier.set(theme, this.sectionPlaneRenderer, this.section2DOverlayRenderer, this.clashSolidPipeline);
        this.host.requestRender();
    }

    /** See `Renderer.setLineOverlay` for the published contract. */
    setLineOverlay(channel: LineOverlayChannel, vertices: LineVertices | null, options?: LineOverlayOptions): void {
        const overlay = vertices ? this.ensureSection2D() : this.section2DOverlayRenderer;
        if (!overlay) {
            if (!this.gpuConfig) return;
            if (channel === 'annotation') this.annotationPicker.setLines(null, false);
            this.sectionClippedChannels.delete(channel); this.extentLineChannels.delete(channel);
            this.host.requestRender();
            return;
        }
        if (channel === 'annotation') this.annotationPicker.setLines(null, false);
        overlay.setLineOverlay(channel, vertices);
        if (channel === 'annotation') this.annotationPicker.setLines(vertices, options?.sectionClipped === true);
        // The flag belongs to this upload: a later upload without it, or a clear, draws unclipped again.
        if (vertices && options?.sectionClipped === true) this.sectionClippedChannels.add(channel);
        else this.sectionClippedChannels.delete(channel);
        const hasExtentLine = CHANNEL_EXPANDS_MODEL_BOUNDS[channel] && Boolean(vertices && (vertices instanceof Float32Array || 'localVertices' in vertices ? lineVertexFloatCount(vertices) > 0 : vertices.some((part) => part.localVertices.length > 0)));
        if (CHANNEL_EXPANDS_MODEL_BOUNDS[channel] && !hasExtentLine) this.extentLineChannels.delete(channel);
        if (CHANNEL_EXPANDS_MODEL_BOUNDS[channel] && vertices) {
            // Mirrors the point-cloud upload path (`addPointClouds`,
            // `setPointClouds`): without `syncCameraSceneBounds` the frustum
            // excludes the cluster and it is clipped away even when the camera
            // points straight at it. See CHANNEL_EXPANDS_MODEL_BOUNDS.
            if (vertices instanceof Float32Array) {
                this.host.expandModelBoundsWithFlatVertices(vertices, 3);
            } else if ('localVertices' in vertices) {
                this.host.expandModelBoundsWithAnchoredLineVertices(vertices.localVertices, vertices.origin, 3);
            } else {
                for (const partition of vertices) {
                    this.host.expandModelBoundsWithAnchoredLineVertices(partition.localVertices, partition.origin, 3);
                }
            }
            this.host.syncCameraSceneBounds();
        }
        if (hasExtentLine) this.extentLineChannels.add(channel);
        // Rendering is dirty-flag gated (#2442): a channel that changed has to
        // ask for a frame or the change waits for something unrelated to
        // dirty the viewport. Clearing counts as a change; a pre-init call
        // returns above without asking, because it changed nothing.
        this.host.requestRender();
    }

    /** See `Renderer.setClashOverlapBox` for the published contract. */
    setClashOverlapBox(
        box: { min: [number, number, number]; max: [number, number, number]; color?: [number, number, number, number] } | null,
    ): void {
        const overlay = box ? this.ensureSection2D() : this.section2DOverlayRenderer;
        if (!overlay) { if (this.gpuConfig && !box) this.host.requestRender(); return; }
        if (!box) { overlay.clearClashBoxLines3D(); this.host.requestRender(); return; }
        overlay.setClashBoxLineColor(this.themeApplier.clashLineColor(box.color));
        overlay.uploadClashBoxLines3D(anchoredAabbEdgeLineList(box.min, box.max));
        this.host.requestRender();
    }

    /**
     * See `Renderer.setClashContactLines` for the published contract. Shares the
     * clash-box line buffer, so only one of this / setClashOverlapBox shows.
     */
    setClashContactLines(
        lines: { vertices: LineVertices; color?: [number, number, number, number] } | null,
    ): void {
        const hasLines = Boolean(lines && lineVertexFloatCount(lines.vertices) > 0);
        const overlay = hasLines ? this.ensureSection2D() : this.section2DOverlayRenderer;
        if (!overlay) { if (this.gpuConfig && !hasLines) this.host.requestRender(); return; }
        if (!hasLines || !lines) { overlay.clearClashBoxLines3D(); this.host.requestRender(); return; }
        overlay.setClashBoxLineColor(this.themeApplier.clashLineColor(lines.color));
        overlay.uploadClashBoxLines3D(lines.vertices);
        this.host.requestRender();
    }

    /** See `Renderer.setClashIntersectionSolid` for the published contract. */
    setClashIntersectionSolid(input: ThemedClashSolidInput | null): void {
        const clash = input ? this.ensureClashSolid() : this.clashSolidPipeline;
        if (!clash) { if (this.gpuConfig && !input) this.host.requestRender(); return; }
        clash.upload(this.themeApplier.clashSolid(input));
        this.host.requestRender();
    }

    /** See `Renderer.uploadAnnotationFills3D` for the published contract. */
    uploadAnnotationFills3D(fills: readonly SymbolicFillInput[]): void {
        if (!this.gpuConfig && !this.section2DOverlayRenderer) return;
        this.annotationPicker.setFills([]);
        if (fills.length === 0 && !this.symbolicInitialized) return;
        if (this.gpuConfig) this.ensureSymbolic();
        this.symbolic.uploadFills(fills);
        this.annotationPicker.setFills(fills);
    }

    /** See `Renderer.uploadAnnotationTexts3D` for the published contract. */
    uploadAnnotationTexts3D(texts: readonly SymbolicTextInput[]): void {
        if (!this.gpuConfig && !this.section2DOverlayRenderer) return;
        this.annotationPicker.setGlyphs([]);
        if (texts.length === 0 && !this.symbolicInitialized) return;
        if (this.gpuConfig) this.ensureSymbolic();
        this.symbolic.uploadTexts(texts);
        this.annotationPicker.setGlyphs(this.symbolic.getPickGlyphs());
    }

    /** See `Renderer.hasSection2DOverlay` for the published contract. */
    hasSection2DOverlay(): boolean {
        return this.section2DOverlayRenderer?.hasGeometry() ?? false;
    }
}
