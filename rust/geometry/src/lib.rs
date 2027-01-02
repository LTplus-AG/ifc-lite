// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! # IFC-Lite Geometry Processing
//!
//! Efficient geometry processing for IFC models using [earcutr](https://docs.rs/earcutr)
//! triangulation and [nalgebra](https://docs.rs/nalgebra) for transformations.
//!
//! ## Overview
//!
//! This crate transforms IFC geometry representations into GPU-ready triangle meshes:
//!
//! - **Profile Handling**: Extract and process 2D profiles (rectangle, circle, arbitrary)
//! - **Extrusion**: Generate 3D meshes from extruded profiles
//! - **Triangulation**: Polygon triangulation with hole support via earcutr
//! - **CSG Operations**: Full boolean operations (difference, union, intersection)
//! - **Mesh Processing**: Normal calculation and coordinate transformations
//!
//! ## Supported Geometry Types
//!
//! | Type | Status | Description |
//! |------|--------|-------------|
//! | `IfcExtrudedAreaSolid` | Full | Most common - extruded profiles |
//! | `IfcExtrudedAreaSolidTapered` | Full | Lofted extrusion between two profiles |
//! | `IfcFacetedBrep` | Full | Boundary representation meshes |
//! | `IfcTriangulatedFaceSet` | Full | Pre-triangulated (IFC4) |
//! | `IfcBooleanClippingResult` | Full | CSG operations (difference, union, intersection) |
//! | `IfcMappedItem` | Full | Instanced geometry |
//! | `IfcSweptDiskSolid` | Full | Pipe/tube geometry |
//!
//! ## Quick Start
//!
//! ```rust,ignore
//! use ifc_lite_geometry::{extrude_profile, Point2, Profile2D};
//!
//! # fn run() -> ifc_lite_geometry::Result<()> {
//! // Create a 2 x 1 rectangular profile (counter-clockwise)
//! let profile = Profile2D::new(vec![
//!     Point2::new(-1.0, -0.5),
//!     Point2::new(1.0, -0.5),
//!     Point2::new(1.0, 0.5),
//!     Point2::new(-1.0, 0.5),
//! ]);
//!
//! // Extrude along +Z by 3.0 units
//! let mesh = extrude_profile(&profile, 3.0, None)?;
//!
//! println!("Generated {} triangles", mesh.triangle_count());
//! # Ok(())
//! # }
//! ```
//!
//! ## Geometry Router
//!
//! Use the [`GeometryRouter`] to automatically dispatch entities to appropriate processors:
//!
//! ```rust,ignore
//! use ifc_lite_core::{DecodedEntity, EntityDecoder};
//! use ifc_lite_geometry::GeometryRouter;
//!
//! # fn run(decoder: &mut EntityDecoder, entity: &DecodedEntity) -> ifc_lite_geometry::Result<()> {
//! let router = GeometryRouter::new();
//! let mesh = router.process_element(entity, decoder)?;
//! println!("Generated {} triangles", mesh.triangle_count());
//! # Ok(())
//! # }
//! ```
//!
//! ## Performance
//!
//! - **Simple extrusions**: ~2000 entities/sec
//! - **Complex Breps**: ~200 entities/sec
//! - **Boolean operations**: ~20 entities/sec

