/* tslint:disable */
/* eslint-disable */

/** Every field is optional; absent or `undefined` means the default. Unknown fields and non-finite numbers are refused. Lengths in metres; pass plane coordinates local to the slab (f32 input). */
export interface ScanOutlineOptionsJs {
    /** Fixed cell edge; omit to pick it from the point density between minCellSize and maxCellSize. */
    cellSize?: number;
    /** Default 0.02, at least 0.001. */ minCellSize?: number;
    /** Default 0.05. */ maxCellSize?: number;
    /** Adaptive cells grow until the median occupied cell holds this many points. Default 6. */
    targetPointsPerCell?: number;
    /** Cell budget for the padded grid, from (2·pad + 1)² (81 with the defaults) up to 67108864. Default 16777216; hitting it sets diagnostics.cellCapHit. */
    maxCells?: number;
    /** Default 1. */ minPointsPerCell?: number;
    /** A cell is occupied from this fraction of the median occupied-cell count. Default 0.25. */
    noiseFraction?: number;
    /** Widest gap the closing bridges, about a wall thickness; clamped to 0.5. Default 0.3. */
    maxGap?: number;
    /** Speckle opening radius in cells (0 disables). Default 1. */ openRadiusCells?: number;
    /** Solid components below this area (m²) are dropped. Default 0.02. */ minComponentArea?: number;
    /** Enclosed holes below this area (m²) are filled. Default 0.5. */ minHoleArea?: number;
    /** Douglas-Peucker tolerance in cells. Default 1.5. */ simplifyToleranceCells?: number;
    /** Refit edges to the points. Default true. */ snap?: boolean;
    /** Evidence band beside an edge, in cells (at most 16). Default 3. */ snapDistanceCells?: number;
    /** Fewest points to refit an edge. Default 8. */ minSnapPoints?: number;
    /** Largest squaring move, in cells (at most 32). Default 4. */ maxVertexMoveCells?: number;
    /** Square edges to the dominant direction. Default true. */ square?: boolean;
    /** Default 3. */ squareAngleToleranceDeg?: number;
    /** Squares edges whose ends move at most this far. Default 0.03. */ squareOffsetTolerance?: number;
}
/** world = origin + u * uAxis + v * vAxis */
export interface ScanOutlinePlaneFrameJs {
    origin: [number, number, number];
    uAxis: [number, number, number];
    vAxis: [number, number, number];
}
export interface ScanOutlineDiagnosticsJs {
    inputPoints: number; usedPoints: number; nonFinitePoints: number; outlierPoints: number;
    cellSize: number; gridWidth: number; gridHeight: number;
    cellCapHit: boolean; maxGapClamped: boolean; countThreshold: number;
    /** f32 step at the largest input coordinate; `coordinatePrecisionDegraded` when above a tenth of a cell. Pass coordinates local to the slab. */
    coordinateSpacingMetres: number; coordinatePrecisionDegraded: boolean;
    occupiedCells: number; solidCells: number; componentsDropped: number; holesFilled: number;
    ringCount: number; outerRingCount: number; holeRingCount: number; vertexCount: number;
    simplifyReinsertions: number; snappedEdges: number;
    /** Degrees in [0, 90); absent when no edge was long enough to tell. */
    dominantAngleDeg?: number;
    squaredEdges: number; revertedMoves: number;
}



export interface LandXmlTerrainOptionsJs {
    /** `YYYY-MM-DD`, the required `LandXML@date`; the caller owns the clock. */
    date: string;
    /** `HH:MM:SS`, the required `LandXML@time`. */
    time: string;
    /** Default `'metre'`. US survey feet write elevations in international feet (LandXML 1.2 has no US-survey-foot elevation unit); both are declared. */
    linearUnit?: 'metre' | 'internationalFoot' | 'usSurveyFoot';
    /** Decimal places in the written unit, 0 to 9. Default 6. */
    decimals?: number;
    /** `Surface@name` per product; a blank name keeps the IFC name. */
    surfaceNames?: { productId: number; name: string }[];
}



