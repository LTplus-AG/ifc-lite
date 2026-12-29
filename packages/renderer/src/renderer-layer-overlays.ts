/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The section, annotation and clash overlay surface of a `Renderer`, on top of `RendererPicking`.
 */

import type { LineVertices } from './section-2d-line-buffer.js';
import type { OverlayTheme } from './overlay-theme.js';
import { applyRendererOverlayTheme } from './renderer-lifecycle-helpers.js';
import { resolveSectionPlaneFrames, type SectionFrameInput, type SectionPlaneFrame } from './section-plane-frames.js';
import type { CutPolygon2D, DrawingLine2D, LineOverlayChannel, LineOverlayOptions } from './section-2d-overlay.js';
import type { SymbolicFillInput, SymbolicTextInput } from './symbolic-overlay-pipelines.js';
import {
    clearRendererSection2DExtraOverlays, clearRendererSection2DOverlay, getRendererSectionPlaneFrames,
    hasRendererSection2DOverlay, setRendererClashContactLines, setRendererClashIntersectionSolid, setRendererClashOverlapBox,
    setRendererLineOverlay, uploadRendererAnnotationFills3D, uploadRendererAnnotationTexts3D, uploadRendererSection2DOverlay,
} from './renderer-overlays-and-readiness.js';
import { RendererPicking } from './renderer-layer-picking.js';