// Module visibility: only 10 modules below are reached externally by sibling
// crates via a direct submodule path (`ifc_lite_geometry::<module>::...`) and
// must stay `pub`: csg, csg_capture, kernel, material_layer_index, math,
// mesh, placement, projection_outline, rect_fast, space_dcel. Everything else is internal
// wiring; external consumers reach its types through the root-level `pub use`
// re-exports below, so those modules are `pub(crate)` (see #C3.2).
pub(crate) mod alignment;
pub(crate) mod alignment_arc_length;
pub(crate) mod alignment_axis;
mod alignment_sampling;
mod alignment_sampling_curve;
mod alignment_sampling_placement;
mod alignment_units;
pub mod analytic;
mod axis_projection;
mod curve_source;
mod grid_axis;
mod indexed_curve;
mod trimmed_curve;
mod sweep_range;
pub(crate) mod gradient;
pub(crate) mod curve_segment;
pub(crate) mod bool2d;
/// General 2D booleans over contour sets (union/difference/intersection),
/// keeping every disjoint output shape. Distinct from `bool2d`, which is the
/// fixed single-`Profile2D` void-subtraction path. Reached through the
/// root-level re-exports below, so it stays `pub(crate)` per #C3.2.
pub(crate) mod contour_bool2d;
mod contour_composition;
mod contour_grid_guard;
mod overlay_grid;
/// Deterministic Constrained Delaunay Triangulation + bounded Ruppert
/// min-angle refinement. Backs the quality triangulators in `triangulation`.
mod cdt;
mod terrain_cdt;
/// Candidate contact normals for the `clash_solid` trust gate — the directions
/// its thickness measurement is taken along. Internal to that gate, so it stays
/// private; split out only to keep `clash_solid` inside the size ratchet.
mod clash_contact_axes;
pub mod clash_solid;
pub mod csg;
/// Opt-in geometry document: object-local display-mesh definitions and f64
/// placed occurrences with typed identity and revision. Off every default path.
pub mod document;
/// Measurement-only CSG corpus capture (off-by-default `csg_capture` feature).
#[cfg(feature = "csg_capture")]
pub mod csg_capture;
/// Deterministic near-coplanar facet weld for faceted-BREP host meshes.
/// Corrects f32 import jitter (~0.09°) so authored-coplanar roof slope facets
/// are EXACTLY coplanar before the exact-kernel opening cut (issue #1007).
pub(crate) mod facet_weld;
/// Intra-mesh vertex weld + index dedup applied at the per-element mesh source
/// (`build_mesh_data`), collapsing the faceted-brep per-face vertex duplication
/// while keeping creases (distinct normals) split.
pub mod mesh_weld;
/// Structured-diagnostics macro shims for the `observability` feature
/// (tracing when ON, the legacy eprintln fallback when OFF).
pub(crate) mod diag;
#[cfg(feature = "opening-perf-trace")]
#[doc(hidden)]
pub mod opening_perf_trace;
pub(crate) mod diagnostics;
pub(crate) mod error;
/// Total order for `f64` sort keys, NaN last (#7674). Reached through the
/// root-level re-export below.
pub(crate) mod float_order;
pub(crate) mod geom_hash;
/// Shared float-noise-tolerance quantisation constants used by more than one
/// geometry pass (single-sourced so independently-evolving passes can't drift
/// apart on the same tolerance).
pub(crate) mod grid;
pub(crate) mod extrusion;
mod extrusion_loft;
pub(crate) mod instancing;
/// Pure-Rust exact mesh-arrangement CSG kernel — the only CSG kernel, on
/// every target (see docs/architecture/geometry-pipeline.md).
pub mod kernel;
pub mod output_policy;
pub mod material_layer_index;
/// Vector, matrix, frame and AABB math over arrays: the one cross-crate home
/// (`nalgebra` stays geometry's interior type). See the module docs for the
/// op-order and FMA contract.
pub mod math;
pub mod mesh;
mod styled_parts;
// Closure / pairing / volume checks over triangle soups; `pub` only for the shared test oracles.
#[cfg(feature = "test-support")]
pub mod mesh_check;
#[cfg(not(feature = "test-support"))]
pub(crate) mod mesh_check;
/// Cooperative heartbeat from long geometry work to a host that must tell a
/// slow call from a hung one (see the module docs).
pub mod progress;
#[doc(hidden)]
pub mod raster_decoder;
pub mod representation;
pub(crate) mod mesh_orient;
pub(crate) mod scratch_map;
pub mod placement;
pub(crate) mod processors;
pub(crate) mod profile;
pub(crate) mod profile_extractor;
/// [`SkippedProfile`], split out of `profile_extractor` to keep it under
/// its module-size ratchet.
pub(crate) mod profile_skip;
pub(crate) mod profiles;
pub mod projection_outline;
pub mod rect_fast;
#[cfg(feature = "triangulation-alt")]
pub use triangulation::alt_oracle::set_alt_triangulator;
/// Scalar abstraction the extrusion mesher is generic over (`f64` in
/// production and a forward-mode dual number in scalar-adjoint tests).
pub(crate) mod scalar;
/// The extrusion mesher, generic over the scalar. `extrusion`'s public
/// functions are its `f64` instantiations.
pub(crate) mod extrusion_generic;
/// Profile triangulation / ring builders, generic over the scalar.
pub(crate) mod profile_generic;

