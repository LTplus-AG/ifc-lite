/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Core types for 2D architectural drawing generation
 */

import type { LineCategory, VisibilityState } from './line-classification.js';
import type { PlanSymbol } from './symbols/opening-symbols.js';
import type { DoorOperationType, WindowPartitioningType } from './openings/operation-types.js';
import type { AnnotationFill, AnnotationText } from './annotation-types.js';

export type { AnnotationFill, AnnotationFillStyle, AnnotationText } from './annotation-types.js';

// VECTOR TYPES
// ═══════════════════════════════════════════════════════════════════════════

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════

export type SectionAxis = 'x' | 'y' | 'z';

export interface SectionPlaneConfig {
  /** Scene ids kept whole by all section planes; excluded entities emit no cut geometry (#8015). */
  sectionExcludedIds?: ReadonlySet<number>;
  /** Axis perpendicular to the section plane */
  axis: SectionAxis;
  /** Position along the axis in world units */
  position: number;
  /** Whether to flip the view direction */
  flipped: boolean;
  /**
   * Optional arbitrary-normal override (issue #243). When supplied, the
   * cutter uses this plane verbatim (`dot(p, normal) = distance`) and
   * projects intersection points to 2D via `(dot(p − origin, tangent),
   * dot(p − origin, bitangent))`. The cardinal `axis` / `position` /
   * `flipped` fields are then only used by downstream code that pre-dates
   * arbitrary planes (e.g. legacy SVG export); the geometry produced by
   * the cutter itself is correct for the explicit plane.
   *
   * `tangent` and `bitangent` MUST be the same basis the cap renderer
   * uses (`planeBasis(normal)` from `@ifc-lite/renderer`) so the round-
   * trip 3D→2D→3D in the cap pipeline stays exact.
   */
  customPlane?: {
    normal:    Vec3;
    /** Plane offset: `dot(pointOnPlane, normal)`. */
    distance:  number;
    /** Origin = the projected pick point on the plane (basis origin). */
    origin:    Vec3;
    tangent:   Vec3;
    bitangent: Vec3;
  };
}

export interface SectionConfig {
  /** Section plane definition */
  plane: SectionPlaneConfig;
  /** Depth range beyond cut plane to include for projection lines (world units) */
  projectionDepth: number;
  /**
   * Construction-projection band depths (issue #979). When set, projection
   * lines split into a VISIBLE band below the cut (thin solid) within
   * `projectionBelowDepth`, and an OVERHEAD band above the cut (dashed) within
   * `projectionAboveDepth`. Both default to `projectionDepth` when omitted, so
   * legacy callers keep their single-window behaviour.
   */
  projectionBelowDepth?: number;
  projectionAboveDepth?: number;
  clipProjectionBands?: boolean; // Clip exact bands before outlining (#6615).
  /** Whether to compute hidden lines */
  includeHiddenLines: boolean;
  /** Crease angle threshold in degrees (edges sharper than this are feature edges) */
  creaseAngle: number;
  /** Scale factor for output (e.g., 100 for 1:100) */
  scale: number;
}

export const DEFAULT_SECTION_CONFIG: Omit<SectionConfig, 'plane'> = {
  projectionDepth: 10,
  includeHiddenLines: true,
  creaseAngle: 30,
  scale: 100,
};

// ═══════════════════════════════════════════════════════════════════════════
// 2D GEOMETRY PRIMITIVES
// ═══════════════════════════════════════════════════════════════════════════

export interface Point2D {
  x: number;
  y: number;
}

export interface Line2D {
  start: Point2D;
  end: Point2D;
}

export interface Polyline2D {
  points: Point2D[];
  closed: boolean;
}

export interface Polygon2D {
  /** Outer boundary (counter-clockwise winding) */
  outer: Point2D[];
  /** Inner holes (clockwise winding) */
  holes: Point2D[][];
}

export interface Bounds2D {
  min: Point2D;
  max: Point2D;
}

