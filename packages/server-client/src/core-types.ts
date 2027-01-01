// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Georeferencing } from './georeferencing.js';
import type { GeometryDiagnostics } from './geometry-diagnostics-types.js';

/**
 * Configuration options for the IFC server client.
 */
export interface ServerConfig {
  /** Base URL of the IFC-Lite server (e.g., 'https://ifc-lite.railway.app') */
  baseUrl: string;
  /** Request timeout in milliseconds (default: 300000 = 5 minutes) */
  timeout?: number;
  /**
   * Bearer token sent as `Authorization: Bearer <token>` on every request.
   * Required when the server sets `IFC_SERVER_API_TOKEN` (its parse/cache
   * routes then reject unauthenticated calls); previously no TS client
   * could authenticate at all (alignment audit).
   */
  token?: string;
}

/**
 * Individual mesh data with geometry and metadata.
 */
export interface MeshData {
  /** Express ID of the IFC element */
  express_id: number;
  /** IFC type name (e.g., "IfcWall") */
  ifc_type: string;
  /**
   * Vertex positions as flat array (x, y, z triplets), in **Y-up metres**.
   * Every server transport (JSON, parquet, optimized parquet) emits the same
   * Y-up frame — the server converts from IFC Z-up once, in one place. See
   * `origin`: the world position of vertex i is `origin + positions[3i..3i+3]`.
   */
  positions: Float32Array;
  /** Vertex normals as flat array (x, y, z triplets) */
  normals: Float32Array;
  /** Triangle indices */
  indices: Uint32Array;
  /** RGBA color [r, g, b, a] in 0-1 range */
  color: [number, number, number, number];
  /** IfcGloballyUniqueId of the source element, when extracted. */
  global_id?: string;
  /** Element Name attribute, when extracted. */
  name?: string;
  /** Presentation layer assignment, when extracted. */
  presentation_layer?: string;
  /** Resolved material name for this (sub-)mesh, when known. */
  material_name?: string;
  /**
   * The `IfcRepresentationItem` this (sub-)mesh was tessellated from — ALWAYS a
   * representation item, never a material. Before #3199 the server sent an
   * `IfcMaterial` id here for material-layered walls, so a consumer following it
   * to source landed on the wrong entity. Absent where the identity is genuinely
   * merged away (single-mesh fallback, cached `IfcMappedItem`, instanced).
   *
   * Never `0`: `#0` is not a STEP instance name. The same filter applies to
   * `material_id` below.
   */
  geometry_item_id?: number;
  /**
   * The `IfcMaterial` whose layer this (sub-)mesh slices — ALWAYS a material,
   * never a representation item. DISJOINT from `geometry_item_id`: the server
   * never sends both. Never `0` either, and here that is load-bearing rather
   * than trivially true: an unreferenced layer (an air gap) decodes to
   * `material_id 0` in the mesher, and is sent as ABSENT rather than as
   * `IfcMaterial #0`, which is not an entity anyone can navigate to (#3199).
   */
  material_id?: number;
  /**
   * IFC-authored metallic factor in `[0, 1]` (#5984), from the
   * `IfcSurfaceStyleRendering` the mesh's colour came from. Absent when the
   * file authored no metal evidence; the renderer then keeps its default.
   */
  metallic?: number;
  /**
   * IFC-authored roughness in `[0, 1]` (#5984), same source as `metallic`.
   * Absent when unauthored. `0` is a real value (mirror-smooth glass), so test
   * it with `!== undefined`, never for truthiness.
   */
  roughness?: number;
  /** Space/zone properties attached to the element, when extracted. */
  properties?: Record<string, string>;
  /**
   * Per-mesh local-frame origin in Y-up metres: world vertex = `origin +
   * position` (issue #1841). Mirrors the canonical `@ifc-lite/geometry`
   * `MeshData.origin`. Absent (⇒ `[0,0,0]`) means `positions` are already
   * absolute world coords — the world-baked default. The renderer applies it as
   * a per-batch translation, so building/georef-scale placement never collapses
   * to the world origin and repeated (instanced) elements place correctly.
   */
  origin?: [number, number, number];
  /**
   * Geometry provenance for the viewer's Model/Types switch (issue #1841),
   * mirroring the canonical `MeshData.geometryClass`: 0 = occurrence,
   * 1 = orphan type-product map, 2 = instanced type-library template (must NOT
   * be drawn in the normal view — doing so duplicates geometry). Absent ⇒ 0.
   */
  geometry_class?: number;
}