/// Scalar-adjoint validation (test-only). Runs the production
/// extrusion mesher with a forward-mode dual scalar and grades its adjoints
/// against central finite differences.
#[cfg(test)]
#[path = "scalar_adjoint_tests.rs"]
mod scalar_adjoint;
mod shared_sort;
mod telemetry_transaction;
pub use rect_fast::RectFastStats;
pub(crate) mod router;
/// Owned, explicitly partial construction batches before router publication.
pub mod construction;
pub mod program;
/// Vector outlines traced from a slab of scan points (#6871). Reached through
/// the root-level re-exports below.
pub(crate) mod scan_outline;
/// Per-element mesh simplification for the demesher (cavity removal, grid
/// vertex-clustering decimation, bounding-box collapse).
pub mod simplify;
pub(crate) mod tessellation;
/// Test-harness helpers shared by the termination/deadlock suites (the
/// receive-and-diagnose watchdog). Never present in a shipping build; the
/// `test-support` feature exists so `ifc-lite-processing`'s integration tests
/// can reach it as well.
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
pub mod space_dcel;
pub mod space_index;
pub mod space_portal;
pub mod space_volume;
pub(crate) mod triangulation;
mod trial_counts;
mod twisted_quad;
mod union_find;
pub(crate) mod void_index;
mod void_rels;
/// World-frame test fixture corpus: far-from-origin placements whose offset
/// axis differs from the axis under test, plus the normal-projected f32
/// noise bound they demand (the #2598/#2600/#2529 defect class).
#[cfg(test)]
pub(crate) mod world_frame_fixture;
/// Cut one element into one closed solid per location zone (#2508 item 2), on
/// top of the exact kernel rather than beside it.
pub mod zone_split;

// Re-export nalgebra types for convenience
pub use nalgebra::{Matrix4, Point2, Point3, Vector2, Vector3};

pub use bool2d::{
    compute_signed_area, ensure_ccw, ensure_cw, is_valid_contour, point_in_contour, subtract_2d,
    subtract_multiple_2d, subtract_multiple_2d_counted,
};
pub use contour_composition::FixedGridComposition;
pub use contour_bool2d::{
    boolean_2d, boolean_2d_fixed_grid, ContourFillRule, resolve_2d, sanitize as sanitize_contours, BooleanOp2D, ContourSet, Ring2D,
};
pub use clash_solid::{intersection_solid, DegenerateReason, IntersectionSolid};
pub use union_find::UnionFind;
pub use csg::{calculate_normals, ClippingProcessor, GroupCut, GroupReject, Plane, Triangle};
pub use diagnostics::{BoolFailure, BoolFailureReason, BoolOp, PendingDiagnosticState};
pub use error::{Error, Result};
pub use float_order::cmp_f64_nan_last;
#[doc(hidden)] // shared with `ifc-lite-wasm`
pub use shared_sort::stable_sort_by;
#[allow(deprecated)]
pub use grid_axis::grid_axis_endpoints;
pub use grid_axis::GridAxisReader;
pub use indexed_curve::sample_indexed_segments;
pub use geom_hash::{
    hash_mesh_world, GeometryClosure, GeometryHasher, DEFAULT_GEOM_HASH_TOLERANCE,
    MIN_GEOM_HASH_TOLERANCE,
};
pub use extrusion::{extrude_profile, extrude_profile_lofted, extrude_profile_with_voids};
pub use math::winding::{is_mirroring, is_mirroring_f32, rewind_if_mirrored};
pub use instancing::{
    bake_source_at_world, bake_source_with_origin, bake_template_at_world, collate_and_encode, collate_instances, collate_refs,
    append_own_order_mark, collate_refs_in_basis, collate_refs_verified_in, compose_instance_world_row_major, decode_instance_finishes, decode_instanced,
    encode_instanced, encode_refs, encode_refs_with_finishes, encode_refs_with_styles, instance_rel_row_major_f32, recomposes, verify_recomposition, Collated,
    DecodedInstance, DecodedInstanced, DecodedTemplate, InstanceMeshRef, InstanceOccurrence,
    InstanceTemplate, RelAnchor, INSTANCED_MAGIC, INSTANCED_VERSION, OWN_ORDER_MAGIC, OWN_ORDER_VERSION,
};
pub use material_layer_index::{
    LayerAxis, LayerBuildup, LayerInfo, MaterialLayerFlat, MaterialLayerIndex,
};
pub use mesh::{InstanceMeta, Mesh, SubMesh, SubMeshCollection};
pub use styled_parts::StyledSubMeshes;
pub use mesh_orient::{orient_mesh_outward, orient_mesh_outward_verdict, OrientVerdict};
pub use processors::{
    AdvancedBrepProcessor, BooleanClippingProcessor, ExtrudedAreaSolidProcessor,
    ExtrudedAreaSolidTaperedProcessor, FaceBasedSurfaceModelProcessor, FacetedBrepProcessor,
    binary_textures_refused, build_texture_index, build_texture_index_with_vertex_lists, embedded_raster_dimensions, MAX_TEXTURE_DIMENSION, ImageTextureRef, MeshTexture, PolygonalFaceSetProcessor,
    ResolvedTextureMap, RevolvedAreaSolidProcessor, TextureAttachment, TextureSource, SurfaceOfLinearExtrusionProcessor,
    SweptDiskSolidProcessor, TriangulatedFaceSetProcessor,
};
pub use alignment::{AlignmentCurve, AlignmentFrame};
pub use alignment_axis::locate_axis_curve;
pub use curve_segment::budget::with_alignment_sampling_budget;
#[doc(hidden)]
pub use alignment_sampling::sample_alignment_axes_by_project;
#[doc(hidden)]
pub use alignment_units::AlignmentUnitsOf;
pub use alignment_sampling::{
    sample_alignment_axes, AlignmentAxis, AlignmentSample, AlignmentSamplingDiagnostic,
    AlignmentSamplingDiagnosticCode, AlignmentSamplingOptions, AlignmentSamplingReport,
    SampledAlignmentAxis,
};
pub use analytic::{
    extract_analytic_extrusion, extract_analytic_profile, extract_swept_disk,
    AnalyticCurveSegment, AnalyticExtrusion, AnalyticProfile, AnalyticProfileLoop,
    AnalyticStatus, AnalyticSweptDisk, ProfileLoopKind,
};
pub use profile::{Profile2D, Profile2DWithVoids, ProfileType, VoidInfo};
#[doc(hidden)]
pub use profile_extractor::extract_profiles_by_project;
pub use profile_extractor::{extract_profiles, extract_profiles_with_diagnostics, ExtractedProfile};
pub use profile_skip::SkippedProfile;
pub use profiles::ProfileProcessor;
pub use cdt::take_cdt_recovery_fallbacks;
pub use terrain_cdt::{
    triangulate_terrain_pslg, triangulate_terrain_pslg_with_progress, TerrainCdtError,
    TerrainCdtMesh,
};
pub use kernel::plane_weld::take_plane_weld_stats;
pub use router::take_bool2d_stats;
#[cfg(not(target_arch = "wasm32"))]
pub use router::voids::cut_cache::{
    cut_cache_collect_groups, cut_cache_enabled, cut_cache_set_enabled_override, take_cut_cache_groups, take_cut_cache_stats, CutCache, CutCacheStats, SharedCutCache,
};
pub use router::{take_prism_defers, take_prism_stats};
pub use router::{
    aggregate_diagnostics, count_attributed_products, format_unsupported_breakdown,
    local_frame_set_enabled_override, meshed_representations, ClassificationStats, UNATTRIBUTED_PRODUCT_ID,
    GEOMETRY_DIAGNOSTICS_SCHEMA_VERSION, FACETED_BREP_DEDUP_FACE_LIMIT,
    BudgetRefusal, ClassificationSummary, GeometryDiagnostics, GeometryProcessor, GeometryRouter, HostBbox,
    HostOpeningDiagnostic, ItemDedupCache, ItemFailureCounts, ItemFailures, MappedInstancePlan, ProductFailures, OpeningDiagnostic, OpeningKindDiag,
    ReasonCount, RectFastSummary, RectParam, RouterConfig, SharedMappedItemCache, AccountedMappedItemCache, SharedBrepSignatureCache, WorstHost,
};

