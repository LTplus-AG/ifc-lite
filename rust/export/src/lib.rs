// SPDX-License-Identifier: MPL-2.0
//! Domain-format exporters for ifc-lite.
//!
//! Phase 1: **HBJSON** (Honeybee energy-model) room export — the analytic, watertight
//! IFC→Ladybug bridge. Apertures/doors/shades and a glTF migration follow.
//!
//! This is the Rust source of truth; CLI / SDK / wasm become thin callers (mirroring how
//! geometry already flows through `ifc-lite-wasm`).

#[cfg(test)]
#[macro_use]
mod test_support;

mod adjacency;
// CityJSON 2.0 writer: compiled only with the default-on `cityjson` feature
// (the module gates itself with an inner `#![cfg]`), which the default engine
// wasm, built without default features, does not enable.
mod cityjson;
mod collada;
mod collada_document;
mod collada_fmt;
mod color_space;
mod constructions;
// The EPSG resolver: CityJSON and the GeoParquet footprints only. The
// LandXML terrain export (in the default engine) keeps its own Name-only
// `epsgCode` rule, which its LandXML -> IFC round trip depends on (#7604).
#[cfg(feature = "cityjson")]
mod crs_epsg;
mod csv;
/// The single CSV cell escaper for this crate — RFC 4180 quoting plus the
/// CWE-1236 formula-injection guard, pinned to the TypeScript half by
/// `tests/csv_cell_parity.rs`.
pub mod csv_cell;
mod dfjson;
mod error;
mod file_schema;
mod frame;
mod section_clip;
pub use section_clip::{plan_section_export, SectionExportPlane, SectionExportPlan, SectionExportElement, SectionExportPart};
#[cfg(test)]
mod frame_fixtures;
mod generated;
mod geom;
mod gltf;
mod hbjson;
mod ident;
mod ifc5;
mod ifc5_properties;
mod json;
mod jsonld;
mod kmz;
mod landxml_terrain;
mod merged;
mod material_key;
mod mesh_input;
mod model;
mod quantity_analysis;
mod quantity_analysis_derived;
mod obj;
pub mod plan;
mod relationships;
mod rebar_attributes;
/// IFC → Rhino `.3dm` scene (see `docs/architecture/rhino-3dm-export.md`).
pub mod rhino;
mod rebar_schedule;
mod openings;
#[cfg(feature = "parquet-bos")]
mod parquet_bos;
mod rooms;
mod relation_set_split;
mod relation_settlement;
pub mod rooted_type;
mod scene_input;
mod schema_attr_maps;
mod schema_convert;
mod schema_legacy_losses;
mod schema_type_maps;
mod schema_structural;
mod schema_structural_diagnostics;
mod schema_structural_axes;
mod schema_structural_axis_carriers;
mod schema_structural_values;
mod schema_port_links;
mod schema_structural_carriers;
mod schema_structural_links;
mod schema_document_links;
mod schema_georef_psets;
mod schema_georef_records;
mod schema_project_time_unit;
mod schema_value_forms;
mod schema_port_nesting;
mod schema_material_referent;
mod schema_space_boundary;
mod schema_structural_varying;
mod schema_structural_varying_constant;
mod schema_mep;
mod schema_indexed_curves;
mod schema_detect;
mod schema_ifc2x3_body;
mod schema_ifc2x3_placements;
mod schema_ifc2x3_records;
mod schema_ifc2x3_slots;
mod schema_enum;
mod schema_conversion_sources;
mod schema_ifc4_slots;
mod schema_ifc4x3_upgrade;
mod schema_tessellation;
mod schema_tessellation_omit;
mod schema_tessellation_plan;
mod schema_tessellation_read;
mod schema_owner_history;
mod schema_grid_frames;
mod schema_plan;
mod schema_renames;
mod schema_retyped;
mod schema_userdefined;
mod schema_userdefined_label;
mod schema_style_flatten;
mod schema_quantity_number;
mod schema_unrepresented;
mod schema_typed_properties;
mod schema_unrooted_upgrade;
mod shades;
pub mod source_header;
mod step;
mod step_api;
mod step_cow;
mod step_header;
mod step_ids;
mod step_index;
mod step_json;
mod step_log;
mod step_record_frame;
mod step_reference_list;
mod step_slot;
mod step_text;
mod step_map_transform;
pub use step_map_transform::{plan_map_conversion_normalization, MapConversionEntityPatch, MapConversionNormalizationPlan};
mod usd;
mod visibility;
mod xml_text;

