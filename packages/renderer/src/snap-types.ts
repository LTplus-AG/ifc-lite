/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Snap target, option and magnetic edge-lock types shared by `SnapDetector`, its candidate finders
 * (`snap-candidates.ts`) and magnetic edge lock (`snap-magnetic.ts`). Re-exported from
 * `snap-detector.ts`, their public home.
 */

import type { Vec3 } from './raycaster.js';
import type { ScreenCornerSnapOptions } from './snap-screen-corners.js';

export enum SnapType {
  VERTEX = 'vertex',
  EDGE = 'edge',
  FACE = 'face',
  FACE_CENTER = 'face_center',
  /** A snapped scan point from a point-cloud asset (issue #1860) — never
   *  produced by `SnapDetector` itself; composed in by `RaycastEngine`. */
  POINT_CLOUD = 'point_cloud',
}

export interface SnapTarget {
  type: SnapType;
  position: Vec3;
  normal?: Vec3;
  expressId: number;
  confidence: number; // 0-1, higher is better
  metadata?: {
    vertices?: Vec3[]; // For edges/faces
    edgeIndex?: number;
    faceIndex?: number;
    sourceCurve?: import('./source-curve-snap.js').SourceCurveIdentity & { kind: 'line' | 'arc'; length: number; t: number };
  };
}

export interface SnapOptions {
  snapToVertices: boolean;
  snapToEdges: boolean;
  snapToFaces: boolean;
  /**
   * Declared but never read. Documented as a world-units snap distance, but
   * every proximity check in `SnapDetector` uses {@link screenSnapRadius}
   * (pixels) instead — see the two call sites that pass `opts.screenSnapRadius`
   * into the candidate search. Snapping is therefore purely screen-space and
   * zoom-dependent; changing this value has no effect. Set
   * {@link screenSnapRadius} instead. Slated for removal; see issue #2731.
   *
   * @deprecated Ignored — `screenSnapRadius` is the value that is read.
   */
  snapRadius: number; // In world units
  screenSnapRadius: number; // In pixels
  /**
   * Snap to point-cloud scan points (#1860). Consumed by `RaycastEngine`
   * (SnapDetector itself never produces POINT_CLOUD targets). Optional:
   * when absent, point snapping follows "is any of the mesh snap kinds
   * above enabled", so the viewer's single snap toggle governs scan
   * points too. See `pointCloudSnapEnabled`.
   */
  snapToPointClouds?: boolean;
  /** CAD-style screen-space corner/edge search (#11504). Consumed by `RaycastEngine`; absent = off. */
  screenCornerSnap?: ScreenCornerSnapOptions;
}

// Edge lock state for magnetic snapping (passed from store)
export interface EdgeLockInput {
  edge: { v0: Vec3; v1: Vec3 } | null;
  meshExpressId: number | null;
  lockStrength: number;
}

// Extended snap result with edge lock info
export interface MagneticSnapResult {
  snapTarget: SnapTarget | null;
  edgeLock: {
    edge: { v0: Vec3; v1: Vec3 } | null;
    meshExpressId: number | null;
    edgeT: number; // Position on edge 0-1
    shouldLock: boolean; // Whether to lock to this edge
    shouldRelease: boolean; // Whether to release current lock
    /**
     * At a corner (vertex where edges meet) - and that corner is one of the
     * locked run's two ENDPOINTS. An interior junction of a merged run never
     * sets this, even though it does produce a VERTEX snap target: the viewer's
     * ring rendering encodes the corner position as `edgeT < 0.5`, which can
     * only name a run end. Junction rings are deferred until that consumer
     * (owned by PR #2641) can carry a corner position.
     */
    isCorner: boolean;
    cornerValence: number; // Number of edge lines at that corner (0 when !isCorner)
  };
}