/**
 * Model metadata extracted from the IFC file.
 */
export interface ModelMetadata {
  /** IFC schema version (e.g., "IFC2X3", "IFC4", "IFC4X3") */
  schema_version: string;
  /** Total number of entities in the file */
  entity_count: number;
  /** Geometry jobs scheduled: one per geometry-bearing product and one per type-only representation map (#8341). */
  geometry_entity_count: number;
  /** Coordinate system information */
  coordinate_info: CoordinateInfo;
  /**
   * Length unit scale to convert model length values to metres (e.g. `0.001`
   * for millimetres). Absent on older servers or when `length_unit_refused` is
   * set — in both cases there is no usable scale and exports treat the length
   * unit as unknown rather than assuming `1`.
   */
  length_unit_scale?: number;
  /** Express id of the unit whose length factor is unusable (zero, negative or
   *  non-finite): no geometry was meshed and `length_unit_scale` is absent. */
  length_unit_refused?: number;
  /**
   * Georeferencing (`IfcMapConversion` + `IfcProjectedCRS`). Absent when the
   * model carries no map-conversion data.
   */
  georeferencing?: Georeferencing;
  /**
   * Metres per length unit of the later IfcProject the georeference belongs to, when it is not
   * `length_unit_scale` (#14634). Read the map conversion with this unit.
   */
  georeferencing_length_unit_scale?: number;
  /**
   * The later IfcProject the georeference belongs to, when its units cannot be read: the coordinate operation is
   * dropped and its CRS kept, or the site elevation left out (#14634).
   */
  georeferencing_units_refused?: number;
  /** Area unit scale to square metres when the first project declares AREAUNIT. */
  area_unit_scale?: number;
  area_unit_status?: string;
  volume_unit_scale?: number;
  volume_unit_status?: string;
  time_unit_scale?: number;
  time_unit_status?: string;
  mass_unit_scale?: number;
  mass_unit_status?: string;
  /** Every IfcProject in file order, with that project's declared units. */
  projects?: Array<{
    project_id: number;
    length_unit_scale?: number;
    length_unit_status?: string;
    area_unit_scale?: number;
    area_unit_status?: string;
    volume_unit_scale?: number;
    volume_unit_status?: string;
  }>;
}

/**
 * Coordinate system information.
 */
export interface CoordinateInfo {
  /** Origin shift applied to coordinates (for RTC rendering) */
  origin_shift: [number, number, number];
  /** Whether the model is geo-referenced */
  is_geo_referenced: boolean;
}

/**
 * Processing statistics.
 */
export interface ProcessingStats {
  /** Total number of meshes generated */
  total_meshes: number;
  /** Total number of vertices */
  total_vertices: number;
  /** Total number of triangles */
  total_triangles: number;
  /** Time spent parsing entities (ms) */
  parse_time_ms: number;
  /** Time spent scanning entities and building job lists (ms). */
  entity_scan_time_ms?: number;
  /** Time spent resolving lookups, styles, and optional metadata (ms). */
  lookup_time_ms?: number;
  /** Time spent in geometry preprocessing before extraction (ms). */
  preprocess_time_ms?: number;
  /** Time spent processing geometry (ms) */
  geometry_time_ms: number;
  /** Total processing time (ms) */
  total_time_ms: number;
  /** Whether result was from cache */
  from_cache: boolean;
  /**
   * Total CSG boolean failures recorded during geometry extraction (the
   * server-side mirror of the browser console CSG diagnostics). Optional:
   * absent on responses from servers predating this field.
   */
  total_csg_failures?: number;
  /** Number of distinct products with at least one CSG failure. */
  products_with_failures?: number;
  /**
   * Full CSG / opening diagnostics aggregated by the native geometry pass (the
   * `GeometryDiagnostics` contract; fields are camelCase to match the Rust
   * `rename_all`). Absent on responses from servers predating this field, or when
   * nothing diagnostic-worthy happened.
   */
  geometry_diagnostics?: GeometryDiagnostics;
}