/// The STEP string-literal escaper; `escape`'s docs say why it is public.
pub use step_text::escape as escape_step_string;

#[cfg(feature = "cityjson")]
pub use cityjson::{try_export_cityjson, CityJsonExport, CityJsonOptions, CityJsonRefusal};
pub use collada::try_export_collada_from_meshes;
pub use csv::{export_csv, CsvMode, CsvOptions};
pub use dfjson::DfjsonStats;
pub use error::ExportError;
pub use gltf::{
    export_gltf_streaming, export_gltf_streaming_with_index,
    project_glb_size, project_glb_size_with_index, try_export_glb, try_export_glb_from_meshes,
    try_export_glb_from_meshes_with_finishes,
    try_export_glb_streaming_bounded, try_export_glb_streaming_bounded_with_index,
    try_export_glb_with_stats, try_export_glb_with_stats_with_index, GlbSizeProjection,
    GltfBuffer, GltfOptions, GltfStats,
};
pub use hbjson::Model;
// Re-exported so a caller can `build_entity_index` once and share it across the
// geometry (`try_export_glb_with_stats_with_index`) and attribute
// (`stream_export_model_with_index`) passes.
//
// `entity_count` is the cheap `O(scan)`, `O(1)`-memory entity tally (issue
// #1517): a downstream DoS guard can reject a file with a pathological entity
// count WITHOUT forcing the full index (`build_entity_index(..).len()` would
// allocate ~20 B/entity — undoing the bounded-memory work).
pub use ifc_lite_core::{build_entity_index, entity_count, EntityIndex};
// The attribute model, re-exported so a consumer of the row callback can name
// the types it is handed, and `IfcType` so it can tell what it was handed.
pub use ifc_lite_core::{AttributeValue, DecodedEntity, IfcType};
// Re-exported alongside the model so a consumer of `EntityRow` attribute values
// can interpret them: those values are in the file's own units, unlike the
// geometry exporters' output, which is normalised to metres.
pub use ifc_lite_processing::prepass::UnitScales;
// Named so a caller can pick a `GltfOptions::tessellation_quality`.
pub use ifc_lite_processing::TessellationQuality;
pub use ifc5::{export_ifc5, Ifc5Options};
// Spatial and type relationships, which `EntityRow` cannot carry because IFC
// models them as separate entities that are not products.
pub use relationships::{relationships, Relationships};
mod rebar_preflight;
mod rebar_fabrication;
pub use rebar_fabrication::{RebarFabricationCheck, RebarFabricationCheckStatus,
    RebarFabricationPolicy, RebarFabricationPolicyError, RebarFabricationReport,
    RebarScheduleFabricationError};
pub use rebar_preflight::{RebarPreflightComparison, RebarPreflightError, RebarPreflightLimits,
    RebarPreflightReport, RebarSchedulePreflightError};
pub use rebar_schedule::{build_rebar_schedule, build_rebar_schedule_with_preflight,
    build_rebar_schedule_with_fabrication_precheck, AuthoredRebarAttribute, AuthoredRebarValue,
    RebarSchedule, RebarScheduleRow, RebarSource, RebarSweep};
