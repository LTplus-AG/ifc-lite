// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shared IFC processing pipeline and types.
//!
//! This crate extracts the core processing logic so it can be used by both
//! the HTTP server and the native FFI library.
//!
//! # One pass, everything it already reads
//!
//! [`process`] meshes the model and reads what it needs on the way: the
//! storeys and material associations ([`Features::model_structure`], on
//! [`ProcessingSink::on_model_structure`]), the georeferencing
//! ([`ModelMetadata::georeferencing`]) and the frame the meshes are in. Grids
//! and annotations are a walk of their own,
//! [`extract_symbolic_data_with_provenance_in_frame`], handed that frame.
//! [`unwrap_ifczip`] turns an `.ifcZIP` into the bytes every one of these
//! calls takes and passes plain STEP through.
//!
//! ```
//! use ifc_lite_processing::{
//!     extract_symbolic_data_with_provenance_in_frame, process, unwrap_ifczip, Features,
//!     ModelStructure, ProcessingRequest, ProcessingSink, IFCZIP_MAX_MODEL_BYTES,
//! };
//!
//! /// Keeps the storeys and materials the pass reports.
//! #[derive(Default)]
//! struct Structure(Option<ModelStructure>);
//!
//! impl ProcessingSink for Structure {
//!     fn on_model_structure(&mut self, structure: ModelStructure) {
//!         self.0 = Some(structure);
//!     }
//! }
//!
//! fn main() -> Result<(), Box<dyn std::error::Error>> {
//!     let path = "tests/fixtures/model_structure_mm.ifc"; // or an .ifcZIP
//!     let raw = std::fs::read(path)?;
//!     // `.ifc` passes through; an `.ifcZIP` yields its one model entry.
//!     let bytes = unwrap_ifczip(&raw, IFCZIP_MAX_MODEL_BYTES)?;
//!
//!     let request = ProcessingRequest::full_pass()
//!         .features(Features::default().model_structure(true));
//!     let mut sink = Structure::default();
//!     let result = process(&bytes, &request, &mut sink);
//!     let structure = sink.0.expect("Features::model_structure is on");
//!
//!     // Metres throughout. `elevation` is the authored attribute, `placement_z`
//!     // the resolved placement, in the frame of `result.site_transform`.
//!     for storey in &structure.storeys {
//!         println!("{:?}: elevation {:?}, placement Z {:?}", storey.name, storey.elevation, storey.placement_z);
//! }
//! # assert_eq!(structure.storeys[1].elevation, Some(3.0));
//! # assert_eq!(structure.storeys[1].placement_z, Some(4.5));
//!
//! // One row per element per layer, the rows `data_model::DataModel::materials` holds.
//! for layer in structure.materials.iter().filter(|row| row.kind == "IfcMaterialLayerSet") {
//!     println!(
//!         "#{} {:?} layer {}: {} {:?} m",
//!         layer.element_id, layer.set_name, layer.layer_index, layer.material_name, layer.thickness
//!     );
//! }
//! # assert_eq!(structure.materials[0].thickness, Some(0.24));
//!
//! if let Some(georef) = &result.metadata.georeferencing {
//!     println!("{:?}: E {} N {}", georef.crs_name, georef.eastings, georef.northings);
//! }
//! # assert_eq!(result.metadata.georeferencing.as_ref().and_then(|g| g.crs_name.as_deref()), Some("EPSG:2056"));
//!
//! let symbolic = extract_symbolic_data_with_provenance_in_frame(&bytes, result.frame)?;
//! for axis in &symbolic.data().grid_axes {
//!     println!("grid {} {:?}", axis.tag, axis.endpoints);
//! }
//! # assert_eq!(symbolic.data().grid_axes.len(), 2);
//! Ok(())
//! }
//! ```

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
    scan_shard_result, ShardScan, scan_shard_with_diagnostics,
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
pub mod pipeline_diagnostics;
pub mod prepass;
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
    extract_georeferencing, extract_georeferencing_with_index, Georeferencing,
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
    extract_symbolic_data_with_provenance_in_frame, SymbolicDataWithProvenance, SymbolicCircle, SymbolicData, SymbolicFillArea, SymbolicGridAxis,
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
    CoordinateInfo, ModelMetadata, ParseResponse, ProcessingStats,
    QuickMetadataBootstrap, QuickMetadataEntitySummary, QuickMetadataPrunedEdge,
    QuickMetadataPrunedEdgeKind, QuickMetadataSpatialNode,
};

#[cfg(feature = "parity-test-support")]
#[doc(hidden)]
pub mod parity_test_support;
