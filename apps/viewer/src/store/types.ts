/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types for the viewer store
 */
// ============================================================================
// Measurement Types
// ============================================================================

export interface MeasurePoint {
  x: number;
  y: number;
  z: number;
  screenX: number;
  screenY: number;
}

export interface Measurement {
  id: string;
  start: MeasurePoint;
  end: MeasurePoint;
  distance: number;
}

/** Active measurement for drag-based interaction */
export interface ActiveMeasurement {
  start: MeasurePoint;
  current: MeasurePoint;
  distance: number;
}

// ============================================================================
// Polyline Measurement Types (multi-click accumulate mode, issue #2199)
// ============================================================================

/**
 * Which gesture the Measure tool is currently listening for. `'drag'` is the
 * original mousedown→mouseup distance measurement (unchanged by this mode).
 * `'polyline'` accumulates points via successive clicks instead; `'angle'`
 * (#2735) accumulates a FIXED number of clicks and finishes itself. `'radius'`
 * (#2737 item 2) accumulates an UNBOUNDED number of clicks (three minimum)
 * and finishes on the same gesture polyline uses — double-click or Enter —
 * because there is no natural "last pick" the way angle has one. `'point'`
 * (#8770) takes ONE click and reads that point's coordinates; it records no
 * measurement. All five are mutually exclusive so a sequence started in one
 * can never leak state into another (see `setMeasureMode` in
 * measurementSlice.ts).
 */
export type MeasureMode = 'drag' | 'polyline' | 'angle' | 'radius' | 'point';

/**
 * The input the viewport saw last (#8879): `'touch'` for a finger or a pen,
 * `'mouse'` for a mouse. The Measure hint words itself for it, so a hybrid
 * device (a touch laptop with a mouse) shows the wording for whichever was
 * used last.
 */
export type PointerInput = 'mouse' | 'touch';

/** A multi-click sequence in progress, not yet finished or cancelled. */
export interface ActivePolyline {
  points: MeasurePoint[];
}

/**
 * A finished multi-click measurement. `closed` is the basis for `length` and
 * must always be read alongside it (never assumed): for an open polyline,
 * `length` is the sum of the placed segments; for a closed loop it is the
 * perimeter, i.e. the same sum PLUS the closing segment back to the first
 * point. The tool never blends the two under one unlabelled number.
 */
export interface PolylineMeasurement {
  id: string;
  points: MeasurePoint[];
  closed: boolean;
  length: number;
}

// ============================================================================
// Angle Measurement Types (issue #2735, split from #2199 §4)
// ============================================================================

/**
 * Which angle the tool is measuring. Only `'points'` ships today; the edge and
 * face kinds are the later slices of #2735 and are named here so the store
 * shape does not have to change when they land.
 */
export type AngleKind = 'points' | 'edges' | 'faces';

/** How many picks each kind needs before the measurement finishes itself. */
export const ANGLE_REQUIRED_PICKS: Record<AngleKind, number> = {
  points: 3,
  // FOUR, not two. `SnapTarget.metadata.vertices` yields tessellation
  // segments rather than topological edges - one straight 2.000 m slab edge
  // reported as four collinear pieces on #2199 - so two picks cannot identify
  // two edges. #2735 sanctions the alternative directly: "scope itself to
  // explicitly-picked point pairs". Each edge is two picks the user places,
  // so the direction measured is the one they chose.
  edges: 4,
  faces: 2,
};

/** One pick in an angle sequence. */
export interface AnglePick {
  kind: AngleKind;
  point: MeasurePoint;
  /**
   * Surface normal at the pick, for `'faces'` only.
   *
   * Carried on the pick rather than derived later because it is only knowable
   * at pick time: it comes from the raycast hit, and the stored point alone
   * cannot recover which face was under the cursor.
   */
  normal?: { x: number; y: number; z: number };
}

/** A fixed-length sequence in progress, not yet complete or cancelled. */
export interface ActiveAngle {
  kind: AngleKind;
  picks: AnglePick[];
}

/**
 * A finished angle measurement.
 *
 * Only the PICKS are stored, never the resulting degrees - the readout is
 * derived on render by `threePointAngle`. That follows `inclination.ts` rather
 * than `PolylineMeasurement` (which does store its `length`): an angle's value
 * is pure maths over its picks, so deriving it means a correction to the maths
 * retroactively fixes every measurement already on screen, and there is no
 * second copy of the answer to fall out of step with the picks.
 */
export interface AngleMeasurement {
  id: string;
  kind: AngleKind;
  picks: AnglePick[];
}

// ============================================================================
// Radius Measurement Types (issue #2737 item 2, split from #2199 §3)
// ============================================================================