/// The large-coordinate threshold and its predicate, defined in
/// `ifc_lite_core::limits` so core's own bounds scan can use them too.
pub use ifc_lite_core::limits::{coord_is_large, LARGE_COORD_THRESHOLD_METERS};
pub use simplify::{simplify_mesh, SimplifyOptions, SimplifyStats};
pub use scan_outline::{
    trace_scan_outline, PlaneFrame, ScanOutline, ScanOutlineDiagnostics, ScanOutlineOptions, MAX_CELLS_LIMIT,
    MAX_GAP_LIMIT, MAX_SNAP_DISTANCE_CELLS, MAX_VERTEX_MOVE_CELLS, MIN_CELL_SIZE_LIMIT,
};
pub use tessellation::{scale_segments, TessellationQuality};
pub use placement::rotation_angle_about_z;
pub use triangulation::triangulate_polygon;
pub use void_index::{
    build_aggregate_children_index, compute_parts_to_skip, propagate_voids_to_parts,
    propagate_voids_via_aggregates, VoidIndex,
};
pub use void_rels::{compute_parts_to_skip_with_index, fold_aggregate_rels, resolve_void_index, void_index_from_content};

mod gpu_parametric;
mod gpu_parametric_wire;
pub use gpu_parametric_wire::GpuParametricWriter;

mod exact_topology;

/// Explicit resource admission for audited canonical execution sites.
pub mod resource;

#[cfg(test)]
#[path = "../tests/support/profile_walk_model.rs"]
mod profile_walk_model;