export interface LandXmlTinDocumentJs {
    format: "landxml";
    schema: "LandXML-1.0" | "LandXML-1.1" | "LandXML-1.2";
    capabilities: { renderable_tin: boolean; preserved_only_surfaces: number; unknown_extensions: number };
    version: string;
    /** serde_wasm_bindgen omits an absent Rust Option field rather than serializing null. `assumed` is true only when these units came from `LandXmlParseOptionsJs.assumedLinearUnit`, never from a declared LandXML/Units element (#5175). */
    units?: { linear_unit: string; elevation_unit: string; linear_scale_to_meters: number; elevation_scale_to_meters: number; assumed: boolean };
    surfaces: LandXmlSurfaceJs[];
    pipe_networks?: LandXmlPipeNetworkDocumentJs;
    extensions: LandXmlExtensionJs[];
    warnings: string[];
    alignments: LandXmlAlignmentSummaryJs[]; profiles: LandXmlProfileJs[];
    cross_sections: LandXmlCrossSectionJs[]; cross_section_surfaces: LandXmlCrossSectionSurfaceJs[];
    roadways: LandXmlRoadwayJs[]; capability_diagnostics: LandXmlCapabilityDiagnosticJs[];
    preserved_only_extensions: LandXmlPreservedOnlyExtensionJs[];
    /** COGO, parcel and plan-feature records from the same source bytes. */
    plan: LandXmlPlanDocumentJs;
}
export interface LandXmlPlanDocumentJs {
    schema: "LandXML-1.0" | "LandXML-1.1" | "LandXML-1.2"; version: string;
    capability_diagnostics: LandXmlCapabilityDiagnosticJs[];
    area_unit?: string; area_scale_to_square_meters?: number;
    cogo_points: LandXmlCgPointJs[]; monuments: LandXmlMonumentJs[];
    plan_features: LandXmlPlanFeatureJs[]; parcels: LandXmlParcelJs[]; warnings: string[];
    source_batches: LandXmlPlanSourceBatchJs[]; parcel_probes: LandXmlParcelProbeJs[];
    resolved_monuments: LandXmlResolvedMonumentJs[]; resolved_geometry: LandXmlResolvedGeometryJs[];
}
export interface LandXmlPlanSourceBatchJs { source_ids: string[]; }
export interface LandXmlParcelProbeJs { source_id: string; state: { kind: "analytic" } | { kind: "preserved_only"; reason: string }; perimeter_in_declared_linear_units?: number; area_in_declared_square_units?: number; declared_area?: number; declared_perimeter?: number; perimeter_in_meters?: number; area_in_square_meters?: number; }
export interface LandXmlResolvedMonumentJs { source_id: string; point?: LandXmlPlanPointJs; }
export interface LandXmlResolvedGeometryJs { source_id: string; start?: LandXmlPlanPointJs; end?: LandXmlPlanPointJs; center?: LandXmlPlanPointJs; pi?: LandXmlPlanPointJs; }
export interface LandXmlPlanPointJs { northing: number; easting: number; elevation?: number; }
export interface LandXmlCgPointJs { source_id: string; scope_id: string; ordinal: number; name?: string; code?: string; description?: string; point?: LandXmlPlanPointJs; pnt_ref?: string; properties: Record<string, string>; }
export interface LandXmlMonumentJs { source_id: string; point_scope_id?: string; ordinal: number; name?: string; code?: string; description?: string; pnt_ref?: string; point?: LandXmlPlanPointJs; properties: Record<string, string>; }
export interface LandXmlPlanFeatureJs { source_id: string; ordinal: number; name?: string; code?: string; description?: string; properties: Record<string, string>; locations: LandXmlPlanPointLocationJs[]; geometry: LandXmlPlanGeometryJs[]; }
export interface LandXmlParcelJs { source_id: string; ordinal: number; name?: string; code?: string; description?: string; title?: string; declared_area?: number; declared_perimeter?: number; declared_area_unit?: string; properties: Record<string, string>; loops: LandXmlPlanGeometryJs[][]; preservation_reason?: string; }
export interface LandXmlPlanGeometryJs { source_id: string; ordinal: number; kind: "line" | "curve" | "irregular_line"; point_scope_id?: string; start: LandXmlPlanPointLocationJs; end: LandXmlPlanPointLocationJs; center?: LandXmlPlanPointLocationJs; pi?: LandXmlPlanPointLocationJs; intermediate_points: LandXmlPlanPointJs[]; rotation?: string; radius?: number; declared_length?: number; properties: Record<string, string>; }
export type LandXmlPlanPointLocationJs = { kind: "coordinates"; point: LandXmlPlanPointJs; pnt_ref?: string } | { kind: "point_reference"; pnt_ref: string };
export interface LandXmlSurfaceJs {
    source_id: string; ordinal: number; source_path: string;
    properties: Record<string, string>; definition_properties: Record<string, string>;
    name: string; kind: "tin" | "grid" | "volume" | "other";
    render_state: "rendered" | "preserved_only" | "unsupported";
    topology_origin: "authored_faces" | "constrained_triangulation" | "preserved_only";
    terrain_diagnostic?: { code: "missing_outer_boundary" | "unsupported_boundary_semantics" | "unsupported_breakline_semantics" | "missing_elevation" | "conflicting_elevation" | "intersecting_constraints" | "degenerate_constraints" | "work_limit_exceeded" | "cancelled"; message: string };
    points: LandXmlPointJs[]; canonical_vertices: LandXmlCanonicalVertexJs[]; source_data_points: LandXmlSourcePointJs[];
    faces: [string, string, string][]; face_source_ids: string[]; face_visibility: boolean[];
    hidden_face_count: number; boundaries: LandXmlPolylineJs[]; breaklines: LandXmlPolylineJs[]; contours: LandXmlPolylineJs[];
}
export interface LandXmlPointJs { source_id: string; id: string; northing: number; easting: number; elevation: number; }
export interface LandXmlCanonicalVertexJs { id: string; northing: number; easting: number; elevation: number; contributor_source_ids: string[]; }
export interface LandXmlSourcePointJs { source_id: string; ordinal: number; source_path: string; coordinate_dimension: 2 | 3; coordinates: number[]; }
/** serde_wasm_bindgen omits absent Rust Option fields rather than serializing null. */
export interface LandXmlPolylineJs { source_id: string; ordinal: number; name?: string; kind?: string; source_path: string; properties: Record<string, string>; coordinate_dimension: 2 | 3; points: number[][]; point_source_ids: string[]; }
export interface LandXmlExtensionJs { namespace: string; local_name: string; path: string; }
export interface LandXmlSourceDocumentJs { tin: LandXmlTinDocumentJs; alignments: LandXmlAlignmentDocumentJs; alignment_render_spans: LandXmlAlignmentRenderSpanJs[]; alignment_render_refusals: LandXmlAlignmentRenderRefusalJs[]; alignment_render_truncated: boolean; }
export interface LandXmlAlignmentRenderSpanJs { source_id: string; points: LandXmlPlanPointJs[]; }
export interface LandXmlAlignmentRenderRefusalJs { source_id: string; message: string; }
export interface LandXmlAlignmentDocumentJs {
    schema: "LandXML-1.0" | "LandXML-1.1" | "LandXML-1.2"; version: string;
    capability_diagnostics: LandXmlCapabilityDiagnosticJs[];
    units?: LandXmlUnitsJs; alignments: LandXmlAlignmentJs[]; warnings: string[];
}
/** `assumed` is true only when these units came from `LandXmlParseOptionsJs.assumedLinearUnit`, never from a declared LandXML/Units element (#5175). */
export interface LandXmlUnitsJs { linear_unit: string; elevation_unit: string; linear_scale_to_meters: number; elevation_scale_to_meters: number; assumed: boolean; }
/** Terrain-parser alignment linkage; use LandXmlAlignmentDocumentJs for complete alignment semantics. */
export interface LandXmlAlignmentSummaryJs { source_id: string; ordinal: number; name: string; length: number; sta_start: number; profile_source_ids: string[]; cross_section_source_ids: string[]; }
export interface LandXmlAlignmentJs { source_id: string; ordinal: number; name: string; length: number; sta_start: number; start?: LandXmlPointLocationJs; align_pis: LandXmlAlignmentPiJs[]; segments: LandXmlAlignmentSegmentJs[]; station_equations: LandXmlStationEquationJs[]; cant?: LandXmlCantJs; superelevations: LandXmlSuperelevationJs[]; unsupported_transitions: LandXmlUnsupportedTransitionJs[]; }
export type LandXmlPointLocationJs = { kind: "coordinates"; point: LandXmlPlanPointJs } | { kind: "point_reference"; pnt_ref: string };
export interface LandXmlAlignmentPiJs { source_id: string; location: LandXmlPointLocationJs; }
export type LandXmlAlignmentSegmentJs = { source_id: string; ordinal: number; primitive: LandXmlAlignmentPrimitiveJs };
export interface LandXmlSpiralJs { start: LandXmlPointLocationJs; pi: LandXmlPointLocationJs; end: LandXmlPointLocationJs; spi_type: string; radius_start: LandXmlRadiusJs; radius_end: LandXmlRadiusJs; rotation: "clockwise" | "counter_clockwise"; declared_length: number; }
export type LandXmlAlignmentPrimitiveJs = { kind: "line"; start: LandXmlPointLocationJs; end: LandXmlPointLocationJs; declared_length?: number } | { kind: "irregular_line"; start: LandXmlPointLocationJs; end: LandXmlPointLocationJs; points: LandXmlPlanPointJs[]; declared_length?: number } | { kind: "curve"; start: LandXmlPointLocationJs; center: LandXmlPointLocationJs; end: LandXmlPointLocationJs; pi?: LandXmlPointLocationJs; rotation: "clockwise" | "counter_clockwise"; radius?: number; declared_length?: number } | ({ kind: "spiral" } & LandXmlSpiralJs) | ({ kind: "unsupported_spiral" } & LandXmlSpiralJs);
export type LandXmlRadiusJs = { finite: number } | "infinite";
export interface LandXmlStationEquationJs { source_id: string; sta_internal: number; sta_ahead: number; sta_back?: number; sta_increment?: string; }
export interface LandXmlCantJs { source_id: string; name: string; gauge: number; rotation_point?: string; equilibrium_constant?: number; applied_cant_constant?: number; stations: LandXmlCantStationJs[]; speed_stations: LandXmlSpeedStationJs[]; }
export interface LandXmlCantStationJs { source_id: string; station: number; applied_cant: number; equilibrium_cant?: number; curvature: "clockwise" | "counter_clockwise"; cant_deficiency?: number; cant_excess?: number; rate_of_change_of_applied_cant_over_time?: number; rate_of_change_of_applied_cant_over_length?: number; rate_of_change_of_cant_deficiency_over_time?: number; cant_gradient?: number; speed?: number; transition_type?: string; adverse?: boolean; }
export interface LandXmlSpeedStationJs { source_id: string; station: number; speed: number; }
export interface LandXmlSuperelevationJs { source_id: string; sta_start?: number; sta_end?: number; events: LandXmlSuperelevationEventJs[]; }
export interface LandXmlSuperelevationEventJs { source_id: string; kind: string; value?: string; }
/** `spiral` is the Rust LandXmlSpiral payload, not a tagged primitive enum. */
export interface LandXmlUnsupportedTransitionJs { source_id: string; spi_type: string; spiral: LandXmlSpiralJs; reason: string; }
export interface LandXmlAlignmentProbeJs { alignment_source_id: string; segment_source_id: string; geometric_distance: number; station: { geometric_distance: number; displayed_back: number; displayed_ahead: number; is_equation_boundary: boolean }; northing: number; easting: number; tangent_northing: number; tangent_easting: number; }
export type LandXmlAlignmentProbesJs = LandXmlAlignmentProbeJs[];
/** Neighbouring authored CantStation records; values are never interpolated. */
export interface LandXmlAlignmentInspectionJs { cant?: { internal_station: number; station: { geometric_distance: number; displayed_back: number; displayed_ahead: number; is_equation_boundary: boolean }; previous?: LandXmlCantStationJs; next?: LandXmlCantStationJs }; superelevations: LandXmlSuperelevationJs[]; superelevation_block_count: number; superelevation_event_count: number; superelevation_truncated: boolean; }
/** `assumedLinearUnit`: see #5175. Accepts the same tokens a declared `<Units linearUnit="...">` accepts (e.g. `"meter"`, `"foot"`, `"USSurveyFoot"`); an unknown token refuses rather than defaulting to meters. Ignored, with a warning, when the source declares its own `<Units>`. */
export interface LandXmlParseOptionsJs { maxBytes?: number; maxDepth?: number; maxTextBytes?: number; maxPoints?: number; maxFaces?: number; maxWork?: number; maxAlignments?: number; maxAlignmentSegments?: number; maxAlignmentPoints?: number; maxStationEquations?: number; maxCantStations?: number; maxSuperelevationEvents?: number; assumedLinearUnit?: string; cancelled?: boolean; }
export interface LandXmlProfilePointJs { source_id: string; station: number; elevation?: number; }
export interface LandXmlGradeLineJs { source_id: string; parent_profile_source_id: string; ordinal: number; points: LandXmlProfilePointJs[]; }
export interface LandXmlVerticalCurveJs { source_id: string; parent_profile_source_id: string; kind: "parabolic" | "unsymmetrical_parabolic" | "circular"; station: number; elevation?: number; length?: number; length_in?: number; length_out?: number; radius?: number; }
export interface LandXmlProfileJs { source_id: string; parent_alignment_source_id: string; ordinal: number; name: string; kind: "design" | "sampled"; pvis: LandXmlProfilePointJs[]; vertical_curves: LandXmlVerticalCurveJs[]; grade_lines: LandXmlGradeLineJs[]; }
export interface LandXmlCrossSectionJs { source_id: string; parent_alignment_source_id: string; ordinal: number; station: number; surface_source_ids: string[]; }
export interface LandXmlCrossSectionPointJs { source_id: string; data_format: "offset_elevation" | "slope_distance"; offset?: number; elevation?: number; slope?: number; distance?: number; pnt_ref?: string; alignment_ref?: string; align_ref_station?: number; alignment_source_id?: string; plan_feature_ref?: string; plan_feature_ref_station?: number; parcel_ref?: string; parcel_ref_station?: number; }
export interface LandXmlCrossSectionSegmentJs { source_id: string; parent_surface_source_id: string; ordinal: number; points: LandXmlCrossSectionPointJs[]; }
export interface LandXmlCrossSectionSurfaceJs { source_id: string; parent_cross_section_source_id: string; kind: "sampled" | "design"; name?: string; segments: LandXmlCrossSectionSegmentJs[]; points: LandXmlCrossSectionPointJs[]; }
export interface LandXmlRoadwayJs { source_id: string; ordinal: number; name: string; alignment_refs: string[]; alignment_source_ids: string[]; surface_refs: string[]; surface_source_ids: string[]; grade_model_refs: string[]; }
export interface LandXmlCapabilityDiagnosticJs { code: string; source_id?: string; source_path: string; message: string; }
export interface LandXmlPreservedOnlyExtensionJs { source_id: string; parent_source_id?: string; local_name: string; source_path: string; kind: "corridor" | "string_line"; }
/** `assumed` is true only when these units came from `LandXmlParseOptionsJs.assumedLinearUnit` because the source declares no root LandXML/Units element, never from a declared one (#5175, #7693). */
export interface LandXmlPipeUnitsJs { linear_unit: string; elevation_unit: string; diameter_unit: string; width_unit: string; height_unit: string; flow_unit?: string; linear_scale_to_meters: number; elevation_scale_to_meters: number; diameter_scale_to_meters: number; width_scale_to_meters: number; height_scale_to_meters: number; assumed: boolean; }
export interface LandXmlPipeNetworkDocumentJs {
    schema: "LandXML-1.0" | "LandXML-1.1" | "LandXML-1.2"; version: string;
    capability_diagnostics: LandXmlCapabilityDiagnosticJs[];
    root_units?: LandXmlPipeUnitsJs; collections: LandXmlPipeCollectionJs[];
    features: LandXmlPipeFeatureJs[]; networks: LandXmlPipeNetworkJs[]; refusals: LandXmlPipeRefusalJs[];
}
export interface LandXmlPipeCollectionJs { source_id: string; source_path: string; properties: Record<string, string>; }
export interface LandXmlPipeFeatureJs { source_id: string; source_path: string; owner_source_id: string; properties: Record<string, string>; }
export interface LandXmlPipeRefusalJs { source_id: string; source_path: string; code: string; message: string; }
export interface LandXmlPipeMeasureJs { value: number; unit: string; meters: number; }
export interface LandXmlPipePositionJs { northing: number; easting: number; northing_meters: number; easting_meters: number; elevation?: LandXmlPipeMeasureJs; }
export interface LandXmlPipeFlowJs { source_id: string; source_path: string; unit?: string; flow_in?: number; loss_in?: number; loss_out?: number; properties: Record<string, string>; }
export interface LandXmlPipeInvertJs { source_id: string; source_path: string; pipe_source_id: string; flow_direction: string; elevation: LandXmlPipeMeasureJs; properties: Record<string, string>; }
export interface LandXmlPipePartJs { kind: "circular" | "elliptical" | "egg" | "rectangular"; properties: Record<string, string>; diameter?: LandXmlPipeMeasureJs; span?: LandXmlPipeMeasureJs; width?: LandXmlPipeMeasureJs; height?: LandXmlPipeMeasureJs; thickness?: LandXmlPipeMeasureJs; material?: string; }
export interface LandXmlStructurePartJs { kind: "circular" | "rectangular" | "inlet" | "outlet" | "connection"; properties: Record<string, string>; diameter?: LandXmlPipeMeasureJs; length?: LandXmlPipeMeasureJs; width?: LandXmlPipeMeasureJs; thickness?: LandXmlPipeMeasureJs; material?: string; }
export interface LandXmlPipeNetworkJs { source_id: string; source_path: string; name: string; pipe_network_type: string; properties: Record<string, string>; features: LandXmlPipeFeatureJs[]; structure_units?: LandXmlPipeUnitsJs; pipe_units?: LandXmlPipeUnitsJs; structures: LandXmlPipeStructureJs[]; pipes: LandXmlPipeJs[]; }
export interface LandXmlPipeStructureJs { source_id: string; source_path: string; name: string; properties: Record<string, string>; units: LandXmlPipeUnitsJs; center: LandXmlPipePositionJs; part: LandXmlStructurePartJs; rim_elevation?: LandXmlPipeMeasureJs; sump_elevation?: LandXmlPipeMeasureJs; inverts: LandXmlPipeInvertJs[]; flow?: LandXmlPipeFlowJs; }
export interface LandXmlPipeJs { source_id: string; source_path: string; name: string; properties: Record<string, string>; units: LandXmlPipeUnitsJs; connectivity: { start_structure_source_id: string; end_structure_source_id: string }; part: LandXmlPipePartJs; geometry: { kind: "straight" | "pass_through"; point?: LandXmlPipePositionJs }; length?: LandXmlPipeMeasureJs; flow?: LandXmlPipeFlowJs; }