// ═══════════════════════════════════════════════════════════════════════════
// LINE CLASSIFICATION
// ═══════════════════════════════════════════════════════════════════════════

export type { LineCategory, VisibilityState };

// ═══════════════════════════════════════════════════════════════════════════
// DRAWING ELEMENTS
// ═══════════════════════════════════════════════════════════════════════════

/** A classified line segment in the 2D drawing */
export interface DrawingLine {
  /** 2D line geometry */
  line: Line2D;
  /** Line classification */
  category: LineCategory;
  /** A `cut` line through an open surface (#8664): no polygon outlines it, so draw it. */
  openSurfaceCut?: true;
  /** Visibility after hidden line removal */
  visibility: VisibilityState;
  /** Source IFC entity expressId */
  entityId: number;
  /** IFC type name (e.g., "IfcWall") */
  ifcType: string;
  /** Model index for multi-model federation */
  modelIndex: number;
  /**
   * VIEW DEPTH at the line's start point (issue #2639, see the convention
   * comment in projection-bands.ts): the negated flip-adjusted signed depth,
   * so 0 at the cut plane, increasing into the kept half, smaller means
   * nearer the viewer. Hidden-line removal compares this against the
   * occluder depth buffer, which stores the same quantity.
   */
  depth: number;
  /**
   * View depth at the line's END point, when it differs from `depth` (e.g.
   * a sloped edge). The hidden-line classifier lerps `depth`..`depthEnd`
   * along the 2D line per sample; omitted means constant depth.
   */
  depthEnd?: number;
  /**
   * `depth` is the NEAREST extent of the element's own source (a profile
   * extrusion or a projected outline), not this edge's own depth. Another part
   * of the same element in front of it (a window's sash or glazing, #12711) is
   * then not an occluder, so hidden-line removal tests the edge against other
   * elements only. Lines carrying true per-edge depth omit it and are hidden
   * by their own element's surfaces as well.
   */
  nearestExtent?: true;
}

