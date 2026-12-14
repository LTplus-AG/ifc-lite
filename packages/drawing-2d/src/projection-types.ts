/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Feature-edge, mesh-outline and profile types for 2D drawing generation.
 */

import type { Vec3 } from './types.js';

// ═══════════════════════════════════════════════════════════════════════════
// EDGE DATA (for feature edge extraction)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Edge data with adjacency information
 */
export interface EdgeData {
  /** First vertex */
  v0: Vec3;
  /** Second vertex */
  v1: Vec3;
  /** Normal of first adjacent face (null if boundary) */
  face0Normal: Vec3 | null;
  /** Normal of second adjacent face (null if boundary) */
  face1Normal: Vec3 | null;
  /** Dihedral angle between faces (radians) */
  dihedralAngle: number;
  /** Edge classification */
  type: 'crease' | 'boundary' | 'smooth';
  /** Source entity ID */
  entityId: number;
  /** IFC type */
  ifcType: string;
  /** Model index */
  modelIndex: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// MESH OUTLINE (from WASM meshOutline2d — winding-robust footprint, issue #979)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * A winding-robust 2D footprint outline of a mesh, produced by the Rust
 * `meshOutline2d` WASM binding (it unions projected triangle areas, so it is
 * correct regardless of ifc-lite's unreliable triangle winding — unlike
 * normal-based silhouette extraction).
 *
 * `contours` are closed rings in **drawing 2D space** (the same basis as
 * `projectTo2D`, so they coincide with the section-cut polygons); each is a
 * flat `[u0, v0, u1, v1, …]` with NO duplicated closing vertex. `axisMin` /
 * `axisMax` are the element's extent along the cut axis (world units), used to
 * classify the outline into the visible/overhead projection band.
 */
export interface MeshOutline2D {
  contours: ReadonlyArray<ArrayLike<number>>;
  axisMin: number;
  axisMax: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// PROFILE ENTRY (from WASM extractProfiles)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * A raw profile polygon extracted from an IfcExtrudedAreaSolid element.
 *
 * All geometry is in **WebGL Y-up world space** (metres).
 * Applying `transform` to `[x, y, 0, 1]` yields the world-space 3D position.
 *
 * Returned by `IfcAPI.extractProfiles()` (WASM).
 */
export interface ProfileEntry {
  /** Express ID of the building element. */
  expressId: number;
  /** IFC type name (e.g., `"IfcWall"`). */
  ifcType: string;
  /** Outer boundary: flat `[x0, y0, x1, y1, …]` in local profile space (metres). */
  outerPoints: Float32Array;
  /** Number of points per hole. */
  holeCounts: Uint32Array;
  /** All hole points concatenated in local profile space (metres). */
  holePoints: Float32Array;
  /**
   * 4 × 4 **column-major** transform in WebGL Y-up world space.
   * `M * [x, y, 0, 1]ᵀ` → world position.
   */
  transform: Float32Array;
  /** Extrusion direction `[dx, dy, dz]` in WebGL Y-up world space (unit vector). */
  extrusionDir: Float32Array;
  /** Extrusion depth in metres. */
  extrusionDepth: number;
  /** Model index for multi-model federation. */
  modelIndex: number;
}
