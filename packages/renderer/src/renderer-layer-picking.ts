/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Picking, raycasting and snapping of a `Renderer`, on top of `RendererFrame`.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { PickOptions, PickResult } from './types.js';
import { hasRendererActiveClipping, pickRendererAt, pickRendererRect, probeRendererSurface } from './renderer-live-hdr-and-picking.js';
import type { Intersection } from './raycaster.js';
import type { SnapTarget, SnapOptions, EdgeLockInput, MagneticSnapResult } from './snap-detector.js';
import type { ScreenCornerCandidate } from './snap-screen-corners.js';
import {
    clearStrictCornerPicker,
    notifyStrictCornerReadback,
    pickStrictCorner,
} from './strict-corner-pick.js';
import { RendererFrame } from './renderer-layer-frame.js';

export abstract class RendererPicking extends RendererFrame {
    /**
     * Pick object at screen coordinates
     *
     * Note: x, y are CSS pixel coordinates relative to the canvas element.
     * These are scaled internally to match the actual canvas pixel dimensions.
     *
     * Resolves null once the device is gone — see `pickPathAlive()`.
     */
    pick(x: number, y: number, options?: PickOptions): Promise<PickResult | null> {
        return pickRendererAt(this._pickingHost, x, y, options);
    }

    /** The nearest opaque surface the last frame drew under a CSS-px point, or null; renders nothing (#8769, `FrameDepthProbe.probe`). */
    probeSurface(x: number, y: number): Promise<{ x: number; y: number; z: number } | null> {
        return probeRendererSurface(this._pickingHost, x, y);
    }

    /**
     * Whether the GPU pick path can still run — the same liveness contract
     * `render()` and `getGPUDevice()` apply, which the pick path used to skip.
     *
     * A pick is a full GPU round trip (render pass, `copyTextureToBuffer`,
     * `mapAsync` readback). Once the device is destroyed or lost, that readback
     * never completes: Chromium rejects the pending map with an AbortError
     * ("A valid external Instance reference no longer exists"). Nothing on the
     * pick path is in a position to handle it — the DOM click/contextmenu
     * handlers that reach here are `async` listeners whose promise nobody
     * awaits — so it escapes as an unhandled rejection, once per click, for as
     * long as the user keeps clicking a frozen viewport (#1901).
     *
     * Callers therefore degrade to "no hit" instead of throwing, matching how
     * `render()` degrades to "skip the frame". This is not a swallow: the GPU
     * call is never issued, so no error is being hidden. Consumers that want to
     * react to the loss subscribe to `onDeviceLost()`.
     */
    /* @internal */ protected pickPathAlive(): boolean {
        return !this.deviceLost && this.device.isInitialized();
    }

    /**
     * GPU-based rectangle pick. Drag-select returns the set of
     * `expressId`s touched by any pixel inside `[x0,y0]..[x1,y1]`
     * (CSS pixels, canvas-relative). Both meshes and point clouds
     * participate.
     *
     * See `PickingManager.pickRect` for the visibility-filter +
     * limitation notes.
     *
     * Resolves an empty set once the device is gone — see `pickPathAlive()`.
     */
    pickRect(
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        options?: PickOptions,
    ): Promise<Set<number>> {
        return pickRendererRect(this._pickingHost, x0, y0, x1, y1, options);
    }

    /** Bumped when the clip that picks mirror from the last rendered frame changes (#8886). */
    getPickClipRevision(): number { return this._pickClipRevision.revision; }
    /** Bumped when what a pick can hit changes: an edit or its undo, a move, a stream (#8998), points (#9029), source curves (#9030). */
    getPickGeometryRevision(): number { return this.scene.getPickGeometryRevision() + this.pickSources.revision(); }
    /** Whether the last rendered frame clipped surfaces (section, terrain or box). */
    hasActiveClipping(): boolean {
        return hasRendererActiveClipping(this._activePickSection, this._activePickExtraPlanes, this._activePickClipBox);
    }

    /** Exact visible-surface raycast in CSS canvas coordinates. */
    raycastScene(
        x: number,
        y: number,
        options?: PickOptions & { snapOptions?: Partial<SnapOptions> }
    ): { intersection: Intersection; snap?: SnapTarget } | null {
        return this.raycastEngine.raycastScene(x, y, options, this.activePickClip());
    }