export type AnalyticStatusJs = { type: "complete" } | { type: "unsupported"; reason: string };
export type AnalyticSourceContextJs =
| { kind: "direct"; representation_id: number }
| { kind: "mapped"; representation_map_path: number[] };
export interface AnalyticSourceKeyJs {
    model_sha256: string; schema: string | null; length_unit_scale_bits: string;
    context: AnalyticSourceContextJs; solid_id: number;
}
export type AnalyticCurveSegmentJs =
| { type: "line"; start: number[]; end: number[] }
| { type: "arc"; center: number[]; normal: number[]; x_axis: number[];
radius: number; start_angle: number; sweep_angle: number };
export interface AnalyticProfileLoopJs {
    kind: "outer" | "inner"; segments: AnalyticCurveSegmentJs[];
    signed_area: number; perimeter: number;
}
export interface AnalyticProfileJs {
    profile_id: number; ifc_type_name: string; ProfileType: string | null;
    Position: number | null; profile_position: number[] | null;
    loops: AnalyticProfileLoopJs[]; status: AnalyticStatusJs;
}
export interface AnalyticExtrusionJs {
    solid_id: number; SweptArea: number | null; profile: AnalyticProfileJs | null;
    Position: number | null; position_matrix: number[] | null;
    ExtrudedDirection: number | null; DirectionRatios: number[] | null;
    axis_unit_vector: number[] | null; Depth: number | null; status: AnalyticStatusJs;
}
export interface ExtrusionNominalQuantitiesJs {
    profile_area: number; projected_height: number; nominal_volume: number;
}
export interface ExtrusionDefinitionJs {
    key: AnalyticSourceKeyJs; source: AnalyticExtrusionJs;
    /** Squared/cubed IFC file-length units; null for unsupported or invalid sources. */
    nominal_quantities: ExtrusionNominalQuantitiesJs | null;
}
export interface ExtrusionInstanceJs {
    ordinal: number; source: AnalyticSourceKeyJs; product_id: number;
    solid_id: number; mapping_path: number[]; source_modified: boolean;
    world_from_source: number[] | null; status: AnalyticStatusJs;
}
export interface ExtrusionDefinitionsJs {
    up_axis: "Z"; source_units: "ifc_file_length_units"; world_units: "m";
    coordinate_space: "absolute_ifc_world"; model_sha256: string;
    schema: string | null; length_unit_scale: number;
    sources: ExtrusionDefinitionJs[];
    instances: Record<number, ExtrusionInstanceJs[]>; diagnostics: string[];
}



/**
 * Unified worker-side clash executor: paged broad phase and bounded chunk
 * narrow phase with prototype sharing.
 */
export class ClashChunkWorker {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Initialize (or clear when `a_len == 0`) the paged broad-phase cursor.
     */
    broadInit(aabbs_f64: Float64Array | number[], packed: Uint32Array | number[], margin: number): void;
    /**
     * Fetch the next broad-phase page: `[startOrdinal, accepted, dropped, doneU32, a0, b0, ...]`.
     */
    broadNextPage(page_limit: number): Uint32Array;
    constructor(max_bvh_bytes: number);
    /**
     * Register shared instanced prototypes (`ranges = [count, ...posR, ...idxR]`).
     */
    registerPrototypes(positions: Float32Array | number[], indices: Uint32Array | number[], ranges: Uint32Array | number[]): void;
    /**
     * Execute one narrow-phase chunk.
     */
    runChunk(flat_positions: Float32Array | number[], flat_indices: Uint32Array | number[], packed: Uint32Array | number[], inst_mat3: Float32Array | number[], inst_origins: Float64Array | number[], tolerance: number, clearance: number): Uint32Array;
    takeChunkFloats(): Float64Array;
}

/**
 * The overlap solid of one clashing pair, or the reason there is none.
 */
export class ClashIntersectionSolidJs {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `""` when `isSolid`, otherwise one of:
     * - `"malformed-operand"` — any of FOUR malformations, all rejected
     *   before the boolean runs, because computing on them would silently
     *   drop the offending triangle (or worse) rather than report the true
     *   operand:
     *   1. `positionsA`/`positionsB` is not a flat `[x, y, z, …]` triple
     *      (length not a multiple of 3);
     *   2. `indicesA`/`indicesB` has a length that is not a multiple of 3,
     *      so it does not describe whole triangles;
     *   3. `indicesA`/`indicesB` references a vertex past the end of its own
     *      operand's positions;
     *   4. a position is **non-finite** (NaN or infinity). This one is worth
     *      calling out to callers: a NaN coordinate is caught by neither
     *      length check, and left alone it can be absorbed into a
     *      normal-looking answer or corrupt a face enough to report a
     *      genuinely overlapping pair as `"no-overlap"`. So if you are
     *      debugging an unexpected `"no-overlap"`, check your inputs for
     *      NaN — it surfaces here, not there.
     * - `"empty-operand"` — an operand had no triangles.
     * - `"no-overlap"` — the exact intersection is empty. Covers a disjoint
     *   pair AND a *touching* pair, including any graze below the kernel's
     *   `2^-16 m ≈ 15.26 µm` snap grid (both faces snap flush).
     * - `"below-kernel-resolution"` — the pair overlaps, but too shallowly for
     *   the kernel to resolve as a solid rather than a coplanar contact. See
     *   `thicknessM` / `requiredM`.
     * - `"budget-exhausted"` — the escalation budget tripped; the arrangement
     *   is partial and nothing about it is trustworthy.
     */
    readonly degenerateReason: string;
    /**
     * Triangle indices into `positions / 3`.
     */
    readonly indices: Uint32Array;
    /**
     * True when a trustworthy overlap solid was produced. When false, every
     * geometry getter is empty and `degenerateReason` says why.
     */
    readonly isSolid: boolean;
    /**
     * World-space vertex positions, flat `[x, y, z, …]`, f64.
     *
     * f64 rather than the f32 the rest of the mesh pipeline uses because the
     * caller reports this solid's volume: the f32 round-trip costs ~1e-7
     * relative, a thousand times the exactness the kernel actually delivers.
     * Downcast to f32 at the GPU upload if the renderer wants it.
     */
    readonly positions: Float64Array;
    /**
     * For `"below-kernel-resolution"`: the depth this pair would have needed
     * for the kernel to resolve a solid, in metres. `0` otherwise. Grows with
     * distance from the world origin, as the kernel's own tolerance does.
     */
    readonly requiredM: number;
    /**
     * For `"below-kernel-resolution"`: the overlap's measured thinnest extent,
     * in metres. `0` otherwise. Useful to tell the user how shallow the clash
     * is even though no solid can be drawn.
     */
    readonly thicknessM: number;
    /**
     * Triangle count of the solid; `0` when degenerate.
     */
    readonly triangleCount: number;
    /**
     * Enclosed volume in m³. `0` when not a solid — check `isSolid` first;
     * "no measurable overlap" and "an overlap of zero" are different claims.
     */
    readonly volumeM3: number;
}

/**
 * Packed result of one rule run. Parallel arrays, one entry per clash record;
 * `points` has 3 per record and `bounds` has 6 per record.
 */
export class ClashRunResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly a: Uint32Array;
    readonly b: Uint32Array;
    readonly bounds: Float64Array;
    readonly depthFloor: Float64Array;
    readonly distanceKind: Uint8Array;
    readonly distance: Float64Array;
    readonly points: Float64Array;
    readonly status: Uint8Array;
}

/**
 * A clash session: ingest element geometry once, then run rules repeatedly.
 */
export class ClashSession {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Ingest N elements from flat arenas.
     *
     * - `positions`: concatenated per-element vertex coords (x,y,z,...)
     * - `pos_ranges`: 2 per element = [float_offset, float_len]
     * - `indices`: concatenated per-element LOCAL (0-based) triangle indices
     * - `idx_ranges`: 2 per element = [idx_offset, idx_len]
     * - `aabbs`: 6 per element = [minx,miny,minz,maxx,maxy,maxz]
     */
    ingest(positions: Float32Array | number[], pos_ranges: Uint32Array | number[], indices: Uint32Array | number[], idx_ranges: Uint32Array | number[], aabbs: Float32Array | number[]): void;
    constructor();
    /**
     * Run one rule. `group_a`/`group_b` are GLOBAL element indices.
     * OMIT `group_b` (pass `undefined`/`null`) for a self-clash within
     * `group_a`; pass an array -- INCLUDING an empty one -- for a two-sided
     * rule. An empty array is a B side that matched nothing and yields no
     * clashes, which is why this is nullable rather than "empty means
     * self" (#5354). `mode`: 0 = hard, 1 = clearance. Records carry GLOBAL
     * element indices.
     */
    runRule(group_a: Uint32Array | number[], group_b: Uint32Array | number[] | null | undefined, mode: number, tolerance: number, clearance: number, report_touch: boolean): ClashRunResult;
}

/**
 * A set of closed 2D rings, grouped into disjoint shapes.
 *
 * Rings carry no duplicated closing vertex (connect the last point back to
 * the first). Winding is meaningful: a counter-clockwise ring covers area, a
 * clockwise one removes it, so an outer boundary and its holes are
 * distinguishable without any extra tagging — the property
 * `meshOutline2d`'s flattened contour list relies on too.
 */
export class Contours2D {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Axis-aligned bounds as `[minX, minY, maxX, maxY]`, or `undefined` when
     * empty. Cheap enough to gate the boolean itself: an accumulated occluder
     * whose bounds miss the next element needs no difference at all.
     */
    bounds(): Float64Array | undefined;
    /**
     * Every ring's coordinates concatenated. Paired with `ringLengths()` this
     * reconstructs the set through the constructor, and reads a whole result
     * back in one boundary crossing instead of one per ring. It round-trips the
     * constructor's *sanitised* rings — degenerate rings and explicit closing
     * vertices are dropped at construction, so those are not echoed back.
     */
    coords(): Float64Array;
    /**
     * Adopt the rings of a `meshOutline2d` result, widening its f32
     * coordinates to the f64 the boolean engine works in.
     *
     * The outline's `axisMin`/`axisMax` are dropped — they describe the cut
     * axis, which a 2D boolean has no notion of; keep them on the JS side if
     * the caller still needs them for band classification.
     */
    static fromMeshOutline(outline: MeshOutlineJs): Contours2D;
    /**
     * Build a contour set from flat coordinates plus per-ring vertex counts.
     *
     * `coords` is `[x0, y0, x1, y1, …]` with every ring concatenated in order;
     * `ringLengths[i]` is the VERTEX count (not the float count) of ring `i`.
     * Throws when the counts do not add up to `coords.length / 2`.
     *
     * Shape grouping is a property of boolean *results*: a set built here is
     * an unstructured ring soup, so `shapeCount` reports 0 until it has been
     * through an operation (`resolve2d` alone is enough). Degenerate rings
     * (under 3 vertices, non-finite, or exactly collinear) are dropped at
     * construction, so `isEmpty`/`bounds()` report the same rings a later
     * boolean would keep rather than exposing an unsanitised soup.
     */
    constructor(coords: Float64Array | number[], ring_lengths: Uint32Array | number[]);
    /**
     * Vertex count of each ring, in the same order as `coords()`.
     */
    ringLengths(): Uint32Array;
    /**
     * Ring `index` as a flat `[x0, y0, x1, y1, …]` array, or `undefined` when
     * out of range.
     */
    ring(index: number): Float64Array | undefined;
    /**
     * Ring index at which each shape starts. Entry `s` is shape `s`'s OUTER
     * ring; the rings up to the next entry (or `ringCount`) are its holes.
     */
    shapeOffsets(): Uint32Array;
    /**
     * True when the set holds no rings. Degenerate rings are dropped at
     * construction and never emitted by an operation, so this also means the
     * set covers no area.
     */
    readonly isEmpty: boolean;
    /**
     * Total number of boundary rings across every shape.
     */
    readonly ringCount: number;
    /**
     * Number of disjoint shapes, or 0 for a set that has not been through an
     * operation yet (see the constructor).
     */
    readonly shapeCount: number;
}

/**
 * Main IFC-Lite API
 */