export abstract class RendererOverlaySurface extends RendererPicking {
    /**
     * Upload 2D section drawing data for 3D overlay rendering.
     *
     * Cardinal-axis call site: pass `axis` + `position` percentage and the
     * upload computes the plane offset along the cardinal axis using the
     * model bounds (or `sectionRange` override). 2D points are then lifted
     * to 3D via the cardinal-axis swap.
     *
     * Custom-plane call site (issue #243): pass `customPlane = { origin,
     * tangent, bitangent }`. The 2D points are lifted via the explicit
     * basis, exactly inverting the projection `SectionCutter` applied when
     * generating the polygons. Without this the cap silhouette lands off
     * the actual cutting plane (the bug PR #581 hid by suppressing the
     * cap entirely for non-cardinal planes).
     */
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
        uploadRendererSection2DOverlay(this.overlays, polygons, lines, axis, position, sectionRange, flipped, customPlane, planeId);
    }

    /**
     * Clear the 2D section overlay: the primary plane's cap, or with `planeId`
     * the cap of that cutting plane beyond the first (#7545).
     */
    clearSection2DOverlay(planeId?: string): void { clearRendererSection2DOverlay(this.overlays, planeId); }

    /** Every section plane's world frame (#7545), for the UI's tags and handle: the last frame's bounds and rotation, and `planes` (the caller's newest) when given. */
    getSectionPlaneFrames(planes?: Pick<SectionFrameInput, 'primary' | 'extras'>): SectionPlaneFrame[] { return getRendererSectionPlaneFrames(this._sectionFrameInput, planes, resolveSectionPlaneFrames); }

    /** Clear the caps of every cutting plane beyond the first whose id is not in `keep` (#7545). */
    clearSection2DExtraOverlays(keep: readonly string[] = []): void { clearRendererSection2DExtraOverlays(this.overlays, keep); }

    /**
     * Set the one colour vocabulary every overlay draws in (#5484): the selection
     * highlight, the section-plane preview (one accent for every axis), every
     * overlay line channel (section-cut outline, IfcAnnotation, alignment,
     * IfcGrid, DXF / LandXML) and the clash pair / overlap tints. Call this on
     * theme change and once after `init()`; the underlying GPU uniforms are
     * written only here, never per frame. Supersedes `setOverlayLineColor`
     * (deleted — the app never called it with a themed colour). See
     * `OverlayTheme` for which fields want linear-light RGBA and which want
     * sRGB-direct RGBA. The matching label colour is per-text via
     * `SymbolicTextInput.color` on `uploadAnnotationTexts3D`.
     */
    setOverlayTheme(theme: OverlayTheme): void {
        const previous = this.overlayTheme;
        this.overlayTheme = theme;
        applyRendererOverlayTheme({
            previous, theme, getPipeline: () => this.pipeline, overlays: this.overlays, scene: this.scene,
            getGPUDevice: () => this.getGPUDevice(), requestRender: () => this.requestRender(),
        });
    }

    /**
     * Set one standalone 3D line overlay, or clear it by passing `null`.
     *
     * `vertices` is a flat world-space line-list — `[x1,y1,z1, x2,y2,z2, …]`,
     * one segment per six floats. The vertices are already lifted to world
     * space, so these overlays draw whether or not a section plane is active.
     * A trailing partial segment is dropped rather than rejecting the array.
     * An empty array clears too, but `null` skips building the pipelines.
     *
     * Every channel is an independent buffer with its own visibility, so
     * setting one leaves the others untouched. All of them share the colour
     * set by `Renderer.setOverlayTheme`'s `overlayLine` field; label colour is per-text via
     * `SymbolicTextInput.color` on `uploadAnnotationTexts3D`.
     *
     * The channels differ in exactly one way — whether they grow the scene
     * bounds. `annotation` (#653) and `alignment` DO: a file holding only them
     * has no IfcProduct meshes to frame, so Home / fit-to-view would have
     * nothing to aim at and the near/far range would clip the lines away.
     * `grid` (IfcGridAxis, #967) and `dxf` (the DXF reference layer, #2043) do
     * NOT: they are reference layers that routinely extend past the model
     * envelope, so growing the bounds would reframe the camera whenever one
     * was ticked on. `roads` does not either: the terrain under it already has
     * its own extent. The rule is "does this content DEFINE the model's
     * extent", NOT "is it behind a visibility toggle" — annotations sit behind
     * `ifcAnnotationsVisible` too.
     *
     * `options.sectionClipped` (#8767) clips this upload like the model: by the section plane, the
     * extra cutting planes and the clip box. Off by default, so a channel draws whole unless asked.
     */
    setLineOverlay(channel: LineOverlayChannel, vertices: LineVertices | null, options?: LineOverlayOptions): void { setRendererLineOverlay(this.overlays, channel, vertices, options); }

    /**
     * Show (or clear) the clash-overlap box: the wireframe AABB of a focused
     * clash, drawn in `color` so the overlap region reads as a distinct third
     * colour next to the two glowing clash elements (#1277). Omit `color` to
     * draw it in the overlay theme's `clashOverlap` and keep following it
     * across `setOverlayTheme` calls (#5490). Pass `null` to clear.
     * `min`/`max` are world-space corners (clash works in world frame).
     */
    setClashOverlapBox(box: { min: [number, number, number]; max: [number, number, number]; color?: [number, number, number, number] } | null): void { setRendererClashOverlapBox(this.overlays, box); }

    /**
     * Draw the focused clash's CONTACT geometry as 3D line segments — the real
     * shared-face polygon outlines / intersection lines, not the AABB box.
     * `vertices` is a flat line-list (x,y,z per endpoint, 2 endpoints per
     * segment) in world frame. Omit `color` to follow the overlay theme's
     * `clashOverlap`, as for `setClashOverlapBox`. Pass `null` to clear. Shares
     * the clash-box line buffer, so only one of this / setClashOverlapBox is
     * shown at a time.
     */
    setClashContactLines(lines: { vertices: LineVertices; color?: [number, number, number, number] } | null): void { setRendererClashContactLines(this.overlays, lines); }

    /**
     * Draw the focused clash's TRUE INTERSECTION VOLUME — the actual overlap
     * mesh from `clashIntersectionSolid` — as an opaque solid, so the clash
     * reads as a shape rather than a wireframe box or contact line (the
     * BIMcollab Zoom / Solibri presentation). Pass `null` to clear. Independent
     * of `setClashOverlapBox` / `setClashContactLines`: the caller decides
     * which one is current for a given clash (solid when the kernel resolved
     * one, box/lines as the fallback when it didn't). Omit `color` to follow
     * the overlay theme's `clashOverlap`, as for `setClashOverlapBox`.
     */
    setClashIntersectionSolid(solid: { positions: Float32Array | Float64Array; origin?: [number, number, number]; indices: Uint32Array; color?: [number, number, number, number] } | null): void { setRendererClashIntersectionSolid(this.overlays, solid); }

    /**
     * Upload filled IfcAnnotation regions for the symbolic overlay
     * (issue #653). Pass an empty array to clear.
     */
    uploadAnnotationFills3D(fills: readonly SymbolicFillInput[]): void { uploadRendererAnnotationFills3D(this.overlays, fills); }

    /**
     * Upload IfcAnnotation text labels for the symbolic overlay
     * (issue #653). Pass an empty array to clear.
     */
    uploadAnnotationTexts3D(texts: readonly SymbolicTextInput[]): void { uploadRendererAnnotationTexts3D(this.overlays, texts); }

    /**
     * Check if 2D section overlay has geometry to render
     */
    hasSection2DOverlay(): boolean { return hasRendererSection2DOverlay(this.overlays); }
}