pub use json::{export_json, JsonOptions};
pub use landxml_terrain::{
    try_export_landxml_terrain, LandXmlLinearUnit, LandXmlTerrainExport, LandXmlTerrainOptions,
    LandXmlTerrainRefusal, LandXmlTerrainSurface,
};
pub use jsonld::{export_jsonld, export_jsonld_with_filter, JsonLdOptions};
pub use kmz::{
    ifc_angle_to_kml_heading, try_export_kmz_collada_from_meshes, AltitudeMode, KmzOptions,
};
pub use merged::{
    deterministic_global_id, export_merged, export_merged_models, export_merged_models_to_writer, export_merged_with_stats, try_export_merged,
    leading_rooted_global_id, ContainerMergeStrategy, MergedModel, MergedOptions, MergedStats,
    StoreyMergeStrategy, UnitReconciliation,
};
pub use model::{
    build_export_model, build_export_model_with_options, stream_export_model,
    stream_export_model_with_index, stream_export_model_with_inherited,
    stream_export_model_with_options, EntityRow, ExportModel, Inherited, ModelOptions, Placement,
    PropValue, PropertySet, QuantitySet, QuantityValue, ValueKind,
};
pub use quantity_analysis_derived::{analyze_quantities, DerivedQuantity,
    ProductQuantityAnalysis, QuantityAnalysis, QuantitySourceOccurrence};
pub use quantity_analysis::{analyze_authored_quantities, AuthoredQuantity,
    AuthoredQuantityAnalysis, ProductQuantities, QuantityConflict, QuantityUnit};
pub use obj::{export_obj, export_obj_with_stats, ObjOptions, ObjStats};
#[cfg(feature = "parquet-bos")]
pub use parquet_bos::{export_bos, export_bos_with_footprints, export_geoparquet, GeoParquetExport, ParquetBosOptions};
pub use step::{
    export_step, export_step_to_writer, export_step_with_stats, export_step_with_diagnostics,
    export_step_to_writer_with_diagnostics, AttrMutation, CopyOnWriteMutation,
    PropMutation, StepOptions, StepStats,
};
pub use step_json::{export_step_json, export_step_json_with_warnings};
pub use step_log::{
    export_merged_models_with_logs, export_step_with_log, export_step_with_log_to_writer, GeorefMutations, LogExportStats, LogMutation,
    LogNewEntity, MutationKind, MutationLog, StepCounters,
};
pub use usd::{export_usd, UsdOptions};
pub use rhino::{build_rhino_scene, RhinoScene, RhinoSceneOptions};

use ifc_lite_processing::extract_profiles;

/// The Model `identifier` for `name` (the Ladybug grammar, see [`ident`]); the
/// unrestricted `display_name` keeps `name` itself.
fn model_identifier(name: &str) -> String {
    ident::ladybug_identifier(name, "model")
}

/// What a Model's `display_name` carries: the caller's own name, or the identifier
/// when there is none.
fn model_display_name(name: &str, identifier: &str) -> String {
    if name.is_empty() { identifier.to_string() } else { name.to_string() }
}

/// Options for HBJSON export.
pub struct HbjsonOptions {
    /// Model display name. The identifier is derived from it (ASCII
    /// `[.A-Za-z0-9_-]`, at most 100 characters; see `ident`).
    pub name: String,
    /// Geometry tolerance in metres (Honeybee default 0.01).
    pub tolerance: f64,
}

impl Default for HbjsonOptions {
    fn default() -> Self {
        Self { name: "ifc_lite_model".to_string(), tolerance: 0.01 }
    }
}

/// Coverage stats for an HBJSON export.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HbjsonStats {
    /// `IfcSpace` profiles seen in the model: one per extruded item, so a space
    /// modelled as two items counts twice. `spaces == rooms + skipped`.
    pub spaces: usize,
    /// Rooms emitted (watertight prisms), one per space piece.
    pub rooms: usize,
    /// Spaces skipped as degenerate (malformed footprint / holes / non-extrusion — P5).
    pub skipped: usize,
    /// Windows placed as Apertures on exterior wall faces.
    pub apertures: usize,
    /// Doors placed on exterior wall faces.
    pub doors: usize,
    /// Railing / context shade meshes emitted.
    pub shades: usize,
    /// Opaque constructions derived from the IFC material layer sets.
    pub constructions: usize,
    /// Interior faces paired as `Surface` adjacencies (2 per shared wall).
    pub interior_adjacencies: usize,
}

/// Export the `IfcSpace` volumes in `content` (raw IFC/STEP bytes) as an HBJSON string.
///
/// Rooms are built analytically from extruded-area profiles (watertight by construction);
/// faces are typed Floor / RoofCeiling / Wall with outward normals. Returns a Honeybee-valid
/// `Model` JSON ready to load via `honeybee.model.Model.from_hbjson`.
pub fn export_hbjson(content: &[u8], opts: &HbjsonOptions) -> String {
    export_hbjson_with_stats(content, opts).0
}