export class IfcAPI {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Build bounded terrain geometry in the shared Rust context mesh representation.
     */
    buildHeightGridBytes(bytes: Uint8Array | number[]): string;
    /**
     * Build a qualified same-lattice border seam strip between two adjacent height grids.
     */
    buildHeightGridSeamBytes(bytes: Uint8Array | number[]): string | undefined;
    /**
     * Calibrate one raster plane from native-source landmarks and a measured
     * world span. Returns UTF-8 CalibratedPlane JSON. Constant bounded work;
     * does not read IFC, decode image pixels or mutate a model.
     */
    calibrateAppearancePlane(request_json: string): Uint8Array;
    /**
     * Catalog effective IfcProduct classes and IfcRelDefinesByType membership.
     * JSON input is AppearanceCatalogRequest; output is AppearanceCatalog JSON.
     * Run in a worker and validate sourceRevision before using the selectors.
     */
    catalogAppearance(content: Uint8Array | number[], request_json: string): Uint8Array;
    /**
     * Starts one owned raw-byte LandXML session. The caller must free or abort
     * the session on every cancellation path.
     *
     * `options` is the same shape `parseLandXmlSourceBytesWithOptions`
     * accepts (see `LandXmlParseOptionsJs`) and is optional so every
     * existing single-argument call site keeps working unchanged. A bad
     * `assumedLinearUnit` token (or any other invalid option) refuses here,
     * at session construction, never partway through a stream (#5175).
     */
    createLandXmlTinStreamSession(max_bytes: number, options?: LandXmlParseOptionsJs | null): LandXmlTinStreamSession;
    /**
     * Run geometry extraction on `content` and return its typed CSG / opening
     * diagnostics (the `GeometryDiagnostics` contract) as a JS object, or
     * `undefined` when nothing diagnostic-worthy happened (no openings, no
     * failures). Takes the raw IFC bytes (`Uint8Array`) so there is no input-size
     * cap. The produced meshes are dropped; only the diagnostics are returned.
     */
    diagnoseGeometry(content: Uint8Array | number[]): any;
    /**
     * Analyze hosted door topology in a STEP model, or find a route between two spaces.
     *
     * Pass no endpoints for the graph or two positive, 32-bit integer space
     * EXPRESS IDs for a route. Other endpoint combinations throw.
     * With `spatial`, the graph adds occupancy, shared walls, stairs and ramps.
     * A found spatial route lists the traversed doors, stairs and ramps in
     * `connectors`. A found door-only route lists its doors in `doors`.
     */
    doorTopology(content: Uint8Array | number[], from?: number | null, to?: number | null, spatial?: boolean | null): string;
    /**
     * Export tabular **CSV**. `mode` ∈ {`"entities"`, `"properties"`, `"quantities"`,
     * `"spatial"`}. `delimiter` defaults to `,` when empty; `include_properties` adds
     * flattened `Pset_Prop` columns to the entities view.
     */
    exportCsv(content: Uint8Array | number[], mode: string, delimiter: string, include_properties: boolean): Uint8Array;
    /**
     * Export the `IfcSpace` volumes in `content` as a Dragonfly **DFJSON** string.
     *
     * Each space becomes an extruded `Room2D` (floor polygon + floor-to-ceiling height)
     * grouped into stories — the simpler Ladybug Tools target for mostly-vertical-wall
     * models. Loads via `dragonfly.model.Model.from_dfjson`.
     *
     * ```javascript
     * const api = new IfcAPI();
     * const dfjson = api.exportDfjson(ifcContent, "my_model");
     * ```
     */
    exportDfjson(content: Uint8Array | number[], name: string): string;
    /**
     * Assemble a **GLB** from already-produced meshes (the viewer's `MeshData`, flattened)
     * — no re-meshing. Per mesh `i`: `vertex_counts[i]` verts + `index_counts[i]` indices
     * taken in order from the concatenated `positions`/`normals`/`indices`; `colors` is
     * RGBA per mesh, `origins` xyz per mesh, `express_ids` labels each mesh (indices are
     * per-mesh local). The caller passes exactly the meshes it wants emitted.
     *
     * Fails CLOSED: if the declared vertex/index counts run past the flattened
     * `positions` / `indices`, there are fewer `index_counts` than meshes, `normals`
     * is empty or too short to cover every vertex, a mesh's index block is not a
     * whole number of triangles, or an index names a vertex its own mesh does not
     * have (glTF 2.0 3.7.2.1), this throws an `Error` whose message starts with
     * `MALFORMED_MESH_INPUT` — instead of silently emitting a GLB with those meshes
     * dropped, a TRIANGLES primitive whose count is not a multiple of 3, or the
     * out-of-range index copied into the BIN chunk. (The viewer always passes
     * fully-backed, normal-covered, whole-triangle, in-range arrays, so this only
     * fires on a caller bug.)
     *
     * `world_matrix` is the frame the meshes were baked in (#7734): 16 finite
     * numbers, a column-major 4x4 in IFC Z-up metres with `world = M * baked`
     * (the viewer builds it from `CoordinateInfo`). The GLB root carries it, so
     * a georeferenced model exports where the from-bytes `exportGlb` puts it
     * instead of in the render frame. Omit it (`undefined`) for an unshifted
     * model; a matrix that is not 16 finite numbers throws
     * `MALFORMED_MESH_INPUT`.
     * Optional finish data is two floats per mesh: metallic and roughness.
     */
    exportGlbFromMeshes(positions: Float32Array | number[], normals: Float32Array | number[], indices: Uint32Array | number[], vertex_counts: Uint32Array | number[], index_counts: Uint32Array | number[], colors: Float32Array | number[], origins: Float64Array | number[], express_ids: Uint32Array | number[], include_metadata: boolean, lit?: boolean | null, emissive?: boolean | null, world_matrix?: Float64Array | number[] | null, finishes?: Float32Array | number[] | null): Uint8Array;
    /**
     * [`IfcAPI::export_glb`], with each IFC element as one node directly under
     * the scene, named by its `GlobalId` and holding that element's part
     * nodes (#9011): for tools that identify objects by node name. Each
     * element node carries a copy of the scene root's translation and site
     * rotation, so every part keeps its world pose, and geometry, accessors
     * and materials are those `exportGlb` writes. An element without a usable
     * `GlobalId` keeps its own node, unnamed. Same parameters and the same
     * fail-closed `NO_RENDER_GEOMETRY` refusal as `exportGlb`.
     *
     * A sibling method rather than a trailing parameter on `exportGlb`: the
     * crate is published, and a new positional argument would break every
     * Rust caller of `export_glb`.
     */
    exportGlbNamedByGlobalId(content: Uint8Array | number[], include_metadata: boolean, hidden: Uint32Array | number[], isolated: Uint32Array | number[] | null | undefined, hidden_types_csv: string, lit?: boolean | null, emissive?: boolean | null): Uint8Array;
    /**
     * Export the render geometry in `content` as a binary **GLB** (`Uint8Array`).
     *
     * `hidden` / `isolated` are express-id visibility filters; `hidden_types_csv` is a
     * comma-separated list of IFC type names whose class toggle is off (e.g.
     * `"IfcOpeningElement,IfcSpace"`). `isolated` carries the isolation allowlist's
     * null-vs-empty distinction across the wasm boundary: omit it (`undefined`) for
     * "no isolation filter" (every mesh is a candidate); pass an empty `Uint32Array`
     * for "isolation is ACTIVE and currently matches nothing" (every mesh is
     * excluded). Collapsing the two — as a bare `Uint32Array` parameter would force a
     * caller to do — silently exports the whole model when a filter matches nothing
     * (#4328 follow-up: reachable by filtering the Class tab to a type present only
     * in a federated model's secondary member, then exporting "Visible Only"). A
     * non-empty `Uint32Array` is the ordinary allowlist. `include_metadata` attaches
     * counts + per-node `expressId`. Per-mesh RTC origin rides the node translation
     * (precision-safe).
     * `lit` emits standard PBR materials that shade from normals; omitted or
     * `true` ⇒ lit (the default), `false` ⇒ flat `KHR_materials_unlit` (the
     * historical look — #1321). Optional at the boundary so older 5-arg callers
     * keep lit-by-default behaviour.
     * `emissive` self-illuminates each material at its base colour (core glTF
     * `emissiveFactor`) so renderers without ambient/IBL — Google Earth — don't
     * render the model near-black (#1427); omitted or `false` ⇒ off.
     *
     * Fails CLOSED: when the visible mesh set is empty this throws an `Error`
     * whose message starts with `NO_RENDER_GEOMETRY`, instead of returning a
     * structurally valid but empty GLB. #1438 put that guard only in the TS
     * CLI/MCP wrappers; making the boundary itself refuse means SDK/viewer/
     * direct callers inherit it too (the TS guards stay as defense-in-depth).
     */
    exportGlb(content: Uint8Array | number[], include_metadata: boolean, hidden: Uint32Array | number[], isolated: Uint32Array | number[] | null | undefined, hidden_types_csv: string, lit?: boolean | null, emissive?: boolean | null): Uint8Array;
    /**
     * Like [`Self::export_hbjson`], but also returns the export's coverage stats
     * (`HbjsonStats`: spaces seen, rooms emitted, spaces skipped as degenerate, plus
     * apertures / doors / shades / constructions / interior adjacencies) so a caller
     * can tell whether the "success" result silently dropped input.
     *
     * Returns a plain JS object `{ content: Uint8Array, stats: HbjsonStats }`; `content`
     * is UTF-8 HBJSON bytes (same encoding rationale as [`Self::export_hbjson`] — not
     * capped by the V8 max-string ceiling). Runs the export once — `content` and `stats`
     * come from the same pass, not two separate exports.
     *
     * ```javascript
     * const api = new IfcAPI();
     * const { content, stats } = api.exportHbjsonWithStats(ifcContent, "my_model");
     * if (stats.skipped > 0) console.warn(`${stats.skipped} spaces skipped as degenerate`);
     * ```
     */
    exportHbjsonWithStats(content: Uint8Array | number[], name: string): any;
    /**
     * Export the `IfcSpace` volumes in `content` as Honeybee **HBJSON** UTF-8 bytes.
     *
     * Returned as UTF-8 bytes (`Uint8Array`) so output is not capped by the
     * V8 max-string ceiling (~512 MB); decode with `TextDecoder` when a string
     * is genuinely needed.
     *
     * Rooms are built analytically from extruded-area profiles (watertight by construction);
     * faces are typed Floor / RoofCeiling / Wall with outward normals. The result loads via
     * `honeybee.model.Model.from_hbjson` and is ready for Ladybug Tools / Pollination.
     *
     * ```javascript
     * const api = new IfcAPI();
     * const hbjson = api.exportHbjson(ifcContent, "my_model");
     * ```
     */
    exportHbjson(content: Uint8Array | number[], name: string): Uint8Array;
    /**
     * Export **IFC5 / IFCX** (the USD-style node graph). `only_known_properties` keeps
     * only properties with an official IFC5 schema.
     */
    exportIfcx(content: Uint8Array | number[], only_known_properties: boolean, pretty: boolean): Uint8Array;
    /**
     * Export structured **JSON** (array of entity objects with typed property values).
     */
    exportJson(content: Uint8Array | number[], pretty: boolean, include_properties: boolean, include_quantities: boolean): Uint8Array;
    /**
     * Export **JSON-LD** (`@graph` of `ifc:` nodes). Empty `context` ⇒ buildingSMART
     * IFC4 OWL default.
     *
     * `included` is an express-id isolation filter mirroring `exportObj` /
     * `exportGlb`, and carries the same null-vs-empty distinction across the wasm
     * boundary: omit it (`undefined`) for "no isolation filter" (every entity is
     * emitted); pass an empty `Uint32Array` for "isolation is ACTIVE and currently
     * matches nothing", which emits an empty `@graph`. Collapsing the two — as a
     * bare `Uint32Array` parameter would force a caller to do — silently exported
     * the whole model when a filter matched nothing (#4659, the JSON-LD twin of
     * #4483/#4484). A non-empty `Uint32Array` is the ordinary allowlist.
     */
    exportJsonld(content: Uint8Array | number[], context: string, include_properties: boolean, include_quantities: boolean, pretty: boolean, included?: Uint32Array | number[] | null): Uint8Array;
    /**
     * Build a Google-Earth-ready **KMZ** (`Uint8Array`) straight from the viewer's
     * already-produced meshes — the working path (#1427). The model is embedded as
     * **COLLADA** (`model.dae`), the only `<Model>` format Google Earth loads (a GLB
     * raises "Unsupported element: Model"), with emission-lit double-sided materials
     * placement. Mesh arrays match `exportGlbFromMeshes`;
     * `latitude`/`longitude`/`altitude` + `x_axis_abscissa`/`x_axis_ordinate`
     * (grid-north, `undefined` ⇒ heading 0) place + orient the model.
     * `altitude_mode` (`"clampToGround"` default ⇒ rest on terrain, ignoring
     * `altitude`; `"absolute"` ⇒ place at `altitude` metres MSL) selects the
     * KML vertical placement (#1427).
     *
     * Fails CLOSED: when no triangle survives (an empty visible set, or meshes
     * whose only triangles are degenerate and collapse in the vertex dedup)
     * this throws an `Error` whose message starts with `NO_RENDER_GEOMETRY`;
     * a declared vertex/index count running past its buffer, an index block
     * that is not whole triangles, or an index outside its mesh throws
     * `MALFORMED_MESH_INPUT`, exactly as `exportGlbFromMeshes` does. These used
     * to ship as a "successful" archive: an empty one around a COLLADA
     * document the 1.4.1 schema rejects, or one with meshes or faces missing.
     */
    exportKmzFromMeshes(positions: Float32Array | number[], normals: Float32Array | number[], indices: Uint32Array | number[], vertex_counts: Uint32Array | number[], index_counts: Uint32Array | number[], colors: Float32Array | number[], origins: Float64Array | number[], latitude: number, longitude: number, altitude: number, x_axis_abscissa: number | null | undefined, x_axis_ordinate: number | null | undefined, name: string, altitude_mode?: string | null): Uint8Array;
    /**
     * Export the terrain products `product_ids` (express ids) of `content` as
     * one LandXML 1.2 document, one `<Surface>` each.
     *
     * Returns JSON `{ xml, crsName, surfaces: [{ productId, globalId, name,
     * points, faces }] }`. A selection that is not an authored triangulated
     * terrain, or whose georeferencing is missing or ambiguous, throws an
     * `Error` whose message starts with `TERRAIN_REFUSED:` and names the
     * reason.
     */
    exportLandXmlTerrain(content: Uint8Array | number[], product_ids: Uint32Array | number[], options: LandXmlTerrainOptionsJs): string;
    /**
     * Merge several IFC models into one STEP/IFC UTF-8 byte buffer (`Uint8Array`).
     * `concatenated` is every model's
     * bytes laid end-to-end; `lengths[i]` is the byte length of model `i`. The first model
     * keeps its ids; later models are id-offset and their project unified to the first.
     */
    exportMerged(concatenated: Uint8Array | number[], lengths: Uint32Array | number[], schema: string): Uint8Array;
    /**
     * Export the render geometry in `content` as Wavefront **OBJ** UTF-8 bytes.
     *
     * Returned as UTF-8 bytes (`Uint8Array`) so output is not capped by the
     * V8 max-string ceiling (~512 MB); decode with `TextDecoder` when a string
     * is genuinely needed.
     *
     * `hidden` is an express-id filter mirroring the viewer's visibility state.
     * `isolated` carries the isolation allowlist's null-vs-empty distinction across
     * the wasm boundary: omit it (`undefined`) for "no isolation filter" (every mesh
     * is a candidate); pass an empty `Uint32Array` for "isolation is ACTIVE and
     * currently matches nothing" (every mesh is excluded). Collapsing the two — as a
     * bare `Uint32Array` parameter would force a caller to do — silently exports the
     * whole model when a filter matches nothing (the OBJ twin of #4328/#4364, fixed
     * for GLB in `export_glb`). A non-empty `Uint32Array` is the ordinary allowlist.
     * Instanced type-library shapes are skipped regardless of the filter.
     *
     * Fails CLOSED like `exportGlb`: when no mesh is written this throws an
     * `Error` whose message starts with `NO_RENDER_GEOMETRY`, instead of
     * returning a header-only OBJ (#7695).
     *
     * ```javascript
     * const obj = api.exportObj(ifcContent, true, new Uint32Array(), undefined);
     * ```
     */
    exportObj(content: Uint8Array | number[], include_normals: boolean, hidden: Uint32Array | number[], isolated?: Uint32Array | number[] | null): Uint8Array;
    /**
     * [`Self::export_step`] with the warnings of the export (#14870), one text
     * per thing the file holds otherwise than given: a fraction rounded for a
     * whole-number property, a value the target schema has no place for.
     */
    exportStepWithWarnings(content: Uint8Array | number[], schema: string, included: Uint32Array | number[] | null | undefined, mutations_json: string): { content: Uint8Array; warnings: string[] };
    /**
     * Re-serialize the model in `content` to STEP/IFC UTF-8 bytes.
     *
     * Returned as UTF-8 bytes (`Uint8Array`) so output is not capped by the
     * V8 max-string ceiling (~512 MB); decode with `TextDecoder` when a string
     * is genuinely needed.
     *
     * `schema` is the FILE_SCHEMA label to write (empty ⇒ preserve the source schema).
     *
     * `included` is an express-id allowlist carrying the same null-vs-empty
     * distinction as `exportObj` / `exportGlb`: omit it (`undefined`) for "no
     * isolation filter" (whole model); pass an empty `Uint32Array` for "isolation
     * is ACTIVE and currently matches nothing", which writes a header-only file
     * with an empty `DATA;` section. Collapsing the two — as a bare `Uint32Array`
     * parameter would force a caller to do — silently exported the whole model
     * when a filter matched nothing (#4659, the STEP twin of #4483/#4484). When
     * set, the forward `#`-reference closure is added so the subset never dangles
     * a reference.
     * `mutations_json` carries `MutablePropertyView` edits; empty ⇒ none. It is
     * either the mutation log `MutablePropertyView.exportMutations()` returns
     * (an object with a `mutations` array, optionally `newEntities` and
     * `georefMutations`), written with byte parity to the TypeScript
     * `StepExporter` (#5941), or the older pre-serialized
     * `{ attributeUpdates, propertyMutations }` shape. A log does not combine
     * with `included`. See `export_step_json` for both shapes.
     * A non-empty but malformed `mutations_json` throws rather than silently
     * exporting the model with none of the caller's edits applied — mirrors
     * `exportGlb`'s and `exportMerged`'s fail-closed contract on this same API.
     */
    exportStep(content: Uint8Array | number[], schema: string, included: Uint32Array | number[] | null | undefined, mutations_json: string): Uint8Array;
    /**
     * Export **OpenUSD** (`.usda` ASCII): a real Z-up USD stage — spatial hierarchy of
     * `Xform` prims, `UsdGeomMesh` geometry, `UsdPreviewSurface` materials, IFC
     * metadata as custom attributes. Whole-model (geometry-backed).
     *
     * Fails CLOSED like `exportGlb`: a model with no render geometry throws an
     * `Error` whose message starts with `NO_RENDER_GEOMETRY`, instead of
     * returning a stage with nothing to look at (#7695).
     */
    exportUsd(content: Uint8Array | number[]): Uint8Array;
    /**
     * Return authored swept-disk occurrences, including exact line/arc
     * directrices and derived measurements, in absolute IFC Z-up metres.
     * `ids` contains product STEP IDs; omit it for all products or pass an
     * empty `Uint32Array` for none. Unsupported records keep their status and
     * a null `directrix_metrics`; malformed representation walks report a
     * diagnostic and omit that product atomically.
     */
    extractSweptDiskDescriptions(content: Uint8Array | number[], ids?: Uint32Array | number[] | null): any;
    /**
     * `ids` is an optional product STEP-ID filter; `None` selects all and
     * `Some([])` selects no products, matching the Rust and Python APIs.
     * Matrices are column-major f64; profile_position and position_matrix are
     * applied before world_from_source. No mesh is decoded on this path.
     */
    extrusionDefinitions(content: Uint8Array | number[], ids?: Uint32Array | number[] | null): ExtrusionDefinitionsJs;
    /**
     * Inspect authored cant and superelevation records at a physical distance.
     * Cant exposes bracketing source records only; no transition value is
     * fabricated. Superelevation blocks preserve their authored bounds.
     */
    inspectLandXmlAlignmentAtDistance(data: Uint8Array | number[], alignment_source_id: string, distance: number): LandXmlAlignmentInspectionJs;
    constructor();
    /**
     * CityGML uses the same mesh/metadata records and tessellator as CityJSON.
     */
    parseCityGmlBytes(bytes: Uint8Array | number[], lod?: string | null): string;
    /**
     * The same owned Rust parser used by native tools. No geometry is decoded in JS.
     */
    parseCityJsonBytes(bytes: Uint8Array | number[], lod?: string | null): string;
    /**
     * Parse a source with explicit hostile-input bounds. Passing
     * `cancelled: true` refuses before entering WASM; in-flight browser
     * cancellation is performed by terminating the worker that owns this
     * synchronous operation.
     */
    parseLandXmlSourceBytesWithOptions(data: Uint8Array | number[], options: any): LandXmlSourceDocumentJs;
    /**
     * Parse all currently supported LandXML source families from the original
     * bytes. Terrain-only and alignment-only sources both return an honest
     * empty sibling collection, allowing the viewer's single load path to
     * handle either form and mixed documents uniformly.
     */
    parseLandXmlSourceBytes(data: Uint8Array | number[]): LandXmlSourceDocumentJs;
    /**
     * Parse a supported LandXML TIN document from its original bytes.
     *
     * The object is an owned serialization of the semantic document. Errors
     * deliberately use `LandXmlError::Display`, including its stable LXML code.
     */
    parseLandXmlTinBytes(data: Uint8Array | number[]): LandXmlTinDocumentJs;
    /**
     * Decode one normalized 3DBAG CityJSON page for display using its declared source grid.
     */
    parseThreeDBagCityJsonBytes(bytes: Uint8Array | number[]): string;
    /**
     * Create a calibrated image annotation through canonical native geometry.
     * Input is AnnotationPlaneRequest; output UTF-8 AnnotationPlanePlan JSON.
     * Does not mutate the IFC snapshot or decode the host-owned image.
     */
    planAnnotationPlane(content: Uint8Array | number[], request_json: string): Uint8Array;
    /**
     * Plan image/UV edits against an effective IFC snapshot without mutating it.
     * JSON input uses AppearanceRequest; output is UTF-8 AppearancePlan JSON.
     * Call from a worker, then validate sourceRevision and allocator before an
     * atomic host commit. Preview UVs describe an unsplit canonical mesh item.
     */
    planAppearance(content: Uint8Array | number[], request_json: string): Uint8Array;
    /**
     * Create a captured textured surface through canonical native geometry.
     * Input is CapturedMeshRequest; output UTF-8 CapturedMeshPlan JSON.
     * Does not mutate the IFC snapshot or decode the host-owned image.
     */
    planCapturedMesh(content: Uint8Array | number[], request_json: string): Uint8Array;
    /**
     * Plan opt-in map similarity normalization on a completed STEP export.
     * Returns entity patches, allocated IDs and atomic refusal warnings as JSON.
     */
    planMapConversionNormalization(content: Uint8Array | number[]): string;
    /**
     * Registered mesh observations over canonical target albedo. Host verifies
     * original GLB identity against decoded source mesh/image and freezes frames.
     * Run in an owned cancellable worker. IFPA output adds `transfer` coverage;
     * `plan` is null when no sample is observed. Never infer accuracy approval.
     */
    planMeshTransfer(content: Uint8Array | number[], request_json: string, rgba: Uint8Array | number[]): Uint8Array;
    /**
     * Finite-page composition over original canonical albedo. RGBA is supplied
     * separately from the bounded JSON request. Result: IFPA magic, little-endian
     * u32 JSON byte length, metadata JSON, then PNG bytes addressed by metadata.
     * Run in a cancellable worker; atomically adopt every item asset and IFC edit.
     */
    planPageAppearance(content: Uint8Array | number[], request_json: string, rgba: Uint8Array | number[]): Uint8Array;
    /**
     * Plan an opaque polygonal PDF fill page as canonical IfcAnnotation
     * geometry with a provenance property set. An exact page plans directly; a
     * page with visible omissions needs the accepted fidelity report digest.
     */
    planPdfFillAnnotation(source: Uint8Array | number[], request_json: string): Uint8Array;
    /**
     * Registered RGB point-cloud observations (#4381). `request_json.source`
     * is `{kind:'points', …}`; `positions` (3n f64, source-frame metres) and
     * `colors` (3n RGB8) are the payload, `normals` (3n f32, oriented) and
     * `stations` (n indices into `source.viewpoints`) are empty when absent.
     * `rgba` carries only the target's existing rasters. Same output as
     * `planMeshTransfer`; `transfer.source` records the orientation used.
     */
    planPointTransfer(content: Uint8Array | number[], request_json: string, rgba: Uint8Array | number[], positions: Float64Array | number[], colors: Uint8Array | number[], normals: Float32Array | number[], stations: Uint32Array | number[]): Uint8Array;
    /**
     * Export-only exact section intersections in IFC world metres.
     */
    planSectionExport(content: Uint8Array | number[], planes_json: string, trim: boolean): string;
    /**
     * Prepare bounded ordered PDF vector graphics states and the page fidelity
     * report (convertible paths, omissions with extent, exact/raster-only).
     */
    preparePdfVectorPage(request_json: string): Uint8Array;
    /**
     * Evaluate one supported horizontal-alignment source span at an exact
     * f64 distance. The binding reuses the native validator, so malformed
     * deserialized records, discontinuities, unresolved references, and
     * unsupported transition domains are rejected rather than approximated.
     */
    probeLandXmlAlignmentAtDistance(data: Uint8Array | number[], alignment_source_id: string, distance: number, offset_right: number): LandXmlAlignmentProbeJs;
    /**
     * Evaluate a bounded set of physical locations carrying a displayed
     * station label. A duplicate label is real, never collapsed; an
     * excessive number is refused rather than allocated synchronously.
     */
    probeLandXmlAlignmentAtStation(data: Uint8Array | number[], alignment_source_id: string, station: number, offset_right: number): LandXmlAlignmentProbesJs;
    /**
     * Propose IFC walls, slabs, columns and pipes from a scan segmentation
     * report (#6894). `report_json` is the JSON `segmentScanPoints`
     * returned; `options_json` is a camelCase `ScanProposalOptions` object
     * (`{}` for the defaults; `scanToModel` maps the report's frame into the
     * IFC model frame). Returns the UTF-8 JSON `ScanProposalReport` in the
     * model frame (Z up, metres). Pure: loads and changes nothing.
     */
    proposeScanElements(report_json: string, options_json: string): Uint8Array;
    /**
     * Fit bounded manual correspondences in source metres -> IFC world Z-up
     * metres, reporting held-out errors separately. Does not load or move models.
     */
    registerScanCorrespondences(request_json: string): Uint8Array;
    /**
     * Detect planes and cylinders (columns, pipes) in a point cloud (#6870). `positions` are xyz f32 metres
     * (at most 100,000,000 points); `options_json` is a camelCase
     * `ScanSegmentationOptions` object (`{}` for the defaults). Returns the
     * UTF-8 JSON `ScanSegmentationReport`. Pure: loads and changes nothing.
     */
    segmentScanPoints(positions: Float32Array | number[], options_json: string): Uint8Array;
    /**
     * Simplify already-produced element meshes at per-element demesher
     * levels (1-4 = cavity removal + clustering at 0.5/0.25/0.10/0.03
     * triangle ratio, 5 = bounding box).
     *
     * One RECORD per input `MeshData` entry (an element may span several
     * records — per-material submeshes; pass all of them, grouped or not).
     * Per record `i`: `vertexCounts[i]` vertices from `positions` (and
     * `normals` when non-empty), `indexCounts[i]` indices from `indices`
     * (per-record local), `origins[i*3..]`, `localToWorld[i*16..]` valid
     * only when `localToWorldPresent[i] != 0`, level `levels[i]` (records
     * of one element must agree). Arrays are the boundary Y-up convention
     * when `yUp` is true (the browser/SDK case).
     *
     * `rtcX/Y/Z` = `coordinateInfo.originShift` (IFC Z-up metres);
     * `unitScale` = metres per project length unit.
     */
    simplifyMeshes(express_ids: Uint32Array | number[], levels: Uint8Array | number[], positions: Float32Array | number[], normals: Float32Array | number[], indices: Uint32Array | number[], vertex_counts: Uint32Array | number[], index_counts: Uint32Array | number[], origins: Float64Array | number[], local_to_world: Float64Array | number[], local_to_world_present: Uint8Array | number[], rtc_x: number, rtc_y: number, rtc_z: number, unit_scale: number, y_up: boolean): SimplifiedMeshes;
    readonly is_ready: boolean;
    readonly version: string;
}

