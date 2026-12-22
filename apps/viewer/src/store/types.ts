/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types for the viewer store
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { InteractionMode as ControlsMode } from '@ifc-lite/renderer';
import type { AuthoringOverlayChannel } from './federation-types.js';

export {
  ANGLE_REQUIRED_PICKS,
  type ActiveAngle,
  type ActiveMeasurement,
  type ActivePolyline,
  type ActiveRadius,
  type AngleKind,
  type AngleMeasurement,
  type AnglePick,
  type EdgeLockState,
  type MeasureMode,
  type MeasurePoint,
  type Measurement,
  type MeasurementConstraintEdge,
  type OrthogonalAxis,
  type PointerInput,
  type PolylineMeasurement,
  type RadiusMeasurement,
  type Vec3,
} from './measurement-types.js';

export type {
  AuthoringOverlayChannel,
  EntityRef,
  FederatedModel,
  GeometryLoadState,
  MetadataLoadState,
  ModelSourceFile,
  PreAlignmentSnapshot,
  SchemaVersion,
} from './federation-types.js';

// ============================================================================
// Section Plane Types
// ============================================================================
/** Semantic axis names: down (Y), front (Z), side (X) for intuitive user experience */
export type SectionPlaneAxis = 'down' | 'front' | 'side';
// Re-export the renderer's canonical cap-styling types so the viewer store and
// the WebGPU renderer share a single source of truth. Adding a new hatch
// pattern only requires editing `packages/renderer/src/section-cap-style.ts`.
export type { HatchPatternId as SectionCapHatchId, SectionCapStyle } from '@ifc-lite/renderer';
// Same reasoning: the embed `controls` param (#2934) restricts orbit/pan/zoom
// at the renderer's `Camera`, so the store shares the renderer's own type.
export type { InteractionMode as ControlsMode } from '@ifc-lite/renderer';
export type { CustomSectionPlane, SectionPlane, SectionBox, SectionBoxFace } from './section-types';

// ============================================================================
// Hover & Context Menu Types
// ============================================================================

export interface HoverState {
  entityId: number | null;
  screenX: number;
  screenY: number;
  /**
   * World-space hit position from the GPU pick (depth readback + inverse view-projection).
   * Unset when the picker couldn't recover one (e.g. `pointCount === 0` clear, or the pick
   * fell on the background). Useful for point-cloud hover tooltips where the synthetic
   * entity has no surface property to display.
   */
  worldXYZ?: { x: number; y: number; z: number };
  modelIndex?: number; // model of the picked entity (federation), for the hover outline (#5390)
}

export interface ContextMenuState {
  isOpen: boolean;
  entityId: number | null;
  screenX: number;
  screenY: number;
}

// ============================================================================
// Snap Visualization Types
// ============================================================================

export interface SnapVisualization {
  /** 3D world coordinates for edge (projected to screen by renderer) */
  edgeLine3D?: { v0: { x: number; y: number; z: number }; v1: { x: number; y: number; z: number } };
  /** Face snap indicator */
  planeIndicator?: { x: number; y: number; normal: { x: number; y: number; z: number } };
  /** Position on edge (t = 0-1), projected from edgeLine3D */
  slidingDot?: { t: number };
  /** Corner indicator: true = at v0, false = at v1 */
  cornerRings?: { atStart: boolean; valence: number };
}

// ============================================================================
// Type Visibility
// ============================================================================

