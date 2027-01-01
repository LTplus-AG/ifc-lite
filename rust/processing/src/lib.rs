// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared IFC processing pipeline and types.
//!
//! This crate extracts the core processing logic so it can be used by both
//! the HTTP server and the native FFI library.
//!
// The example unwraps an .ifcZIP, so it exists where `unwrap_ifczip` does.
#![cfg_attr(all(feature = "ifczip", not(target_arch = "wasm32")), doc = include_str!("worked_example.md"))]

pub mod appearance;
pub mod data_model;
pub mod analytic_export;
pub mod pdf_vector;
pub mod determinism;
mod fingerprint;
pub(crate) mod parallel_scan;
mod shard_classes;
#[allow(deprecated)] // Compatibility exports until C10.
pub use parallel_scan::{
    scan_shard_result, scan_shard_with_types, ShardScan, scan_shard_with_diagnostics,
    build_entity_index_parallel, scan_shard, scan_shard_with_refusals, ShardRecords, ShardRefusals,
};
#[allow(deprecated)] // Compatibility exports until C10.
pub use shard_classes::{
    classify_type_name, scan_shard_classified, scan_shard_classified_with_refusals,
    PREPASS_CLASS_CODE_MASK,
    PREPASS_CLASS_FLAG_GEOMETRY_JOB, PREPASS_CLASS_FLAG_TYPE_CANDIDATE,
    PREPASS_CLASS_INDEXED_COLOUR_MAP, PREPASS_CLASS_MATERIAL_DEF_REPR,
    PREPASS_CLASS_MAPPED_ITEM, PREPASS_CLASS_MATERIAL_LAYER_SET, PREPASS_CLASS_NONE,
    PREPASS_CLASS_PROJECT, PREPASS_CLASS_REL_DEFINES_BY_TYPE,
    PREPASS_CLASS_REL_AGGREGATES, PREPASS_CLASS_REL_ASSOCIATES_MATERIAL, PREPASS_CLASS_REL_FILLS,
    PREPASS_CLASS_REL_VOIDS, PREPASS_CLASS_SITE, PREPASS_CLASS_STYLED_ITEM,
};
// `determinism::diff_report` unit tests (#1549) live in this sibling
// `_tests.rs` file, declared from here rather than inside `determinism.rs`,
// because that module already sits exactly at its frozen
// `module_size_ratchet` budget (`tests/module_size_allowlist.txt`); adding
// even a `mod` declaration there would fail the "no allowlisted file grows"
// gate. `_tests.rs` is itself exempt from that ratchet (see
// `module_size_ratchet.rs`'s `is_exempt`).
#[cfg(test)]
#[path = "determinism_tests.rs"]
mod determinism_tests;
pub mod door_topology;
pub mod topology_route;
pub mod spatial_topology;
pub mod element;
pub mod execution;
pub mod retained_geometry;
pub mod retained_requests;
mod geometry_pool;
pub use geometry_pool::{
    geometry_pool, geometry_pool_builder, run_on_geometry_pool, GEOMETRY_STACK_BYTES,
};
// Declared here rather than inside `geometry_pool.rs` so the revert oracle can
// attribute it to the lib test target.
#[cfg(test)]
mod geometry_pool_tests;
pub mod geometry_export;
mod georeferencing;
#[cfg(all(feature = "ifczip", not(target_arch = "wasm32")))]
mod ifczip;
#[cfg(all(feature = "ifczip", not(target_arch = "wasm32")))]
pub use ifczip::{unwrap_ifczip, IfcZipError, IFCZIP_MAX_MODEL_BYTES};
#[cfg(not(target_arch = "wasm32"))]
mod mapped_source;
#[cfg(not(target_arch = "wasm32"))]
pub use mapped_source::{process_path, MappedSource};
pub mod pipeline_diagnostics;
pub mod prepass;
pub mod project_units;
mod prepass_styled;
pub use prepass_styled::flat_styles_rgba8_from_geometry_columns;
mod prepass_type_material;
mod prepass_wire;
mod processor;
mod product_geometry_audit;
pub use product_geometry_audit::ProductGeometryAudit;
pub mod scan;
pub mod discovery;
pub(crate) mod point_pca;
pub mod scan_proposals;
pub mod scan_segmentation;
pub(crate) mod simplify_math;
pub mod simplify_session;
// `simplify_session` unit tests live in a sibling `_tests.rs` file so the
// module itself stays inside its `module_size_ratchet` budget (same pattern
// as `determinism_tests.rs`; `_tests.rs` files are ratchet-exempt).
#[cfg(test)]
#[path = "simplify_session_tests.rs"]
mod simplify_session_tests;
mod mesh_frame;
pub use mesh_frame::{MeshCoordinateSpace, MeshFrame};
pub mod stream_meta;
mod unit_routers;
pub use unit_routers::{with_project_routers, UnitRouters};
mod project_readers;
pub use project_readers::{alignment_axis, extract_profiles, extract_profiles_with_diagnostics, sample_alignment_axes};
pub mod style;
mod symbolic;
mod types;
/// Native warm-load cache of complete results; off unless a caller opts in.
#[cfg(all(feature = "native-result-cache", not(target_arch = "wasm32")))]
pub mod result_cache;
mod result_fingerprint;
pub use result_fingerprint::result_fingerprint;