export class LandXmlTinStreamSession {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    abort(): void;
    advanceChunk(data: Uint8Array | number[]): void;
    /**
     * Drain only after the renderer has credited this many transport bytes.
     */
    drain(max_bytes: number): any;
    /**
     * Start the resumable metadata cursor. Consumers must continue draining
     * until [`Self::output_pending`] is false, then abort/free the session.
     */
    finishCursor(): void;
    finish(): any;
    header(): any;
    /**
     * Whether the host must grant more credited output drain capacity.
     */
    outputPending(): boolean;
    /**
     * Exact serialized transport bytes currently retained by the Rust queue.
     */
    queuedBytes(): number;
    /**
     * Complete credited transport records currently retained by the Rust queue.
     */
    queuedEvents(): number;
}

/**
 * A mesh's projected footprint outline.
 *
 * Contours are closed rings in drawing 2D space (same basis as `projectTo2D`
 * in `@ifc-lite/drawing-2d`), WITHOUT a duplicated closing vertex.
 * `axisMin`/`axisMax` are the element's extent along the cut axis (world
 * units, not flip-adjusted) for band classification on the TS side.
 */
export class MeshOutlineJs {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Ring `i` as a flat `[u0, v0, u1, v1, …]` array, or `undefined` if out of
     * range. The ring is closed implicitly (connect the last point to the
     * first).
     */
    contour(index: number): Float32Array | undefined;
    /**
     * Element extent (max) along the cut axis, world units.
     */
    readonly axisMax: number;
    /**
     * Element extent (min) along the cut axis, world units.
     */
    readonly axisMin: number;
    /**
     * Number of boundary rings (outer + holes).
     */
    readonly contourCount: number;
}