/**
 * A radius/diameter click sequence in progress, not yet finished or
 * cancelled. Unbounded, like {@link ActivePolyline} rather than
 * {@link ActiveAngle}: `fitRadius` (measure-modes/radius.ts) takes three or
 * more picks and there is no fixed count at which the measurement finishes
 * itself, so the same explicit finish gesture polyline uses (double-click or
 * Enter) applies here too.
 */
export interface ActiveRadius {
  points: MeasurePoint[];
}

/**
 * A finished radius measurement. Only the PICKS are stored, never the fitted
 * radius/diameter — mirrors {@link AngleMeasurement}: the fit (including
 * which refusal reason, if any) is derived on render by `fitRadius`, so a
 * correction to the maths retroactively fixes every measurement already
 * listed rather than leaving a second, independently-stale copy of the
 * answer.
 */
export interface RadiusMeasurement {
  id: string;
  points: MeasurePoint[];
}

/** Orthogonal constraint axis type */
export type OrthogonalAxis = 'axis1' | 'axis2' | 'axis3';

/** Vec3 type for constraint calculations */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Orthogonal constraint for measurements (shift+drag) */
export interface MeasurementConstraintEdge {
  /** Three orthogonal axes for constraint snapping */
  axes: {
    axis1: Vec3;
    axis2: Vec3;
    axis3: Vec3;
  };
  /** Axis colors for visualization */
  colors: {
    axis1: string;
    axis2: string;
    axis3: string;
  };
  /** Currently active constraint axis (computed from cursor direction) */
  activeAxis: OrthogonalAxis | null;
}

// ============================================================================
// Edge Lock Types (Magnetic Snapping)
// ============================================================================

export interface EdgeLockState {
  /** The locked edge vertices (in world space) */
  edge: { v0: { x: number; y: number; z: number }; v1: { x: number; y: number; z: number } } | null;
  /** Which mesh the edge belongs to */
  meshExpressId: number | null;
  /** Current position along the edge (0-1, where 0 = v0, 1 = v1) */
  edgeT: number;
  /** Lock strength (increases over time while locked, affects escape threshold) */
  lockStrength: number;
  /** Is this a corner (vertex where 2+ edges meet)? */
  isCorner: boolean;
  /** Number of edges meeting at corner (valence) */
  cornerValence: number;
}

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
import type { InteractionMode as ControlsMode } from '@ifc-lite/renderer';
import type { LandXmlSchema, LandXmlTinDocument } from '../hooks/ingest/landXmlSemantics.js';
import type { LandXmlGeorefAssumption } from '../hooks/ingest/landXmlGeorefAssumptions.js';
import type { GaussianSplatModel } from '../hooks/ingest/gaussianIngest.js';
import type { ModelSpatialPlacement } from '../hooks/ingest/federationAlign.js';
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

// ============================================================================
// Multi-Model Federation Types
// ============================================================================

import type { IfcDataStore } from '@ifc-lite/parser';
import type { CoordinateInfo, EntityWorldAabb, GeometryResult, MeshData, ModelSpatialReference, PointCloudAsset } from '@ifc-lite/geometry';
import type { ModelLoadReportFields } from '../lib/loadReport'; // #3927 load report
export type AuthoringOverlayChannel = 'command' | 'grids' | 'proposal' | 'scan'; // authoring ghost-mesh channels (#6232); 'proposal': reviewed AI authoring (P15A); 'scan': scan-to-BIM detections (#6894)
/**
 * Compound identifier for entities across multiple models.
 *
 * Structurally identical to `@ifc-lite/sdk`'s EntityRef, but
 * defined locally because the desktop app bundles viewer source
 * via tsconfig path aliases and does not declare `@ifc-lite/sdk`
 * as a workspace dep — re-exporting from the SDK breaks the
 * desktop Vite build with an unresolvable module. Keep the
 * shapes in sync manually; both packages exhaustively test
 * EntityRef-shaped values, so drift will surface at the
 * federation boundary.
 */
export interface EntityRef {
  modelId: string;
  expressId: number;
}

/** IFC schema version enum for type safety */
export type SchemaVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';

export type GeometryLoadState =
  | 'pending'
  | 'opening'
  | 'streaming'
  | 'interactive'
  | 'complete'
  | 'error';

export type MetadataLoadState =
  | 'idle'
  | 'bootstrapping'
  | 'spatial-ready'
  | 'lazy'
  | 'querying'
  | 'complete'
  | 'error';

export type ModelSourceFile = File;
/** Complete model container for federation */
/**
 * A federated model's geometry as it stood before alignment re-baked it.
 * The whole set of channels `federationAlign.ts` overwrites — anything it
 * writes has to be in here or the restore is incomplete. Captured/restored
 * by the pair in `hooks/ingest/federationRealign.ts`. Invariant (#4970):
 * every array below is INDEX-ALIGNED with `geometryResult.meshes`; only
 * `growPreAlignment`/`prunePreAlignment` may change its length. */
