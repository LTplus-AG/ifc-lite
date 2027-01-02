// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! # IFC-Lite Core Parser
//!
//! High-performance STEP/IFC parser built with [nom](https://docs.rs/nom).
//! Provides zero-copy tokenization and fast entity scanning for IFC files.
//!
//! ## Overview
//!
//! This crate provides the core parsing functionality for IFC-Lite:
//!
//! - **STEP Tokenization**: Zero-copy parsing of STEP file format
//! - **Entity Scanning**: SIMD-accelerated entity discovery using [memchr](https://docs.rs/memchr)
//! - **Lazy Decoding**: On-demand attribute parsing for memory efficiency
//! - **Streaming Parser**: Event-based parsing for large files
//!
//! ## Quick Start
//!
//! ```rust,ignore
//! use ifc_lite_core::{EntityScanner, parse_entity, IfcType};
//!
//! // Scan for entities
//! let content = br#"#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);"#;
//! let mut scanner = EntityScanner::new(content);
//!
//! while let Some((id, type_name, start, end)) = scanner.next_entity() {
//!     println!("Found entity #{}: {}", id, type_name);
//! }
//!
//! // Parse individual entity
//! let input = b"#123=IFCWALL('guid',$,$,$,$,$,$,$);";
//! let (id, ifc_type, attrs) = parse_entity(input).unwrap();
//! assert_eq!(ifc_type, IfcType::IfcWall);
//! ```
//!
//! ## Streaming Parser
//!
//! For large files, use the streaming parser to process entities in batches:
//!
//! ```rust,ignore
//! use futures_util::StreamExt; // requires the `futures-util` crate
//! use ifc_lite_core::{parse_stream, ParseEvent, StreamConfig};
//!
//! # async fn run(content: &[u8]) {
//! let config = StreamConfig::default();
//! let mut stream = parse_stream(content, config);
//! while let Some(event) = stream.next().await {
//!     match event {
//!         ParseEvent::EntityScanned { id, ifc_type, .. } => {
//!             println!("Entity #{}: {:?}", id, ifc_type);
//!         }
//!         ParseEvent::Progress { percent, .. } => {
//!             println!("Progress: {:.1}%", percent);
//!         }
//!         _ => {}
//!     }
//! }
//! # }
//! ```
//!
//! ## Performance
//!
//! - **Tokenization**: ~1,259 MB/s throughput
//! - **Entity scanning**: ~650 MB/s with SIMD acceleration
//! - **Number parsing**: one shared reader ([`read_step_number`]) over `fast-float2`

pub mod attribute_slot;
pub mod columnar_index;
pub mod compatibility;
pub mod decoder;
pub mod dense_index;
mod entity_index_store;
pub mod error;
pub mod execution_owner;
pub mod express_id;
pub mod fast_parse;
pub mod fmt_num;
pub mod generated;
pub mod guid;
pub mod hash;
pub mod georef;
pub mod limits;
pub mod model_bounds;
pub mod parser;
pub mod project_locator;
pub mod project_units;
#[cfg(not(target_arch = "wasm32"))]
pub mod rank_index;
pub mod schema_family;
pub mod schema_gen;
pub mod typed_value;
pub(crate) mod schema_helpers;
pub mod step_encoding;
pub mod slot;
pub mod streaming;
pub mod unit_labels;
pub mod units;

#[cfg(test)]
#[path = "schema_registry_tests.rs"]
mod schema_registry_tests;

pub use attribute_slot::{AttrKind, AttrSlot};
pub use columnar_index::{ColumnLengthMismatch, ColumnarEntityIndex, SpanBeyondU32};
pub use compatibility::{is_exporter_stratum_alias, EXPORTER_STRATUM_ALIASES};
pub use decoder::{build_entity_index, EntityDecoder, EntityIndex, GridAxisIndex, ReadFailures};
pub use dense_index::DenseEntityIndex;
pub use error::{Error, RecordWidthLimit, Result};
pub use fast_parse::{
    extract_coordinate_list_from_entity, extract_coordinate_list_from_entity_f64,
    extract_face_indices_from_entity, parse_coordinates_direct,
    parse_indices_direct, process_triangulated_faceset_direct, should_use_fast_path, FastMeshData,
    INVALID_INDEX,
};
pub use generated::{
    attribute_names_for_schema, entity_info_for_schema, is_subtype_of_for_schema, IfcType,
    SchemaEntityInfo, SchemaVersion, UnknownIfcType, IFC_TYPES,
};
pub use georef::{
    model_true_north, site_ref_location, unit_xy, CoordinateOperationKind, GeoRefExtractor, GeoRefSource,
    GeoReference, GeoReferenceDetails, SiteRefLocation,
};
pub use limits::{RtcVerdict, MAX_CONTEXT_DEPTH, MAX_MAPPED_ITEM_DEPTH, MAX_PLACEMENT_DEPTH};
pub use model_bounds::{scan_model_bounds, scan_placement_bounds, ModelBounds};
pub use parser::{
    declared_schema_bounded, emit_report, entity_count, find_keyword, hold_reports, keyword_ends_with, keyword_eq, keyword_starts_with,
    nth_attribute_is_present, oversized_id_report, parse_entity, parse_step_real, read_step_number, report_malformed_records,
    report_oversized_ids, report_scan_diagnostics, scan_report_events, set_report_sink, skip_step_comment,
    EntityScanner, StepListItems, StepNumber, Token,
};
pub use project_locator::{find_project_id, find_project_ids};
pub use project_units::{
    measure::{measure_unit, MeasureUnit},
    project_unit_declaration, resolve_unit_by_ref, resolve_unit_wire, ProjectUnits, ResolvedUnit,
    UnitScales, UnitWire,
};
#[cfg(not(target_arch = "wasm32"))]
pub use rank_index::RankEntityIndex;
pub use schema_family::SchemaFamily;
pub use schema_gen::{AttributeValue, DecodedEntity, GeometryCategory, IfcSchema, ProfileCategory};
pub use typed_value::Logical;
pub use schema_helpers::{
    geometry_flags_by_name, is_geometry_job, has_geometry_by_name, is_representationless_spatial_container_by_name,
    ifc_type_from_keyword, ifc_type_from_record, is_simple_geometry_type, type_product_ifc_type,
};
pub use step_encoding::{decode_ifc_string, decode_step_binary, optional_text};
pub use streaming::{parse_stream, ParseEvent, StreamConfig};
pub use unit_labels::{
    infer_map_unit_scale, is_us_survey_foot_key, is_us_survey_foot_tokens, si_prefix, survey_length_unit, SiPrefix, SI_PREFIXES,
    US_SURVEY_FOOT_M,
};
pub use units::{
    extract_length_unit_scale, extract_plane_angle_to_radians, get_si_prefix_multiplier,
    resolve_length_unit, LengthUnit,
    try_extract_length_unit_scale, try_extract_plane_angle_to_radians,
};

/// Fixed resource terminal signals shared by scoped execution owners.
pub mod resource_stop;

mod source_index;
pub mod source_bundle;
pub use source_bundle::SourceBundle;
pub mod sparse_source;
pub use sparse_source::{build_sparse_preamble, SparseIndex, SparseSource, SparseStats};

pub use decoder::source_caches::{SourceCache, TrustedDecoderInputs};