/**
 * The traced outline. Owns wasm memory: call `free()`.
 */
export class ScanOutlineJs {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Every ring's plane coordinates concatenated, `[u0, v0, u1, v1, …]`.
     */
    coords(): Float64Array;
    /**
     * What the run did: cell size, cap hits, ring counts, repairs.
     */
    diagnostics(): ScanOutlineDiagnosticsJs;
    /**
     * Vertex count of each ring, in `coords()` order.
     */
    ringLengths(): Uint32Array;
    /**
     * The ring directly containing each ring (a hole's outer boundary, an
     * island's hole), or `-1` at top level.
     */
    ringParents(): Int32Array;
    /**
     * Ring index at which each shape starts; entry `s` is shape `s`'s outer
     * ring and the rings up to the next entry are its holes.
     */
    shapeOffsets(): Uint32Array;
    /**
     * Every ring mapped through the plane frame, `[x0, y0, z0, …]` in
     * `coords()` order, or `undefined` when no frame was given.
     */
    worldCoords(): Float64Array | undefined;
    /**
     * Total number of rings (outer boundaries and holes).
     */
    readonly ringCount: number;
    /**
     * Number of outer boundaries.
     */
    readonly shapeCount: number;
}

/**
 * Flat result of `simplifyMeshes`: per surviving element `i`,
 * `vertexCounts[i]` vertices and `indexCounts[i]` indices taken in order
 * from the concatenated arrays (mirrors the `exportGlbFromMeshes` wire
 * convention). `localPositions` is 1:1 with `renderPositions` (f64, file
 * units, element object frame); `localIndices` is 1:1 with `renderIndices`
 * but in the IFC frame's winding. Skipped elements are reported in
 * `skippedIds` / `skippedReasons` and must keep their original geometry.
 */
export class SimplifiedMeshes {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly cavitiesDropped: Uint32Array;
    readonly elementIds: Uint32Array;
    readonly indexCounts: Uint32Array;
    readonly levels: Uint8Array;
    readonly localIndices: Uint32Array;
    readonly localPositions: Float64Array;
    readonly renderIndices: Uint32Array;
    readonly renderNormals: Float32Array;
    /**
     * xyz per element (frame matches the render positions' convention).
     */
    readonly renderOrigins: Float64Array;
    readonly renderPositions: Float32Array;
    readonly skippedIds: Uint32Array;
    /**
     * Skip reason per `skippedIds` entry (stable slugs:
     * `no-geometry` / `missing-placement` / `singular-placement` /
     * `empty-result` / `invalid-unit-scale`).
     */
    readonly skippedReasons: any[];
    readonly trisAfter: Uint32Array;
    readonly trisBefore: Uint32Array;
    readonly vertexCounts: Uint32Array;
}

/**
 * A persistent, editable floor-plate topology. See the module docs.
 */