/** A polygon from section cut (used for hatching) */
export interface DrawingPolygon {
  /** 2D polygon geometry */
  polygon: Polygon2D;
  /** Source IFC entity expressId */
  entityId: number;
  /** IFC type name */
  ifcType: string;
  /** Model index for multi-model federation */
  modelIndex: number;
  /** True if from section cut, false if projection */
  isCut: boolean;
  /** Per-layer fill and identity. `color` (RGBA 0–1) is present only when the entity cut into
   *  >1 layer (an `IfcMaterialLayerSet` wall/slab, a frame+glass window), so each layer fills
   *  with its own colour; absent for single-material elements (keep the per-`ifcType` / per-entity
   *  fill). `materialId` is the layer's `IfcMaterial` (`MeshData.materialId`) when the mesh has one:
   *  same id space as `entityId`, so a federated session re-homes both and they resolve alike. */
  color?: [number, number, number, number];
  materialId?: number;
  sourceColor?: [number, number, number, number]; // source sub-mesh RGBA (absent when it has none); unlike `color`, set on single-material cuts too — the 3D cap's element-colour fill reads it
  /** Set on the OPAQUE BASE polygon emitted for a multi-material entity: the
   *  entity's full closed cross-section (built from the watertight union of all
   *  its layer bands, so it always closes). It is drawn BEHIND the per-layer
   *  colour fills in the 3D section overlay as a backstop, so a layer the
   *  reconstruction cannot resolve still shows solid cut material instead of a
   *  see-through hole. Carried only in `Drawing2D.layerBaseCutPolygons` (never in
   *  `cutPolygons`), so the flat 2D drawing / export / measure paths never see it. */
  isLayerBase?: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════
// INTERMEDIATE RESULTS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Raw cut segment before classification
 */
export interface CutSegment {
  /** 3D start point of cut */
  p0: Vec3;
  /** 3D end point of cut */
  p1: Vec3;
  /** 2D projected start point */
  p0_2d: Point2D;
  /** 2D projected end point */
  p1_2d: Point2D;
  /** Source entity ID */
  entityId: number;
  /** IFC type */
  ifcType: string;
  /** Model index */
  modelIndex: number;
  /** Source sub-mesh RGBA colour (0–1) and `IfcMaterial` id (`MeshData.color` / `.materialId`): the
   *  polygon builder splits one entity's cut into per-layer loops on both. Absent when the mesh has none. */
  color?: [number, number, number, number];
  materialId?: number;
  /** Max |coordinate| of the source triangle's LOCAL vertex positions —
   *  i.e. the `Float32Array` values BEFORE the per-mesh RTC `origin` was
   *  added. This is the quantity that actually bounds float32 rounding
   *  noise (quantization happens when the mesh is authored in its local
   *  frame, not when a double-precision `origin` is added afterward), so
   *  it must be used instead of `p0_2d`/`p1_2d`'s world-frame magnitude
   *  when sizing a scale-aware weld tolerance — otherwise a small element
   *  sitting at a large RTC origin gets a tolerance scaled to its
   *  distance from the model origin instead of its own extent (#2622).
   *  Absent when the segment wasn't produced by `SectionCutter` (e.g.
   *  hand-built test fixtures), in which case callers fall back to the
   *  segment's own 2D coordinate magnitude. */
  localMaxCoord?: number;
}

/**
 * Result from section cutting a single mesh
 */
export interface MeshCutResult {
  /** Cut line segments */
  segments: CutSegment[];
  /** Number of triangles processed */
  trianglesProcessed: number;
  /** Number of triangles that intersected the plane */
  trianglesIntersected: number;
}

/**
 * Result from cutting all meshes
 */
export interface SectionCutResult {
  /** All cut segments */
  segments: CutSegment[];
  /** Reconstructed polygons per entity */
  polygons: DrawingPolygon[];
  /** Segments through open surfaces (#8664): no polygon covers these. */
  openSurfaceSegments: Set<CutSegment>;
  /** Processing statistics */
  stats: {
    totalTriangles: number;
    intersectedTriangles: number;
    segmentCount: number;
    polygonCount: number;
    processingTimeMs: number;
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// COMPLETE DRAWING OUTPUT
// ═══════════════════════════════════════════════════════════════════════════

/** One storey's level marker, in drawing space (metres, Y up the section's vertical axis): a datum `line` from the `symbol` (an inverted triangle, apex on the line) to the far end, and a `label` text set on the side facing away from the drawing. */
export interface LevelMarker {
  name: string;
  /** Height above the project's ±0.00 in metres (the label's number). */
  elevation: number;
  /** Drawing Y of the datum line. */
  y: number;
  /** `"<name> ±0.00"` or `"<name> +3.00"`. */
  label: string;
  line: Line2D;
  symbol: Line2D[];
  text: { at: Point2D; heightM: number; value: string };
  /** Symbol width and label height on paper (mm) the geometry was sized for; an SVG export at another scale keeps them. */
  paperMm?: { symbol: number; text: number };
}

/**
 * Complete 2D drawing result
 */
export interface Drawing2D {
  /** Section configuration used */
  config: SectionConfig;
  /** All classified lines */
  lines: DrawingLine[];
  /** Cut polygons (for hatching) */
  cutPolygons: DrawingPolygon[];
  /** Opaque base cross-sections (one set per multi-material entity) drawn behind
   *  the per-layer fills in the 3D section overlay so a cut never reads hollow.
   *  Consumed ONLY by the 3D overlay; absent from `cutPolygons` so the flat 2D
   *  drawing, SVG export, and measure/snap paths are unaffected. Empty/omitted
   *  when no multi-material (layered) element is cut. */
  layerBaseCutPolygons?: DrawingPolygon[];
  /** Projection polygons (visible surfaces beyond cut) */
  projectionPolygons: DrawingPolygon[];
  /** Door and window symbols standing in for their bodies, and stair arrows; set by `generateFloorPlan`. */
  planSymbols?: PlanSymbol[];
  /** Authored `IfcAnnotation` text (SVG layer `annotation-text`, DXF layer `IFC-ANNOTATION-TEXT`). */
  annotationTexts?: AnnotationText[];
  /** Authored `IfcAnnotationFillArea` regions (SVG layer `annotation-fill`, DXF layer `IFC-ANNOTATION-FILL`). */
  annotationFills?: AnnotationFill[];
  /** Storey level markers of a vertical section or elevation; set by `withLevelMarkers`. */
  levelMarkers?: LevelMarker[];
  /** Bounding box in 2D drawing space (includes generation-scale level markers when present) */
  bounds: Bounds2D;
  /** Pre-marker geometry bounds preserved by `withLevelMarkers` so paper-mm fits never double-count generation-scale marker padding. */
  geometryBounds?: Bounds2D;
  /** Processing statistics */
  stats: {
    cutLineCount: number;
    projectionLineCount: number;
    hiddenLineCount: number;
    silhouetteLineCount: number;
    polygonCount: number;
    totalTriangles: number;
    processingTimeMs: number;
  };
}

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

// ═══════════════════════════════════════════════════════════════════════════
// UTILITY TYPES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Entity key for grouping geometry
 */
export type EntityKey = `${number}:${number}`; // modelIndex:entityId

/**
 * Create entity key from components
 */
export function makeEntityKey(modelIndex: number, entityId: number): EntityKey {
  return `${modelIndex}:${entityId}`;
}

/**
 * A triangulation-edge `cut` line whose geometry a polygon outline already draws,
 * so renderers of `cutPolygons` skip it. Open-surface cuts have no such outline.
 */
export function isPolygonCutLine(line: DrawingLine): boolean {
  return line.category === 'cut' && !line.openSurfaceCut;
}

/**
 * The category whose style an exporter draws a line in: a hidden line takes the
 * hidden style whatever its category, e.g. overhead edges emitted as
 * `projection` + `hidden` by the projection bands (#12617).
 */
export function styleCategoryOf(line: DrawingLine): LineCategory {
  return line.visibility === 'hidden' ? 'hidden' : line.category;
}

/**
 * Parse entity key back to components
 */
export function parseEntityKey(key: EntityKey): { modelIndex: number; entityId: number } {
  const parts = key.split(':');
  if (parts.length !== 2) {
    throw new Error(`Invalid entity key format: "${key}". Expected "modelIndex:entityId"`);
  }
  const modelIndex = Number(parts[0]);
  const entityId = Number(parts[1]);
  if (!Number.isFinite(modelIndex) || !Number.isFinite(entityId)) {
    throw new Error(`Invalid entity key values: "${key}". Both modelIndex and entityId must be valid numbers`);
  }
  return { modelIndex, entityId };
}

/**
 * Stable string key for an RGBA colour (0–1), quantised to 8-bit so
 * floating-point noise from the cut never splits one material into two groups.
 * `null`/`undefined` colours collapse to a single `"none"` bucket so an entity
 * with no colour data still groups as one polygon (the pre-colour behaviour).
 */
export function colorKey(color?: [number, number, number, number] | null): string {
  if (!color) return 'none';
  const q = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return `${q(color[0])},${q(color[1])},${q(color[2])},${q(color[3])}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// OPENING AND RELATIONSHIP TYPES
// ═══════════════════════════════════════════════════════════════════════════

export type { DoorOperationType, WindowPartitioningType } from './openings/operation-types.js';

/**
 * Information about an opening (door, window, or void)
 */
export interface OpeningInfo {
  /** Type of opening */
  type: 'door' | 'window' | 'opening';
  /** Express ID of the opening element */
  openingId: number;
  /** Express ID of the host element (wall, slab, etc.) */
  hostElementId: number;
  /** Express ID of the filling element (door/window), if any */
  fillingElementId?: number;
  /** IFC type of the filling element */
  fillingType?: string;
  /** Opening width in world units */
  width: number;
  /** Opening height in world units */
  height: number;
  /** 3D bounding box of the opening */
  bounds3D: {
    min: Vec3;
    max: Vec3;
  };
  /** Door operation type (for doors) */
  doorOperation?: DoorOperationType;
  /** Window partitioning type (for windows) */
  windowPartitioning?: WindowPartitioningType;
  /** Model index for multi-model federation */
  modelIndex: number;
}

/**
 * Relationship data for opening-aware drawing generation
 */
export interface OpeningRelationships {
  /** Map of host element ID to opening IDs that void it */
  voidedBy: Map<number, number[]>;
  /** Map of opening ID to filling element ID (door/window) */
  filledBy: Map<number, number>;
  /** Map of opening/filling element ID to opening info */
  openingInfo: Map<number, OpeningInfo>;
}

/**
 * Void relationship from IfcRelVoidsElement
 */
export interface VoidRelationship {
  /** Host element express ID (wall, slab, etc.) */
  hostId: number;
  /** Opening element express ID */
  openingId: number;
}

/**
 * Fill relationship from IfcRelFillsElement
 */
export interface FillRelationship {
  /** Opening element express ID */
  openingId: number;
  /** Filling element express ID (door, window) */
  elementId: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// LINE WEIGHT AND STYLE TYPES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Line weight classification for architectural drawings
 */
export type LineWeight = 'heavy' | 'medium' | 'light' | 'hairline';

/**
 * Line style for different element types
 */
export type LineStyle = 'solid' | 'dashed' | 'dotted' | 'centerline' | 'phantom';

/**
 * Semantic line type for architectural categorization
 */
export type SemanticLineType =
  | 'wall-cut'
  | 'wall-projection'
  | 'column-cut'
  | 'slab-cut'
  | 'opening-frame'
  | 'door-swing'
  | 'door-leaf'
  | 'window-frame'
  | 'window-mullion'
  | 'stair-cut'
  | 'stair-nosing'
  | 'furniture'
  | 'equipment'
  | 'annotation'
  | 'dimension'
  | 'hidden'
  | 'centerline';

/**
 * Line weight configuration
 */
export interface LineWeightConfig {
  weight: LineWeight;
  /** Width in mm for SVG output */
  widthMm: number;
  style: LineStyle;
}

/**
 * Extended drawing line with architectural styling
 */
export interface ArchitecturalLine extends DrawingLine {
  /** Line weight for rendering */
  lineWeight: LineWeight;
  /** Line style (solid, dashed, etc.) */
  lineStyle: LineStyle;
  /** Semantic type for layer assignment */
  semanticType: SemanticLineType;
}

// ═══════════════════════════════════════════════════════════════════════════
// ARCHITECTURAL SYMBOL TYPES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Type of architectural symbol
 */
export type SymbolType =
  | 'door-swing'
  | 'door-sliding'
  | 'door-folding'
  | 'door-revolving'
  | 'window-frame'
  | 'stair-arrow'
  | 'north-arrow'
  | 'section-mark'
  | 'level-mark';

/**
 * Architectural symbol for 2D drawings
 */
export interface ArchitecturalSymbol {
  /** Symbol type */
  type: SymbolType;
  /** Position in 2D drawing space */
  position: Point2D;
  /** Rotation angle in radians */
  rotation: number;
  /** Scale factor */
  scale: number;
  /** Symbol-specific parameters */
  parameters: SymbolParameters;
  /** Associated entity ID (if any) */
  entityId?: number;
  /** Model index */
  modelIndex?: number;
}

/**
 * Parameters for door swing symbol
 */
export interface DoorSwingParameters {
  /** Door leaf width */
  width: number;
  /** Swing direction: 1 = counter-clockwise, -1 = clockwise */
  swingDirection: 1 | -1;
  /** Swing angle in radians (typically π/2) */
  swingAngle: number;
  /** Hinge position */
  hingePoint: Point2D;
  /** Whether this is a double door */
  isDouble: boolean;
}

/**
 * Parameters for sliding door symbol
 */
export interface SlidingDoorParameters {
  /** Door panel width */
  width: number;
  /** Slide direction: 1 = positive, -1 = negative */
  slideDirection: 1 | -1;
  /** Number of panels */
  panelCount: number;
}

/**
 * Parameters for window frame symbol
 */
export interface WindowFrameParameters {
  /** Window width */
  width: number;
  /** Frame depth (thickness shown in plan) */
  frameDepth: number;
  /** Number of mullions */
  mullionCount: number;
}

/**
 * Parameters for stair arrow symbol
 */
export interface StairArrowParameters {
  /** Direction: 'up' or 'down' */
  direction: 'up' | 'down';
  /** Arrow length */
  length: number;
  /** Number of risers to label */
  riserCount?: number;
}

/**
 * Union type for all symbol parameters
 */
export type SymbolParameters =
  | DoorSwingParameters
  | SlidingDoorParameters
  | WindowFrameParameters
  | StairArrowParameters
  | Record<string, number | string | boolean>;

// ═══════════════════════════════════════════════════════════════════════════
// LAYER TYPES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * AIA layer naming convention codes
 */
export type AIALayerCode =
  | 'A-WALL'      // Walls
  | 'A-WALL-FULL' // Full-height walls
  | 'A-WALL-PRHT' // Partial-height walls
  | 'A-DOOR'      // Doors
  | 'A-GLAZ'      // Glazing/Windows
  | 'A-COLS'      // Columns
  | 'A-FLOR'      // Floor information
  | 'A-CLNG'      // Ceiling information
  | 'A-ROOF'      // Roof information
  | 'A-STRS'      // Stairs
  | 'A-FURN'      // Furniture
  | 'A-EQPM'      // Equipment
  | 'A-PATT'      // Hatching patterns
  | 'A-ANNO'      // Annotations
  | 'A-DIMS'      // Dimensions
  | 'A-SYMB'      // Symbols
  | 'A-DETL'      // Details
  | 'A-ELEV'      // Elevations
  | 'A-SECT'      // Sections
  | 'A-HIDN';     // Hidden lines

/**
 * Layer definition for SVG export
 */
export interface LayerDefinition {
  /** Layer ID (for SVG) */
  id: string;
  /** AIA layer code */
  aiaCode: AIALayerCode;
  /** Human-readable label */
  label: string;
  /** Default visibility */
  visible: boolean;
  /** Default line weight for layer */
  defaultWeight: LineWeight;
  /** Layer color (CSS color string) */
  color: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// ENHANCED DRAWING OUTPUT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Drawing context with relationships for architectural generation
 */
export interface DrawingContext {
  /** Relationship data for openings */
  relationships?: {
    voids: VoidRelationship[];
    fills: FillRelationship[];
  };
  /** Entity metadata (bounding boxes, properties) */
  entityMetadata?: Map<number, EntityMetadata>;
}

/**
 * Metadata for an IFC entity
 */
export interface EntityMetadata {
  /** IFC type name */
  ifcType: string;
  /** 3D bounding box */
  bounds?: { min: Vec3; max: Vec3 };
  /** Property set values (for door operation, etc.) */
  properties?: Record<string, unknown>;
  /** Host-supplied `OperationType` of the element's type (`IfcDoorType`; `IfcDoorStyle` in IFC2X3), used when a door's own is NOTDEFINED or absent. drawing-2d does not resolve `IfcRelDefinesByType`. */
  typeOperationType?: string;
}

/**
 * Enhanced 2D drawing with architectural features
 */
export interface ArchitecturalDrawing2D extends Drawing2D {
  /** Architectural symbols (door swings, etc.) */
  symbols: ArchitecturalSymbol[];
  /** Layer definitions */
  layers: LayerDefinition[];
  /** Lines with architectural styling */
  architecturalLines: ArchitecturalLine[];
  /** Opening relationships used */
  openings: OpeningInfo[];
}
