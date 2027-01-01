/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Core types for 2D architectural drawing generation
 */

import type { DrawingLine } from './drawing-line-types.js';
import type { LineCategory, VisibilityState } from './line-classification.js';
import type { PlanSymbol } from './symbols/opening-symbols.js';
import type { DrawingAnnotations } from './annotation-types.js';

export type { AnnotationFill, AnnotationFillStyle, AnnotationText } from './annotation-types.js';
import type { CutJoinOutline } from './cut-join-types.js';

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

export type { DrawingLine } from './drawing-line-types.js';

/** A polygon from section cut (used for hatching) */
export interface DrawingPolygon extends CutJoinOutline {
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
  /** Local triangle coordinate magnitude whose `2⁻²²` bounds float32 noise in
   *  `p0_2d`/`p1_2d` before the RTC origin is added. `cutPointNoiseCoord`
   *  uses the in-plane directions and cut-normal distance at each crossing
   *  edge. Weld tolerances use this magnitude so a small element at a large
   *  RTC origin keeps a tolerance scaled to the element (#2622).
   *  If absent (e.g. a hand-built segment), callers use the segment's own 2D magnitude. */
  localMaxCoord?: number;
  /** @internal For the cutter and the polygon builder only, may change without notice.
   *  Whether `p0`-`p1` runs the other way than the source triangle's winding asks for. Taken the right way
   *  round, the cut lines of a closed body all have its inside on the same side, so their signed areas add up
   *  to its area. Absent when the source does not say (the GPU cutter, a hand-built segment). */
  reversed?: boolean;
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
export interface Drawing2D extends DrawingAnnotations {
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
  /** Door and window symbols replace their bodies via `withoutSymbolizedBodies`. Stair arrows and elevation opening lines keep their bodies. */
  planSymbols?: PlanSymbol[];
  /** Design-grid axes with their bubbles and tags (#12776). Set, even empty, when the drawing owns the grid. */
  gridSymbols?: import('./grid-symbols.js').GridSymbol[];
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
// RE-EXPORTED TYPE MODULES
// ═══════════════════════════════════════════════════════════════════════════

export type { EdgeData, MeshOutline2D, ProfileEntry } from './projection-types.js';
export type { DoorOperationType, WindowPartitioningType } from './openings/operation-types.js';
export type {
  OpeningInfo, OpeningRelationships, VoidRelationship, FillRelationship, LineWeight,
  LineStyle, SemanticLineType, LineWeightConfig, ArchitecturalLine, SymbolType,
  ArchitecturalSymbol, DoorSwingParameters, SlidingDoorParameters, WindowFrameParameters, StairArrowParameters,
  SymbolParameters, AIALayerCode, LayerDefinition, DrawingContext, EntityMetadata,
  ArchitecturalDrawing2D,
} from './architectural-types.js';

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