export class SpacePlateHandle {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Author a new room from a flat ring `[x0, y0, x1, y1, …]` (no repeated
     * closing vertex). `source` `-1` marks a user-drawn room. Winding is
     * normalised to CCW; returns the new room patch. The room is its own
     * connected component — it does not merge into existing topology.
     * Throws when `coords` has odd length, and `TooManyVertices` when it has
     * more than 16384 vertices (the same ceiling as the constructor's wall
     * segments).
     */
    addFace(coords: Float64Array | number[], source: number): any;
    /**
     * Bounding half-edges of a face paired with their source element —
     * `[{ edge, source }, …]` — for `IfcRelSpaceBoundary` at bake.
     */
    boundingElements(face: number): any;
    /**
     * Dissolve a degree-2 vertex, welding its two edges into one straight
     * edge between the neighbours — the inverse of `splitEdge`, and the
     * "delete this corner / node" affordance. Returns the rooms it changed.
     * Rejects a wall junction (degree ≥ 3) or a weld that would duplicate an
     * edge.
     */
    dissolveVertex(v: number): any;
    /**
     * Move a vertex; returns the rooms it changed. A shared wall is one edge
     * whose endpoints are shared vertices, so one drag updates both rooms.
     */
    dragVertex(v: number, x: number, y: number): any;
    /**
     * Deep-copy the plate for an undo/redo snapshot. The clone owns its own
     * heap; the caller must `.free()` it like any handle.
     */
    duplicate(): SpacePlateHandle;
    /**
     * Absolute area (m²) of a face.
     */
    faceArea(face: number): number;
    /**
     * Flat outline `[x0, y0, x1, y1, …]` of a face (no repeated closing vertex).
     */
    faceOutline(face: number): Float64Array;
    /**
     * Nearest live vertex id to `(x, y)` within `tol`, or `undefined`.
     */
    findVertexNear(x: number, y: number, tol: number): number | undefined;
    /**
     * FACE-BASED build: rooms are the gaps between wall footprint rectangles.
     * `rectCoords` is flat `[x0, y0, x1, y1, x2, y2, x3, y3, …]` — 8 f64 per wall
     * (its 4 plan-rectangle corners, CCW). A bounded arrangement face is a room
     * only if its centroid is outside every rectangle (a gap, not a wall
     * interior). The room outline IS the net (inner-face) area; `gapBoundary`
     * gives the centre axis (½ thickness) and the gross outer face.
     */
    static fromWallRects(rect_coords: Float64Array | number[], snap_tolerance: number, min_area: number): SpacePlateHandle;
    /**
     * Face-based gap-room boundary as flat `[x0, y0, …]`: each edge pushed
     * OUTWARD (into the wall) by `factor × the source wall's half-thickness`.
     * `0` → net (the gap / inner faces); `1` → centre axis (½ thickness, the
     * editable node line on the wall mid); `2` → gross outer face.
     */
    gapBoundary(face: number, factor: number): Float64Array;
    /**
     * Remove a shared wall, unioning the two rooms it separated. Returns the
     * surviving room. Throws `TooManyVertices` when that room would have more
     * than 16384 corners.
     */
    mergeFaces(edge: number): any;
    /**
     * The room on the far side of a half-edge (its twin's face), or
     * `undefined`. O(1) — the "who's across this wall" query.
     */
    neighborAcross(edge: number): number | undefined;
    /**
     * The face outline offset to a wall boundary, as flat `[x0, y0, …]`: each
     * edge is moved by its own wall's half-thickness — inward when `inset`
     * (the net / inner face), outward otherwise (the gross / outer face).
     * Shared room↔room edges are pinned when pushing outward. Falls back to the
     * centreline outline when no offset applies — so it's always a sane ring.
     * (For a `center` boundary just use `faceOutline`.)
     */
    netOutline(face: number, inset: boolean): Float64Array;
    /**
     * Build a plate from flat wall-axis segments.
     *
     * `segCoords`: `[ax, ay, bx, by, …]` (length a multiple of 4).
     * `segSources`: one `i32` per segment, `-1` for none.
     * `segHalfThickness`: one `f64` per segment — half the wall's thickness in
     * metres, carried onto the derived edges for `netOutline`. Pass an empty
     * array (or all zeros) when thickness is unknown (centreline only).
     * `snapTolerance` / `minArea`: pass `<= 0` to take the defaults.
     */
    constructor(seg_coords: Float64Array | number[], seg_sources: Int32Array | number[], seg_half_thickness: Float64Array | number[], snap_tolerance: number, min_area: number);
    /**
     * Sweep the whole plate clean: remove dangling spur walls, isolated nodes,
     * and redundant collinear nodes — the "clean up orphans" / eraser action.
     * Area-neutral and idempotent. Returns how many topology elements were
     * pruned (0 = the plate was already clean); the caller re-renders via
     * `snapshot` like any other edit.
     */
    prune(): number;
    /**
     * Remove a wall edge, choosing the right semantics from its two faces:
     * two real rooms → union them; a bridge / spur / outer-only wall → delete
     * it and auto-clean the orphaned inner lines and nodes it leaves; a real
     * enclosing wall (room ↔ exterior) → rejected (`BordersExterior`). This is
     * the "remove this wall and tidy up" affordance for the orphan cruft the
     * non-destructive wall arrangement leaves behind. Returns the rooms it
     * changed (empty if the edge bounded no room). Throws `TooManyVertices`
     * when the union would have more than 16384 corners.
     */
    removeEdge(edge: number): any;
    /**
     * Face ids of every live room.
     */
    roomIds(): Uint32Array;
    /**
     * Set a face's floor / ceiling planes (the vertical dimension that turns a
     * 2D face into a prismatic space at bake).
     */
    setFaceHeight(face: number, floor_z: number, ceiling_z: number, non_planar: boolean): void;
    /**
     * All live rooms as `{ face, area, simple, outline }` patches.
     */
    snapshot(): any;
    /**
     * Insert a new vertex at `(x, y)` on edge `edge`, subdividing it (no new
     * face). Returns the new vertex id — use it as a `splitFace` endpoint to
     * cut between points that weren't existing corners. Project `(x, y)` onto
     * the edge to keep areas unchanged. Throws `TooManyVertices` when a room
     * would get more than 16384 corners.
     */
    splitEdge(edge: number, x: number, y: number): number;
    /**
     * Subdivide a face with a partition between two of its vertices. `source`
     * `-1` marks a brand-new partition (materialised as a fresh wall at bake).
     * Returns the kept face and the new face.
     */
    splitFace(face: number, va: number, vb: number, source: number): any;
    /**
     * Number of live rooms.
     */
    readonly roomCount: number;
}

/**
 * One closed solid of a split element.
 */
export class ZonePieceJs {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Flat triangle indices into `positions`.
     */
    readonly indices: Uint32Array;
    /**
     * Flat `[x, y, z, ...]` in the caller's frame.
     */
    readonly positions: Float64Array;
    /**
     * Enclosed volume of this piece, cubic units of the caller's frame.
     */
    readonly volume: number;
    /**
     * Index into the zone array that was passed in, or `-1` for the part of
     * the element inside no zone.
     */
    readonly zoneIndex: number;
}

/**
 * The result of splitting one element.
 */
export class ZoneSplitJs {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Piece `index`, or `undefined` when out of range. Each call COPIES the
     * piece out, matching the rest of this API surface.
     */
    piece(index: number): ZonePieceJs | undefined;
    readonly pieceCount: number;
    /**
     * The part of the element inside NO zone could not be built.
     *
     * Separate from `sumErrorRel` because the two have opposite fixes: a
     * raised sum means the zones overlap and want redrawing, while this means
     * real volume is MISSING from the result. A caller must refuse the split
     * outright rather than publish the zone pieces alone.
     */
    readonly remainderFailed: boolean;
    /**
     * How far the pieces are from summing to the whole, relative.
     *
     * The invariant #2508 puts above everything else here. Exposed rather than
     * enforced: the caller decides what to do with a split that does not add
     * up (the expected cause is zones that overlap each other), and a number
     * it can show beats a silent refusal.
     */
    readonly sumErrorRel: number;
    /**
     * Enclosed volume of the input element.
     */
    readonly wholeVolume: number;
}

/**
 * Compute the intersection solid of one clashing pair.
 *
 * `positionsA` / `positionsB` are flat world-space XYZ; `indicesA` /
 * `indicesB` are flat triangle indices into their own operand.
 *
 * ```javascript
 * const solid = clashIntersectionSolid(posA, idxA, posB, idxB);
 * if (solid.isSolid) {
 *   draw(solid.positions, solid.indices, solid.volumeM3);
 * } else {
 *   keepContactMarker(solid.degenerateReason); // e.g. "no-overlap"
 * }
 * solid.free();
 * ```
 */
export function clashIntersectionSolid(positions_a: Float32Array | number[], indices_a: Uint32Array | number[], positions_b: Float32Array | number[], indices_b: Uint32Array | number[]): ClashIntersectionSolidJs;

/**
 * `a - b`, keeping EVERY disjoint remnant.
 *
 * This is the operation the existing `subtract_2d` could not stand in for: it
 * returns one shape per island, where `subtract_2d` collapses to the largest
 * (correct for a single extrusion profile, silent geometry loss anywhere else).
 *
 * `b` may hold any number of rings; they subtract as their union, so there is
 * no separate "difference against many" entry point.
 */
export function difference2d(a: Contours2D, b: Contours2D): Contours2D;

/**
 * Initialize the WASM module.
 *
 * This function is called automatically when the WASM module is loaded.
 * It sets up panic hooks for better error messages in the browser console,
 * and points core's scan diagnostics at that console too.
 */
export function init(): void;

/**
 * `a ∩ b`.
 */
export function intersection2d(a: Contours2D, b: Contours2D): Contours2D;

/**
 * Compute the winding-robust 2D footprint outline of a triangle mesh.
 *
 * `positions` is flat XYZ; `indices` is flat triangle indices. `axis` is
 * 0/1/2 = x/y/z (the cut axis, WebGL Y-up). Returns `undefined` when the mesh
 * has no triangles or projects to nothing: the element has no footprint.
 *
 * THROWS when the outline was not computed: an `axis` outside 0..=2, or a
 * mesh with more valid projected triangles than the overlay budget (50 000).
 * The viewer's outline provider catches the throw and draws its TypeScript
 * silhouette for that mesh.
 *
 * ```javascript
 * const outline = meshOutline2d(positions, indices, 1, false); // axis 1 = y
 * if (outline) {
 *   for (let i = 0; i < outline.contourCount; i++) {
 *     const ring = outline.contour(i); // Float32Array of [u0, v0, u1, v1, ...]
 *   }
 *   outline.free();
 * }
 * ```
 */
export function meshOutline2d(positions: Float32Array | number[], indices: Uint32Array | number[], axis: number, flipped: boolean): MeshOutlineJs | undefined;

/**
 * Resolve a ring soup into disjoint outer/hole shapes without changing the
 * area it covers (a self-union). Use it to give a hand-built set — or a
 * `meshOutline2d` result — the shape grouping the operations produce.
 */
export function resolve2d(a: Contours2D): Contours2D;

/**
 * Split a mesh into one closed solid per zone, plus the remainder.
 *
 * `positions` is flat XYZ (f64, caller's frame), `indices` flat triangle
 * indices. `zones` is flat, SEVEN numbers per zone:
 * `[cx, cy, cz, sx, sy, sz, rotationY]`, where the sizes are FULL extents
 * (matching the viewer's `Zone.size`) and the rotation is radians about the
 * vertical axis. A trailing partial zone is ignored rather than guessed at.
 *
 * A zone becomes a PRISM (#2508 item 4) when `footprint_counts[i]` is at
 * least 3: it then takes that many `[x, z]` pairs from `footprints`, in order,
 * and uses the 7-tuple only for its vertical extent (`cy +/- sy/2`). The
 * footprint must be CONVEX; the viewer gates that on import, because a concave
 * polygon fans into overlapping triangles and would cut wrong rather than
 * fail. A count of 1 or 2 is not a polygon: it still consumes its pairs, so
 * later zones stay aligned, and leaves that zone a box. Passing empty arrays
 * keeps every zone a box.
 *
 * The caller must have established that the mesh is a closed orientable solid
 * first, exactly as it must before quoting a volume at all (#1891/#1993): a
 * clip of an open shell produces pieces whose volumes are arbitrary rather
 * than approximate.
 *
 * A triangle with an out-of-range index or a non-finite coordinate is DROPPED
 * rather than reported, matching `kernel::mesh_bridge::mesh_to_tris`, which is
 * panic-free for the same reason: the alternative is a crash deep in the
 * predicates. It does mean a malformed caller can open the surface and get
 * meaningless volumes with a plausible `sumErrorRel`, so the closure proof
 * above is the caller's responsibility and not a formality.
 *
 * Returns `undefined` when a zone parameter is non-finite, or a mesh vertex
 * or zone corner lies past ±2^128, the exact kernel's coordinate bound
 * (#7677): such a split is refused rather than answered wrongly.
 *
 * Returns `undefined` if an intersection, zone union or remainder exhausts
 * the exact kernel's work budget. Completed pieces are not returned as a
 * successful partial split, and a failed empty piece is not treated as disjoint.
 *
 * Returns `undefined` when the mesh encloses no volume (no triangles survive
 * the filter above, or the shell is degenerate): there is nothing to split,
 * and a result for it would report `pieceCount` 1, `sumErrorRel` 0 and
 * `remainderFailed` false, a perfect split of nothing. A caller that gates
 * on those numbers must treat `undefined` as "no split", not as "no error".
 *
 * ```javascript
 * const split = splitMeshByZones(positions, indices, new Float64Array([
 *   0, 0, 0, 10, 10, 10, 0,
 * ]));
 * if (!split) return; // no usable complete split
 * for (let i = 0; i < split.pieceCount; i++) {
 *   const piece = split.piece(i);
 *   // piece.zoneIndex, piece.positions, piece.indices, piece.volume
 *   piece.free();
 * }
 * split.free();
 * ```
 */
export function splitMeshByZones(positions: Float64Array | number[], indices: Uint32Array | number[], zones: Float64Array | number[], footprints?: Float64Array | number[] | null, footprint_counts?: Uint32Array | number[] | null): ZoneSplitJs | undefined;