/// Like [`export_hbjson`] but also returns coverage stats (so callers can report how many
/// spaces were skipped instead of silently truncating).
pub fn export_hbjson_with_stats(content: &[u8], opts: &HbjsonOptions) -> (String, HbjsonStats) {
    let profiles = extract_profiles(content, 0);
    let spaces = profiles.iter().filter(|p| p.ifc_type == "IfcSpace").count();
    let (mut rooms, origin, skipped) = rooms::build_rooms(&profiles, opts.tolerance);
    openings::attach_openings(&profiles, &mut rooms, origin);
    // Pair shared interior walls as Surface adjacencies (drops their exterior openings).
    let interior_adjacencies = adjacency::solve_adjacency(&mut rooms);
    let shade_meshes = shades::build_shades(&profiles, origin);

    // Assign representative opaque constructions (from the IFC material layer sets) by face type.
    let cons = constructions::build_constructions(content, &profiles);
    for room in &mut rooms {
        for f in &mut room.faces {
            let id = match f.face_type {
                "Wall" => cons.wall.clone(),
                "Floor" => cons.floor.clone(),
                "RoofCeiling" => cons.roof.clone(),
                _ => None,
            };
            if let Some(id) = id {
                f.set_construction(id);
            }
        }
    }

    let apertures = rooms.iter().flat_map(|r| &r.faces).map(|f| f.apertures.len()).sum();
    let doors = rooms.iter().flat_map(|r| &r.faces).map(|f| f.doors.len()).sum();
    let shades = shade_meshes.len();
    let n_constructions = cons.energy.as_ref().map_or(0, |e| e.constructions.len());
    let stats = HbjsonStats { spaces, rooms: rooms.len(), skipped, apertures, doors, shades, constructions: n_constructions, interior_adjacencies };

    let identifier = model_identifier(&opts.name);
    let mut model = Model::new(&identifier, rooms, shade_meshes, cons.energy, opts.tolerance);
    model.display_name = model_display_name(&opts.name, &identifier);
    let json = serde_json::to_string(&model).expect("HBJSON model serializes");
    (json, stats)
}

/// Options for DFJSON (Dragonfly) export.
pub struct DfjsonOptions {
    /// Model display name. The identifier is derived from it (ASCII
    /// `[.A-Za-z0-9_-]`, at most 100 characters; see `ident`).
    pub name: String,
    /// Geometry tolerance in metres (Ladybug Tools default 0.01).
    pub tolerance: f64,
}

impl Default for DfjsonOptions {
    fn default() -> Self {
        Self { name: "ifc_lite_model".to_string(), tolerance: 0.01 }
    }
}

/// Export the `IfcSpace` volumes in `content` (raw IFC/STEP bytes) as a Dragonfly DFJSON
/// string. Each space becomes an extruded `Room2D` (floor polygon + heights) grouped into
/// stories — the simpler Ladybug target for mostly-vertical-wall models.
pub fn export_dfjson(content: &[u8], opts: &DfjsonOptions) -> String {
    export_dfjson_with_stats(content, opts).0
}

/// Like [`export_dfjson`] but also returns coverage stats.
pub fn export_dfjson_with_stats(content: &[u8], opts: &DfjsonOptions) -> (String, DfjsonStats) {
    let profiles = extract_profiles(content, 0);
    // Read the file's own IfcBuilding / IfcBuildingStorey containment so stories are the
    // model's storeys rather than an elevation guess at them (#1911). An empty index
    // (no spatial structure declared) falls back to the elevation heuristic inside
    // `build_model`.
    let spatial = dfjson::spatial_index(content);
    let identifier = model_identifier(&opts.name);
    let (mut model, stats) = dfjson::build_model(&identifier, &profiles, opts.tolerance, Some(&spatial));
    model.display_name = model_display_name(&opts.name, &identifier);
    let json = serde_json::to_string(&model).expect("DFJSON model serializes");
    (json, stats)
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