    /**
     * Released CPU geometry read back from local storage for the next raycast
     * and snap (#10264). `raycastScene` / `raycastSceneMagnetic` test these
     * pieces beside the resident ones, under the same visibility and section
     * clip. Pass `null` to clear. Place them in the current model frame first
     * (`getScene().placeAppearanceSource`); the caller keeps them alive.
     *
     * With `at`, the pieces answer only the ray through that canvas point under
     * the current view (`readbackRaycastCovers`): a neighbourhood is not the
     * whole scene, so another ray could pass an unfed front surface.
     */
    setReadbackRaycastMeshes(meshes: readonly MeshData[] | null, at?: { x: number; y: number }): void {
        this.raycastEngine.setReadbackMeshes(meshes, at);
        notifyStrictCornerReadback(this, meshes, at);
    }

    /** Whether the readback pieces were prepared for the ray at (x, y) under the current view. */
    readbackRaycastCovers(x: number, y: number): boolean { return this.raycastEngine.readbackCovers(x, y); }
    /** The view readback coverage is stamped with: capture it before the pick, install only while it is unchanged. */
    readbackRaycastViewKey(): string { return this.raycastEngine.readbackViewKey(); }
    /** The snap markers (#11504) of the latest magnetic pick whose `screenCornerSnap` set `markers`: `get()` them, `subscribe` to changes. */
    get cornerMarkers() { return this.raycastEngine.cornerMarkers; }

    /**
     * Raycast with magnetic edge snapping: the "stick and slide along edges" experience.
     *
     * Note: x, y are CSS pixel coordinates relative to the canvas element.
     * These are scaled internally to match the actual canvas pixel dimensions.
     */
    raycastSceneMagnetic(
        x: number,
        y: number,
        currentEdgeLock: EdgeLockInput,
        options?: PickOptions & { snapOptions?: Partial<SnapOptions> }
    ): MagneticSnapResult & { intersection: Intersection | null } {
        return this.raycastEngine.raycastSceneMagnetic(x, y, currentEdgeLock, options, this.activePickClip());
    }

    /** Opt in the currently selected authored curves for exact magnetic picking. */
    setSourceSnapCurves(curves: readonly import('./source-curve-snap.js').SourceSnapCurve[]): void {
        this.raycastEngine.setSourceSnapCurves(curves); this.pickSources.noteCurves(curves);
    }

    /**
     * Find the nearest visible sharp corner of the mesh within 10 CSS pixels of
     * `(x, y)` inside the canvas, or `null` when every piece in the search area
     * was checked and no visible sharp corner is there.
     *
     * Edges flatter than 25 degrees do not count (for example, a 2% roof ridge
     * at about 2.3 degrees). Where the mesh carries smooth vertex normals along
     * curved side faces, the rim of a cylinder does not count either; on a
     * flat-shaded round shape made of few flat pieces (about 14 or fewer
     * sides), the joints do count. No promise is made beyond that.
     *
     * Owns its own corner index, created lazily on the first call (independent
     * of magnetic snapping, carrying the memory cost of one corner index).
     * Rejects with `AbortError` if geometry, camera, section, visibility, or
     * canvas size changes while waiting (no automatic retry), and rejects with
     * an `Error` if any piece in or in front of the search area lacks CPU
     * triangles in memory.
     */
    pickCorner(x: number, y: number): Promise<ScreenCornerCandidate | null> {
        return pickStrictCorner(this, {
            camera: this.camera,
            scene: this.scene,
            canvas: this.canvas,
            readbackViewKey: () => this.raycastEngine.readbackViewKey(),
            activePickClip: () => this.activePickClip(),
            markerVisibility: this._markerVisibility,
            visibilityVersion: () => this._visibilityEpochs.getVersion(),
        }, x, y);
    }

    /** Invalidate BVH cache (call when geometry changes). */
    invalidateBVHCache(): void {
        this.raycastEngine.invalidateBVHCache();
        clearStrictCornerPicker(this);
    }

    /** True when the flat index is warm; ray-hit instance geometry may still materialize per ray. */
    isRaycastCacheWarm(): boolean { return this.raycastEngine.isCacheWarm(); }

    /**
     * Clear all caches (call when geometry changes)
     */
    clearCaches(): void {
        this.raycastEngine.clearCaches();
        clearStrictCornerPicker(this);
    }
}