export interface TypeVisibility {
  /** IfcSpace - off by default */
  spaces: boolean;
  /**
   * IfcSpatialZone (modelled GFA volumes) - off by default, its own toggle
   * separate from `spaces` so net (room) and gross (zone) areas can be shown
   * independently (issue #1075).
   */
  spatialZones: boolean;
  /** IfcOpeningElement - off by default */
  openings: boolean;
  /**
   * IfcVirtualElement - off by default. Non-physical placeholders (space
   * boundaries, "free space"/clearance volumes around stairs) that carry
   * geometry in some exports but aren't real building elements; rendering them
   * clutters the view with translucent boxes (issue #1133).
   */
  virtualElements: boolean;
  /** IfcSite - on by default (when has geometry) */
  site: boolean;
  /** IfcAnnotation (2D symbolic curves) - on by default when present */
  ifcAnnotations: boolean;
  /**
   * IfcGrid axis lines + bubble tags — split from `ifcAnnotations`
   * (issue #862). Default true to match the legacy combined behaviour;
   * users with dense grids that obscure components can hide grids while
   * keeping annotations on. Unlike `ifcAnnotations`, grids are also
   * section-clipped when a 3D section plane is active so each storey's
   * grid lines only show for storeys near the cut.
   */
  ifcGrid: boolean;
  /**
   * Support and load glyphs of a structural analysis model (#9668). On by
   * default; draws nothing for a model with no supports or loads. Like
   * `ifcGrid`, a scene overlay rather than an IFC class, so it gates no mesh.
   */
  structuralGlyphs: boolean;
}

export type StructuralViewMode = 'both' | 'physical' | 'analytical';

// ============================================================================
// Camera Types
// ============================================================================

export interface CameraRotation {
  azimuth: number;
  elevation: number;
}

export type ProjectionMode = 'perspective' | 'orthographic';

export interface CameraViewpoint {
  position: { x: number; y: number; z: number };
  target: { x: number; y: number; z: number };
  up: { x: number; y: number; z: number };
  fov: number;
  projectionMode: ProjectionMode;
  orthoSize?: number;
}