export interface PreAlignmentSnapshot {
  /** One Float32Array per mesh, in `geometryResult.meshes` order. */
  positions: Float32Array[];
  /** Per mesh, sparse: `undefined` where the mesh carried no normals. Restored
   *  because alignment rotates normals in place, so repeated re-bakes would
   *  compound the rotation and drift the shading. */
  normals: (Float32Array | undefined)[];
  /**
   * Per mesh, sparse: the local-frame origin (`world = origin + position`),
   * `undefined` where the mesh carried none.
   *
   * Alignment folds each origin into the vertices and then ZEROES it — it does
   * not remove it — so there is no safe "leave the origin alone" reading of a
   * restore: leaving the zero misplaces the mesh by exactly the offset that was
   * folded in, which is the same damage as deleting it. Only putting the true
   * value back is correct. Measured at up to 54 m of displacement on the second
   * re-align of `Infra-Bridge.ifc`, and every model off the wasm local-frame
   * path carries origins.
   */
  origins: ([number, number, number] | undefined)[];
  /** Per inline point cloud, in `geometryResult.pointClouds` order: its origin
   *  and chunk (by reference; alignment replaces chunks, never mutates them).
   *  The RTC re-base and georeference alignment move clouds with the meshes
   *  (#10029), so a restore that put back only the meshes would split the model. */
  clouds?: { origin?: [number, number, number]; chunk: PointCloudAsset['chunk'] }[];
  /** The RTC/shift frame the positions are relative to, recovered before the
   *  new alignment is applied. */
  coordinateInfo: CoordinateInfo;
  /**
   * Per mesh, sparse: the per-entity world box (#1891), `undefined` where the
   * mesh carried none. Alignment REPLACES each box with one in the anchor's
   * frame, so a re-align run against already-aligned boxes would transform them
   * twice while the vertices started over from the snapshot — the box and its
   * mesh would part company again, silently.
   *
   * References, not copies: alignment never mutates a box in place, so the
   * snapshotted objects stay valid pre-alignment values.
   */
  geometryAabbs: (EntityWorldAabb | undefined)[];
  /**
   * `geometryResult.instancedGeometryAabbs`, where `undefined` is a VALUE — the
   * model had no instanced-only channel — and not a missing snapshot. Restoring
   * it unconditionally is what keeps capture and restore asking the same
   * question (#2005).
   */
  instancedGeometryAabbs: Map<number, EntityWorldAabb> | undefined;
}
export interface FederatedModel extends ModelLoadReportFields {
  hasOverlayCapacity?: boolean; // false when the overlay range is exhausted; unset counts as capacity.
  id: string; // UUID generated on load.
  name: string; // Display name (filename by default, user can rename)
  sourceFingerprint?: string; // Durable identity for persisted model filters.
  sourceContentHash?: string; // Full-content identity for workspace placements.
  sourceReadRefused?: boolean; // Explicit pre-acquisition refusal, distinct from a published load error (#10264).
  /** Parsed IFC data model */
  ifcDataStore: IfcDataStore | null;
  /** Non-IFC source semantics, kept outside the IFC data store by design; `terrainImagery` is imagery draped on it (#5942), provenance only. */
  landXmlDocument?: LandXmlTinDocument; terrainImagery?: import('../lib/terrain-imagery/drape-state.js').TerrainImageryDrape;
  /** How container rows hide/show their subtree (a Rhino layer, #10214); absent: rows act on direct members. */ containerVisibility?: import('../lib/container-visibility').ContainerVisibilityPlan;
  /** Truthful source schema; `schemaVersion` remains the compatibility store schema. */
  sourceSchema?: LandXmlSchema;
  /** Pre-tessellated geometry (with globalIds, not original expressIds) */
  geometryResult: GeometryResult | null;
  /** Format-neutral declared source frame for non-IFC geometry (LandXML/scans). */
  spatialReference?: ModelSpatialReference;
  /**
   * The LandXML georeferencing assumptions this model was ACTUALLY placed
   * under: each one was needed to align it and was chosen by the user (the
   * refusal's retry or the viewer settings). Absent when the placement rests
   * on declared CRSs alone, even if assumptions were enabled.
   */
  landXmlAssumptionsApplied?: readonly LandXmlGeorefAssumption[];
  /** IFC shared-height choice: true for omitted datums, unresolved for an unrecognized authored declaration. */
  ifcSharedVerticalDatumAssumed?: true | 'unresolved';
  /** Model-level visibility toggle */
  visible: boolean;
  /** UI collapse state in hierarchy panel */
  collapsed: boolean;
  schemaVersion: SchemaVersion; // IFC schema version
  loadedAt: number; // Load timestamp
  fileSize: number; // Original file size in bytes
  /** Original source handle used for explicit reload/reposition operations. */
  sourceFile?: ModelSourceFile;
  /**
   * Live File System Access handle captured when the model was opened on a
   * Chromium browser, via the picker (`showOpenFilePicker`) or by drag-drop
   * (`DataTransferItem.getAsFileSystemHandle`), through the toolbar, the
   * empty-state open, the command palette, or Add Model. Unlike `sourceFile`
   * (a frozen snapshot of the bytes at pick time), this can be re-read with
   * `getFile()` to pull the current on-disk contents, powering the "Refresh"
   * action (issue #1345). Absent for the `<input type="file">` fallback
   * (Firefox/Safari/insecure context), cache-restored models, and IFCX-composed
   * layers. Held in memory only; never serialized to cache.
   */
  sourceHandle?: FileSystemFileHandle;
  /** A model the processing server already processed: opened by reference, so there are no source bytes and no `sourceFile`. */
  processedModel?: import('@/lib/processed-model').ProcessedModelRecord;
  /** ID offset for this model (from FederationRegistry).
   * All mesh expressIds are globalIds = originalExpressId + idOffset
   * Use this to convert back to original IDs for property lookup
   */
  idOffset: number;
  /** Highest local expressId this model owns (reverse resolvers bound its global ids at `idOffset + maxExpressId`); after a later model's clamp, the published end, which can sit below the store's highest id. */
  maxExpressId: number;
  /** Unified ingest lifecycle state. */
  loadState?: 'pending' | 'streaming-geometry' | 'hydrating-metadata' | 'complete' | 'error';
  /** Present only on a retained-kernel load (#7955 M2): shape-only, with every unpublished product listed. */
  retainedGeometry?: import('./retainedGeometry.js').RetainedGeometrySummary;
  /** True when opened via read-only unbounded OPFS/WebGPU streaming (#13165). */
  isUnboundedStreaming?: boolean;
  /** Geometry-first readiness for large desktop loads. */
  geometryLoadState?: GeometryLoadState;
  /** Metadata availability state for lazy desktop loads. */
  metadataLoadState?: MetadataLoadState;
  /** True once the model is visibly interactive in the viewport. */
  interactiveReady?: boolean;
  /** Cache hit that published its metadata at the reopen mark; geometry restore not yet finished (lib/geometry-restore-gate.ts). */
  geometryRestorePending?: boolean;
  /** Cache state for the current load session. */
  cacheState?: 'none' | 'hit' | 'miss' | 'writing';
  /** Optional load error for this model. */
  loadError?: string | null;
  /**
   * Renderer handle for a streamed point cloud (LAS/LAZ) attached to
   * this model. Stored as a plain number so the field stays JSON-safe.
   * The viewport's removal effect calls `renderer.removePointCloudAsset`
   * when the model is dropped from the store.
   */
  pointCloudHandleId?: number;
  /** Resident Gaussian capture (#8565): the exact renderer-issued handle with its
   * uncalibrated placement and summary. Freed by `gaussianAssets` with the model. */
  gaussianSplat?: GaussianSplatModel;
  /**
   * This model's geometry as it stood before federation alignment re-baked it
   * into the anchor's viewer frame, or `undefined` when no alignment is applied
   * — a single-model load, the federation anchor itself, or a model that was
   * restored back into its own frame.
   *
   * ONE object rather than a field per channel, on purpose. Every channel here
   * is something the alignment overwrites, and a restore that puts back some of
   * them and not others is the defect this whole path keeps producing (#2005
   * lost the world boxes, #2007 the anchor, and the local-frame origins were
   * never captured at all). Grouping them makes "positions but no origins"
   * unrepresentable instead of merely unreachable: capture and restore cannot
   * drift apart, because there is one value to write and one to read.
   */
  preAlignment?: PreAlignmentSnapshot;
  /**
   * The anchor placement this model's geometry was re-baked into, set with a
   * `same-crs` or `reprojected` status and absent otherwise. Pinning another
   * anchor moves no mesh until a re-align, so anything placed next to the
   * meshes (the selected centreline, #9229) maps through this record, not
   * through the anchor the federation would pick now.
   */
  alignmentReference?: ModelSpatialPlacement;
  /**
   * How this model was placed in the current federation:
   *   - `'anchor'`       — this model drives the world frame, no alignment
   *   - `'same-crs'`     — vertex transform applied (shared projected CRS)
   *   - `'reprojected'`  — per-vertex proj4 hop into the anchor's CRS
   *   - `'identity'`     — same CRS and same MapConversion → no change needed
   *   - `'failed'`       — alignment could not be computed; model rendered in
   *                        its own local frame and likely at the wrong real
   *                        world position
   *   - `'none'`         — single-model load, first georeferenced model, or a
   *                        model that could not take part in the last
   *                        federation re-align (no geometry, or no georeference)
   */
  federationAlignmentStatus?: 'anchor' | 'same-crs' | 'reprojected' | 'identity' | 'failed' | 'none';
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