/**
 * Trace closed outlines from slab points given in plane coordinates.
 *
 * THROWS on invalid options or plane frame (unknown field, non-finite or
 * out-of-range value). Points that are not finite are skipped and counted.
 */
export function traceScanOutline(plane_xy: Float32Array | number[], options?: ScanOutlineOptionsJs | null, plane_frame?: ScanOutlinePlaneFrameJs | null): ScanOutlineJs;

/**
 * `a ∪ b`.
 */
export function union2d(a: Contours2D, b: Contours2D): Contours2D;

/**
 * Get the version of IFC-Lite.
 *
 * # Returns
 *
 * Version string (e.g., "0.1.0")
 *
 * # Example
 *
 * ```javascript
 * console.log(`IFC-Lite version: ${version()}`);
 * ```
 */
export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_clashchunkworker_free: (a: number, b: number) => void;
    readonly __wbg_clashintersectionsolidjs_free: (a: number, b: number) => void;
    readonly __wbg_clashrunresult_free: (a: number, b: number) => void;
    readonly __wbg_clashsession_free: (a: number, b: number) => void;
    readonly __wbg_contours2d_free: (a: number, b: number) => void;
    readonly __wbg_ifcapi_free: (a: number, b: number) => void;
    readonly __wbg_landxmltinstreamsession_free: (a: number, b: number) => void;
    readonly __wbg_meshoutlinejs_free: (a: number, b: number) => void;
    readonly __wbg_scanoutlinejs_free: (a: number, b: number) => void;
    readonly __wbg_simplifiedmeshes_free: (a: number, b: number) => void;
    readonly __wbg_spaceplatehandle_free: (a: number, b: number) => void;
    readonly __wbg_zonepiecejs_free: (a: number, b: number) => void;
    readonly __wbg_zonesplitjs_free: (a: number, b: number) => void;
    readonly clashIntersectionSolid: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly clashchunkworker_broadInit: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly clashchunkworker_broadNextPage: (a: number, b: number, c: number) => void;
    readonly clashchunkworker_new: (a: number) => number;
    readonly clashchunkworker_registerPrototypes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly clashchunkworker_runChunk: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => void;
    readonly clashchunkworker_takeChunkFloats: (a: number, b: number) => void;
    readonly clashintersectionsolidjs_degenerateReason: (a: number, b: number) => void;
    readonly clashintersectionsolidjs_indices: (a: number, b: number) => void;
    readonly clashintersectionsolidjs_isSolid: (a: number) => number;
    readonly clashintersectionsolidjs_positions: (a: number, b: number) => void;
    readonly clashintersectionsolidjs_requiredM: (a: number) => number;
    readonly clashintersectionsolidjs_thicknessM: (a: number) => number;
    readonly clashintersectionsolidjs_triangleCount: (a: number) => number;
    readonly clashintersectionsolidjs_volumeM3: (a: number) => number;
    readonly clashrunresult_a: (a: number, b: number) => void;
    readonly clashrunresult_b: (a: number, b: number) => void;
    readonly clashrunresult_bounds: (a: number, b: number) => void;
    readonly clashrunresult_depthFloor: (a: number, b: number) => void;
    readonly clashrunresult_distance: (a: number, b: number) => void;
    readonly clashrunresult_distanceKind: (a: number, b: number) => void;
    readonly clashrunresult_points: (a: number, b: number) => void;
    readonly clashrunresult_status: (a: number, b: number) => void;
    readonly clashsession_ingest: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly clashsession_new: () => number;
    readonly clashsession_runRule: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly contours2d_bounds: (a: number) => any;
    readonly contours2d_coords: (a: number) => any;
    readonly contours2d_fromMeshOutline: (a: number) => number;
    readonly contours2d_isEmpty: (a: number) => number;
    readonly contours2d_new: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly contours2d_ring: (a: number, b: number) => any;
    readonly contours2d_ringCount: (a: number) => number;
    readonly contours2d_ringLengths: (a: number) => any;
    readonly contours2d_shapeCount: (a: number) => number;
    readonly contours2d_shapeOffsets: (a: number) => any;
    readonly difference2d: (a: number, b: number) => number;
    readonly ifcapi_buildHeightGridBytes: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_buildHeightGridSeamBytes: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_calibrateAppearancePlane: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_catalogAppearance: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_createLandXmlTinStreamSession: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_diagnoseGeometry: (a: number, b: number, c: number) => any;
    readonly ifcapi_doorTopology: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly ifcapi_exportCsv: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly ifcapi_exportDfjson: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_exportGlb: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => void;
    readonly ifcapi_exportGlbFromMeshes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number) => void;
    readonly ifcapi_exportGlbNamedByGlobalId: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => void;
    readonly ifcapi_exportHbjson: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_exportHbjsonWithStats: (a: number, b: number, c: number, d: number, e: number) => any;
    readonly ifcapi_exportIfcx: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_exportJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly ifcapi_exportJsonld: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly ifcapi_exportKmzFromMeshes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number, a1: number) => void;
    readonly ifcapi_exportLandXmlTerrain: (a: number, b: number, c: number, d: number, e: number, f: number, g: any) => void;
    readonly ifcapi_exportMerged: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly ifcapi_exportObj: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly ifcapi_exportStep: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly ifcapi_exportStepWithWarnings: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly ifcapi_exportUsd: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_extractSweptDiskDescriptions: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_extrusionDefinitions: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_inspectLandXmlAlignmentAtDistance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly ifcapi_is_ready: (a: number) => number;
    readonly ifcapi_new: () => number;
    readonly ifcapi_parseCityGmlBytes: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_parseCityJsonBytes: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_parseLandXmlSourceBytes: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_parseLandXmlSourceBytesWithOptions: (a: number, b: number, c: number, d: number, e: any) => void;
    readonly ifcapi_parseLandXmlTinBytes: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_parseThreeDBagCityJsonBytes: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_planAnnotationPlane: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_planAppearance: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_planCapturedMesh: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_planMapConversionNormalization: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_planMeshTransfer: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly ifcapi_planPageAppearance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly ifcapi_planPdfFillAnnotation: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_planPointTransfer: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => void;
    readonly ifcapi_planSectionExport: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly ifcapi_preparePdfVectorPage: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_probeLandXmlAlignmentAtDistance: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly ifcapi_probeLandXmlAlignmentAtStation: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly ifcapi_proposeScanElements: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_registerScanCorrespondences: (a: number, b: number, c: number, d: number) => void;
    readonly ifcapi_segmentScanPoints: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly ifcapi_simplifyMeshes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number, a1: number) => void;
    readonly ifcapi_version: (a: number, b: number) => void;
    readonly init: () => void;
    readonly intersection2d: (a: number, b: number) => number;
    readonly landxmltinstreamsession_abort: (a: number) => void;
    readonly landxmltinstreamsession_advanceChunk: (a: number, b: number, c: number, d: number) => void;
    readonly landxmltinstreamsession_drain: (a: number, b: number, c: number) => void;
    readonly landxmltinstreamsession_finish: (a: number, b: number) => void;
    readonly landxmltinstreamsession_finishCursor: (a: number, b: number) => void;
    readonly landxmltinstreamsession_header: (a: number, b: number) => void;
    readonly landxmltinstreamsession_outputPending: (a: number) => number;
    readonly landxmltinstreamsession_queuedBytes: (a: number) => number;
    readonly landxmltinstreamsession_queuedEvents: (a: number) => number;
    readonly meshOutline2d: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly meshoutlinejs_axisMax: (a: number) => number;
    readonly meshoutlinejs_axisMin: (a: number) => number;
    readonly meshoutlinejs_contour: (a: number, b: number) => any;
    readonly meshoutlinejs_contourCount: (a: number) => number;
    readonly resolve2d: (a: number) => number;
    readonly scanoutlinejs_coords: (a: number) => any;
    readonly scanoutlinejs_diagnostics: (a: number, b: number) => void;
    readonly scanoutlinejs_ringCount: (a: number) => number;
    readonly scanoutlinejs_ringLengths: (a: number) => any;
    readonly scanoutlinejs_ringParents: (a: number) => any;
    readonly scanoutlinejs_shapeCount: (a: number) => number;
    readonly scanoutlinejs_shapeOffsets: (a: number) => any;
    readonly scanoutlinejs_worldCoords: (a: number) => any;
    readonly simplifiedmeshes_cavitiesDropped: (a: number) => any;
    readonly simplifiedmeshes_elementIds: (a: number) => any;
    readonly simplifiedmeshes_indexCounts: (a: number) => any;
    readonly simplifiedmeshes_levels: (a: number) => any;
    readonly simplifiedmeshes_localIndices: (a: number) => any;
    readonly simplifiedmeshes_localPositions: (a: number) => any;
    readonly simplifiedmeshes_renderIndices: (a: number) => any;
    readonly simplifiedmeshes_renderNormals: (a: number) => any;
    readonly simplifiedmeshes_renderOrigins: (a: number) => any;
    readonly simplifiedmeshes_renderPositions: (a: number) => any;
    readonly simplifiedmeshes_skippedIds: (a: number) => any;
    readonly simplifiedmeshes_skippedReasons: (a: number, b: number) => void;
    readonly simplifiedmeshes_trisAfter: (a: number) => any;
    readonly simplifiedmeshes_trisBefore: (a: number) => any;
    readonly simplifiedmeshes_vertexCounts: (a: number) => any;
    readonly spaceplatehandle_addFace: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly spaceplatehandle_boundingElements: (a: number, b: number, c: number) => void;
    readonly spaceplatehandle_dissolveVertex: (a: number, b: number, c: number) => void;
    readonly spaceplatehandle_dragVertex: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly spaceplatehandle_duplicate: (a: number) => number;
    readonly spaceplatehandle_faceArea: (a: number, b: number) => number;
    readonly spaceplatehandle_faceOutline: (a: number, b: number, c: number) => void;
    readonly spaceplatehandle_findVertexNear: (a: number, b: number, c: number, d: number) => number;
    readonly spaceplatehandle_fromWallRects: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly spaceplatehandle_gapBoundary: (a: number, b: number, c: number, d: number) => void;
    readonly spaceplatehandle_mergeFaces: (a: number, b: number, c: number) => void;
    readonly spaceplatehandle_neighborAcross: (a: number, b: number) => number;
    readonly spaceplatehandle_netOutline: (a: number, b: number, c: number, d: number) => void;
    readonly spaceplatehandle_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly spaceplatehandle_prune: (a: number) => number;
    readonly spaceplatehandle_removeEdge: (a: number, b: number, c: number) => void;
    readonly spaceplatehandle_roomCount: (a: number) => number;
    readonly spaceplatehandle_roomIds: (a: number, b: number) => void;
    readonly spaceplatehandle_setFaceHeight: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly spaceplatehandle_snapshot: (a: number, b: number) => void;
    readonly spaceplatehandle_splitEdge: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly spaceplatehandle_splitFace: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly splitMeshByZones: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
    readonly traceScanOutline: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly union2d: (a: number, b: number) => number;
    readonly version: (a: number) => void;
    readonly zonepiecejs_indices: (a: number) => any;
    readonly zonepiecejs_positions: (a: number) => any;
    readonly zonepiecejs_volume: (a: number) => number;
    readonly zonepiecejs_zoneIndex: (a: number) => number;
    readonly zonesplitjs_piece: (a: number, b: number) => number;
    readonly zonesplitjs_pieceCount: (a: number) => number;
    readonly zonesplitjs_remainderFailed: (a: number) => number;
    readonly zonesplitjs_sumErrorRel: (a: number) => number;
    readonly zonesplitjs_wholeVolume: (a: number) => number;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export6: (a: number) => void;
    readonly __wbindgen_export7: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