export interface CameraCallbacks {
  setPresetView?: (view: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right') => void;
  /** ViewCube edge/corner: camera offset in the face frame (+X right, +Y top, +Z front). */
  setPresetDirection?: (direction: { x: number; y: number; z: number }) => void;
  fitAll?: () => void;
  home?: () => void;
  zoomIn?: () => void;
  zoomOut?: () => void;
  /** Rotate the camera exactly 90° around the vertical axis. */
  rotateLeft?: () => void;
  /** Rotate the camera exactly 90° around the vertical axis. */
  rotateRight?: () => void;
  frameSelection?: (durationMs?: number) => void;
  /**
   * Frame an explicit world box keeping the current view direction and projection. `padding` is a
   * multiple of the box (1 = edge to edge, default 1.2); resolves false when the box is unusable.
   */
  frameBounds?: (min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }, options?: { padding?: number; durationMs?: number }) => Promise<boolean>;
  /** The world AABB `frameSelection` would frame (same id resolution), or `null` with nothing framable. */
  selectionBounds?: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null;
  /**
   * Resolve ids to what the 3D renderer can actually highlight, expanding a
   * geometry-less `IfcRelAggregates` assembly (own id has no mesh) to its
   * geometry-bearing parts — the same resolution `frameSelection` applies to
   * decide what to frame. For a selection entry point that assigns
   * `selectedEntityId`/`selectedEntityIds` directly (search modal, programmatic
   * select) rather than a 3D pick, calling this before setting the selection
   * keeps "camera moved here" and "this is highlighted" in agreement. Returns
   * `[]` for an id with neither geometry nor renderable parts.
   */
  resolveHighlightIds?: (ids: number[]) => number[];
  /**
   * Frame the camera on the bounds of an explicit id set, keeping the current
   * view direction. Ids are federated GLOBAL ids — the id space the scene
   * meshes carry (single model: global === express).
   */
  frameEntities?: (ids: number[]) => void;
  /**
   * Frame the camera on the building shell - the bounds of all rendered
   * geometry EXCLUDING IfcSite/terrain and IfcSpace, so a georeferenced model
   * frames the building rather than the much larger site extent.
   */
  frameBuildingExtent?: () => void;
  /**
   * Replace one authoring channel's ghost meshes (a command
   * preview; `useAuthoringOverlay.ts`). They bypass geometryResult so per-edit
   * updates can't trip the streaming reclassifier. [] (or clear) removes them.
   */
  setAuthoringOverlayMeshes?: (channel: AuthoringOverlayChannel, meshes: MeshData[]) => void;
  /** Remove one authoring channel's overlay ghost meshes from the scene. */
  clearAuthoringOverlayMeshes?: (channel: AuthoringOverlayChannel) => void;
  /**
   * Frame an explicit world-space box (min/max corners) from the canonical
   * isometric view, animating there. Used to frame a focused clash's contact
   * region head-on (#1466) rather than `frameSelection`, which unions the
   * selected elements' full bounds and keeps the current (often top-down) view
   * direction, so a long clashing member dominates and the overlap reads small.
   */
  frameClashRegion?: (min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }) => void;
  orbit?: (deltaX: number, deltaY: number) => void;
  /**
   * Place the camera at an ABSOLUTE orientation (degrees, same convention as
   * `cameraRotation` and the renderer's `Camera.getRotation`), keeping the
   * current target and orbit distance.
   *
   * Every other orientation callback here is relative (`orbit`, `rotateLeft`,
   * `rotateRight`) or names a direction (`setPresetView`), so a caller holding
   * an angle pair — the embed API's `SET_CAMERA` — had nothing to call and the
   * store write went nowhere (#2934). Driven from `setCameraRotation` in
   * cameraSlice, mirroring how `setProjectionMode` drives its own callback.
   */
  setCameraRotation?: (rotation: CameraRotation) => void;
  /** Restrict interactive orbit/pan/zoom (embed `?controls=`, #2934). Does
   *  not gate programmatic moves — `setCameraRotation`/`setPresetView`/etc. */
  setInteractionMode?: (mode: ControlsMode) => void;
  projectToScreen?: (worldPos: { x: number; y: number; z: number }) => { x: number; y: number } | null;
  /**
   * Unproject a screen pixel onto the horizontal plane at the
   * specified world Y. Used by drag handles (wall endpoints,
   * georeference move) to convert a cursor position back into
   * world coordinates on the storey floor. Returns null when the
   * camera ray is parallel to the plane or points the wrong way.
   */
  unprojectToFloor?: (clientX: number, clientY: number, worldY: number) => { x: number; y: number; z: number } | null;
  setProjectionMode?: (mode: ProjectionMode) => void;
  toggleProjectionMode?: () => void;
  getProjectionMode?: () => ProjectionMode;
  getViewpoint?: () => CameraViewpoint | null;
  /**
   * True while a timed camera tween (preset view, frame, home) has started and
   * its final pose has not been applied yet. Unlike comparing two
   * `getViewpoint()` reads, it cannot mistake an intermediate pose for the
   * final one when the render loop is stalled (#5841).
   */
  isCameraTweening?: () => boolean;
  applyViewpoint?: (viewpoint: CameraViewpoint, animate?: boolean, durationMs?: number) => void;
}

/**
 * Convert EntityRef to string for use as Map/Set key.
 *
 * NOTE: `packages/sdk/src/types.ts` carries a second implementation of this
 * pair with a THROWING contract and a LAST-colon split. Deliberate, not
 * drift: this side decodes untrusted DOM/state strings on hot paths and
 * must not throw (a sentinel `{ modelId: '', expressId: -1 }` instead), and
 * a published API is free to fail loudly at the corruption site. Keep the
 * two in step on *bugs*, not on contract.
 */
export { entityRefEquals, entityRefToString, stringToEntityRef } from './entity-ref.js';

/**
 * Type guard to check if a data store has IFC5 schema version.
 * IFCX files are stored with schemaVersion: 'IFC5' which extends the parser's IfcDataStore type.
 */
export function isIfcxDataStore(dataStore: unknown): boolean {
  return (
    dataStore !== null &&
    typeof dataStore === 'object' &&
    'schemaVersion' in dataStore &&
    dataStore.schemaVersion === 'IFC5'
  );
}