pub use geometry_export::{
    build_geometry_data_export, build_colored_geometry_data_export, ColoredGeometryDataExport,
    ExportedElement, GeometryDataExport,
};
pub use analytic_export::{check_swept_disk, extract_analytic_quantity_sources,
    AnalyticQuantitySources, extract_swept_disk_definitions,
    extract_swept_disk_descriptions, extract_swept_disk_views,
    extract_extrusion_definitions,
    extrusion_nominal_quantities, DirectrixMetrics,
    DirectrixSegmentMetrics, ExtrusionNominalQuantities, SweptDiskCheckError,
    SweptDiskCheckFinding, SweptDiskCheckOptions, SweptDiskCheckReport,
    SweptDiskDefinition, SweptDiskDefinitions, SweptDiskDescriptions,
    SweptDiskFindingCode, SweptDiskInstance, SweptDiskNominalQuantities,
    SweptDiskOccurrence, SweptDiskSourceContext, SweptDiskSourceKey,
    AnalyticSourceContext, AnalyticSourceKey, ExtrusionDefinition,
    ExtrusionDefinitions, ExtrusionInstance};
pub use georeferencing::{
    extract_georeferencing, extract_georeferencing_with_index, extract_georeferencing_with_units, Georeferencing, GeoreferencingUnits,
};
pub use pipeline_diagnostics::{
    PipelineDiagnostics, PipelineDiagnosticsReport, PipelinePhaseTimings, PIPELINE_DIAGNOSTICS_SCHEMA_VERSION,
};
/// Re-exported so the server can name the quality level without a direct
/// `ifc-lite-geometry` dependency edge for one enum.
pub use ifc_lite_geometry::TessellationQuality;
/// The don't-bake occurrence grouping, template selection and occurrence → flat
/// `MeshData` recovery, shared with the browser batch
/// (`rust/wasm-bindings/src/api/gpu_meshes/instancing.rs`) so each has one home
/// rather than two clones. See their doc comments.
pub use processor::instancing::{
    group_occurrences_by_rep, index_templates_by_rep, recover_occurrences_flat,
};
#[doc(hidden)] // shared with the browser batch
pub use processor::instancing::JoinedShapes;
#[allow(deprecated)] // the deprecated delegates stay exported until the next major
pub use processor::{
    convert_mesh_to_site_local, detect_schema_version, is_quick_spatial_type_ci, native_to_baked,
    process, Batching, BuildingStorey, Features, FrameEvent, ModelStructure, OnBatch,
    ProcessingRequest, ProcessingSink,
    process_geometry,
    process_geometry_filtered,
    process_geometry_filtered_with_quality, process_geometry_filtered_with_quality_and_ids,
    process_geometry_with_index,
    process_geometry_streaming, process_geometry_streaming_filtered,
    process_geometry_streaming_filtered_with_baked_basis,
    process_geometry_streaming_filtered_with_options, process_geometry_streaming_with_options,
    process_geometry_streaming_with_options_and_bootstrap,
    OpeningFilterMode, ProcessingResult, StreamingOptions,
};
pub use simplify_session::{simplify_element, SimplifiedElement, SimplifyRecordInput, SimplifySkip};
pub use style::{default_color_for_type, Rgba, TRANSPARENCY_ALPHA_THRESHOLD};
pub use symbolic::{
    extract_symbolic_data, extract_symbolic_data_with_provenance,
    extract_symbolic_data_with_provenance_in_frame, SymbolicDataWithProvenance, SymbolicCircle, SymbolicData, SymbolicFillArea, SymbolicFillStyle, SymbolicGridAxis,
    SymbolicPolyline, SymbolicText, SymbolicTruncation, SymbolicTruncationReason,
};
// `MeshTextureData` is the type of `MeshData::texture`, a public field: without
// this re-export no consumer outside the crate can name it, so a textured
// `MeshData` can be read but never constructed or matched.
pub use types::mesh::{InstanceRecord, MeshData, MeshTextureData, RawInstanceOccurrence};
pub use types::presentation::{
    MeshPresentationProvenance, NormalProvenance, PaletteAbsence, PaletteBinding, TextureBinding,
    UvAuthority,
};
pub use types::response::{
    CoordinateInfo, ModelMetadata, ParseResponse, ProcessingStats, ProjectUnitsMeta,
    QuickMetadataBootstrap, QuickMetadataEntitySummary, QuickMetadataPrunedEdge,
    QuickMetadataPrunedEdgeKind, QuickMetadataSpatialNode,
};

#[cfg(feature = "parity-test-support")]
#[doc(hidden)]
pub mod parity_test_support;
