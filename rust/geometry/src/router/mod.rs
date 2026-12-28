// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Geometry routing: [`RouterConfig`], caches and processor selection.
//!
//! Walks, controllers and frames: `docs/architecture/geometry-pipeline.md`.

pub(crate) mod annotation;
mod annotation_polygon;
mod annotation_style;
mod caching;
mod brep_signatures;
mod config;
mod content_hash;
pub(crate) mod diagnostics;
mod diagnostics_recording;
mod diagnostics_checked;
pub(crate) mod frame_parts;
pub(crate) mod instancing;
pub(crate) mod item_cache_program;
mod item_dedup_cache;
pub(crate) mod layers;
mod mapped_cache_ownership;
pub(crate) mod mapped_item;
mod mapped_source_class;
pub(crate) mod processing;
mod processor;
mod product_admission;
mod rtc_offset;
pub(crate) mod structural;
pub(crate) mod textured;
mod topology_bounds;
mod unit_admission;
pub(crate) mod transforms;
pub(crate) mod voids;
pub use crate::representation::meshed_representations;
pub(super) use crate::representation::{effective_element_rep_type, effective_rep_type, is_body_representation};
pub use brep_signatures::SharedBrepSignatureCache;
pub use config::RouterConfig;
pub use content_hash::FACETED_BREP_DEDUP_FACE_LIMIT;
pub(crate) use diagnostics::ClassificationKind;
pub use diagnostics::{
    aggregate_diagnostics, count_attributed_products, format_unsupported_breakdown, ClassificationStats,
    BudgetRefusal, ClassificationSummary, GeometryDiagnostics, HostOpeningDiagnostic, ItemFailureCounts, ItemFailures, OpeningDiagnostic, ProductFailures, OpeningKindDiag, ReasonCount,
    HostBbox, RectFastSummary, WorstHost, GEOMETRY_DIAGNOSTICS_SCHEMA_VERSION, UNATTRIBUTED_PRODUCT_ID,
};
pub use item_dedup_cache::{ItemDedupCache, ItemDedupCacheState};
pub use mapped_cache_ownership::AccountedMappedItemCache;
pub use processor::GeometryProcessor;
pub use transforms::local_frame_set_enabled_override;
pub use voids::{take_bool2d_stats, take_prism_defers, take_prism_stats, RectParam};
pub use mapped_source_class::MappedSourceClass;

#[cfg(test)]
mod tests;

use crate::material_layer_index::MaterialLayerIndex;
use diagnostics_checked::CsgScopeState;
mod processor_registry;
mod construction;
mod dedup;
mod setup;
mod registration;
pub(crate) use processor_registry::{builtin_family, builtin_processor, ProcessorOrigin};
pub use processor_registry::ConstructionFamily;
use processor_registry::ProcessorRegistry;
use crate::{BoolFailure, Mesh, Result};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::Matrix4;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::sync::{Arc, Mutex};

/// Test/env override for [`GeometryRouter::build_dedup_extra_enabled`]:
/// -1 = env default, 0 = forced off, 1 = forced on.
static DEDUP_EXTRA_OVERRIDE: std::sync::atomic::AtomicI8 = std::sync::atomic::AtomicI8::new(-1);

/// Shared `IfcMappedItem` source cache: maps an `IfcRepresentationMap` express id
/// to its SOURCE-coordinate (pre-`MappingTarget`, pre-placement, colour-free) item
/// mesh. Build ONE per loaded model with
/// [`GeometryRouter::new_mapped_item_cache`] and inject it into every per-element /
/// per-batch router via [`GeometryRouter::enable_shared_mapped_item_cache`], so a
/// source shared by many owning elements is meshed ONCE model-wide instead of once
/// per element (a fresh router is built per element, so the per-router RefCell
/// `mapped_item_cache` only dedups WITHIN one element — #1623). The value is the
/// same source-coords mesh the RefCell would store; the per-occurrence
/// `MappingTarget` transform + `instance_meta` are applied by the caller AFTER the
/// lookup, so a cross-router cache hit is byte-identical to a fresh build.
///
/// `Arc<Mutex<_>>` so ONE cache outlives any single router (mirrors
/// [`ItemDedupCache`]). The key is the source express id, stable per model; all
/// routers in one pass share the same `unit_scale` / `tessellation_quality` / RTC
/// (baked into the source mesh), so keying by id alone is sufficient within a pass
/// — the wasm session drops this cache on a content swap AND on a
/// `setTessellationQuality` change (which invalidates source-coord tessellation),
/// exactly as the router's own `set_tessellation_quality` clears the RefCell.
/// Projects of one file can differ in units: such a file needs one cache per unit
/// class ([`MappedSourceClass`]).
pub type SharedMappedItemCache = Arc<Mutex<FxHashMap<u32, Arc<Mesh>>>>;

/// #1623 Phase 2 "don't-bake" instancing plan: `IfcRepresentationMap` express id ⇒
/// `(occurrence_count, template_item_id)`, where `template_item_id` is the SMALLEST
/// `IfcMappedItem` express id referencing that source (a deterministic, race-free
/// choice of which occurrence materializes its geometry as the shared template).
/// Only sources with `occurrence_count >= 2` appear. Built ONCE from the file scan
/// and injected into every per-element / per-batch router via
/// [`GeometryRouter::enable_output_instancing`]. When a mapped item's source is in
/// this plan AND the occurrence is a single-solid ordinary product, the
/// NON-template occurrences skip the per-occurrence vertex bake and emit an
/// instance-only placeholder (empty geometry carrying [`crate::mesh::InstanceMeta`])
/// instead of a full materialized mesh — the ~29s / 43M-vertex materialize this
/// phase kills. `None` ⇒ every occurrence materializes (historical flat output,
/// byte-identical); exporters and the determinism harness never arm it.
pub type MappedInstancePlan = Arc<FxHashMap<u32, (u32, u32)>>;

/// Geometry router - routes entities to processors
pub struct GeometryRouter {
    schema: &'static IfcSchema,
    processors: ProcessorRegistry,
    /// Cache for IfcRepresentationMap source geometry (MappedItem instancing)
    /// Key: RepresentationMap entity ID, Value: Processed mesh.
    ///
    /// Per-router FALLBACK used when no [`SharedMappedItemCache`] is injected
    /// (native single-shot / non-streaming callers, tests). A fresh router is
    /// built per element, so this only dedups mapped sources WITHIN one element;
    /// the shared cache below promotes reuse to model-wide (#1623).
    mapped_item_cache: RefCell<FxHashMap<u32, Arc<Mesh>>>,
    /// The seeded plane angle `mapped_item_cache` was filled under, as bits.
    mapped_item_angle: std::cell::Cell<Option<u64>>,
    /// Set by [`GeometryRouter::enable_mapped_source_class`].
    mapped_source_class: Option<MappedSourceClass>,
    /// SHARED `IfcMappedItem` source cache (#1623). When present, takes precedence
    /// over the per-router `mapped_item_cache` so a source shared by many owning
    /// elements is meshed ONCE model-wide (the per-router RefCell above resets per
    /// element). Keyed by `IfcRepresentationMap` id ⇒ SOURCE-coords mesh; the
    /// per-occurrence `MappingTarget` transform + `instance_meta` are applied AFTER
    /// the lookup, so a cross-router hit is byte-identical to a fresh build. The
    /// lock is held only for a map get/clone (hit) or insert (miss) — the source
    /// meshing (which nests faceted-brep's rayon `par_iter`) runs OUTSIDE the
    /// lock, so it is never held across a nested join (#1587). `None` ⇒ fallback.
    shared_mapped_item_cache: Option<SharedMappedItemCache>,
    /// Admission owner for `shared_mapped_item_cache` under bounded execution;
    /// a plain shared cache is refused as unsupported coverage there.
    accounted_mapped_cache: Option<AccountedMappedItemCache>,
    /// Publishing accounts retained by this router's local caches.
    mapped_cache_accounts: RefCell<Vec<crate::resource::ExecutionAccount>>,
    /// Cache for geometry deduplication by content hash (buildings with
    /// repeated floors have 99% identical geometry). Key: mesh-content hash.
    geometry_hash_cache: RefCell<FxHashMap<u64, Arc<Mesh>>>,
    /// SHARED content-dedup of LOCAL (pre-placement, void-free) representation-ITEM
    /// meshes, keyed by a 128-bit structural hash of the item subtree
    /// (`content_hash::item_signature`). Skips the meshing + CSG for byte-identical
    /// geometry the exporter failed to share via `IfcMappedItem` (Tekla connection
    /// plates/bolts). The cached mesh is COLOUR-FREE; the per-instance
    /// `geometry_id` (colour/palette/texture), voids and placement are applied by
    /// the caller, so reuse never changes an instance's appearance.
    ///
    /// Shared by native and wasm routers. Lock only for lookup/insert, never for builds.
    item_dedup_cache: Option<ItemDedupCache>,
    /// Generic recursive hashes stay local: depth/cycle context may differ.
    content_sig_memo: RefCell<FxHashMap<u32, u128>>,
    shape_keys: RefCell<Option<Box<caching::ShapeKeys>>>,
    shared_brep_signatures: Option<SharedBrepSignatureCache>,
    /// Content-hash refs refused above `u32::MAX` (#3421/#3752); diagnostic only.
    content_hash_oversized_ref_drops: RefCell<usize>,
    /// The length unit was refused (#7678): nothing is meshed (`unit_admission`).
    length_unit_refused: bool,
    /// How this router meshes: scale, RTC, quality, local frame, small-cut
    /// skip and the batch-local template mode (see [`RouterConfig`]).
    config: RouterConfig,
    /// See [`Self::set_reference_openings`].
    reference_openings: bool,
    /// Material-layer buildup index. When set, `process_element_with_submeshes`
    /// and `process_element_with_submeshes_and_voids` first attempt to slice
    /// single-solid elements by their `IfcMaterialLayerSetUsage` buildup.
    material_layer_index: Option<Arc<MaterialLayerIndex>>,
    /// The frame a voided host is being cut in (`transforms::cut_frame`).
    cut_frame: transforms::cut_frame::CutFrameSlot,
    #[cfg(not(target_arch = "wasm32"))] cut_cache: Option<voids::cut_cache::RouterCutCache>,
    /// Boolean / CSG failures attributed by IFC product express ID. Populated
    /// by the void-subtraction path (`apply_void_context`) when the BSP
    /// kernel falls back to the un-cut host. Drainable via
    /// [`Self::take_csg_failures`].
    csg_failures: RefCell<FxHashMap<u32, Vec<BoolFailure>>>,
    /// Stopped-product evidence, available only to an explicit diagnostic drain.
    stopped_csg_failures: RefCell<FxHashMap<u32, Vec<BoolFailure>>>,
    csg_scope: CsgScopeState,
    /// Cumulative counters for opening classification (T1.1 / classifier fix
    /// diagnostic). Tracks how many openings went through each branch of
    /// `program::openings::classify` so a maintainer can verify the fix is firing on
    /// real models. Drainable via [`Self::take_classification_stats`].
    classification_stats: RefCell<ClassificationStats>,
    /// Per-host opening diagnostic, keyed by host product express ID.
    /// Captures everything the geometry pipeline knows about each host's
    /// openings so a maintainer can answer "why didn't this wall's window
    /// get cut?" from a console log alone. Drainable via
    /// [`Self::take_host_opening_diagnostics`].
    host_opening_diagnostics: RefCell<FxHashMap<u32, HostOpeningDiagnostic>>,
    unchanged_rectangular_cuts: RefCell<FxHashMap<u32, bool>>,
    /// REQUEST-LOCAL rect_fast fast-path engagement counters. Accumulated per-cut
    /// by [`Self::record_rect_fast`] into THIS router (not a process-global), so a
    /// native server running concurrent geometry passes — each with its own router
    /// — gets isolated per-load `rectFast` diagnostics. Drainable via
    /// [`Self::take_rect_fast_stats`]; the wasm batch path drains its one router,
    /// the native path drains each per-element router and sums.
    rect_fast_stats: RefCell<crate::rect_fast::RectFastStats>,
    /// Diagnostic (#563): per-element outcome of layered-wall slicing — why a
    /// sliceable wall did or didn't split into per-layer sub-meshes. Drained by
    /// the wasm layer per batch and logged to the browser console (the geometry
    /// crate can't `web_sys`). Drainable via [`Self::take_layer_slice_diag`].
    layer_slice_diag: RefCell<Vec<(u32, &'static str)>>,
    /// Host product express IDs that a void subtraction fully CONSUMED — its
    /// openings together cover the whole host, so the correct result is an
    /// empty mesh. Without this flag the empty mesh reads as a failed cut
    /// and the element pipeline falls back to the un-cut host, re-rendering a
    /// spurious solid. Queried via [`Self::host_consumed_by_void`].
    voids_consumed_hosts: RefCell<FxHashSet<u32>>,
    /// #1623 Phase 2 don't-bake plan (see [`MappedInstancePlan`]). `None` (default)
    /// ⇒ every mapped-item occurrence materializes a full mesh, byte-identical to
    /// the historical flat path. When armed, single-solid ordinary occurrences of a
    /// repeated `IfcRepresentationMap` skip the per-occurrence vertex bake and emit
    /// an instance-only placeholder instead. Scoped to this router (one per loaded
    /// build), like [`RouterConfig::skip_small_cuts`].
    output_instancing_plan: Option<MappedInstancePlan>,
    /// #858 don't-bake exclusion: geometry-item ids of mapped SOURCES whose single
    /// solid carries an `IfcIndexedColourMap` (per-triangle palette). Such a source
    /// must NOT don't-bake — the flat path splits it into one mesh per palette group
    /// (`split_mesh_by_indexed_colour`), but an instance placeholder resolves ONE
    /// colour, collapsing the palette. Armed alongside the plan; when a candidate's
    /// single-solid id is in this set the router routes it to the normal flat
    /// materialize (byte-identical to instancing-off). `None`/empty ⇒ no exclusion.
    indexed_colour_split_ids: Option<Arc<FxHashSet<u32>>>,
    /// Set per element by the producer while it meshes an element whose
    /// triangle order is load-bearing (a face set with an `IfcIndexedColourMap`
    /// is split by triangle index, #858). Source hygiene then stays index-only,
    /// because the #5313 T-junction repair reorders and re-counts triangles.
    preserve_triangle_order: std::cell::Cell<bool>,
    /// #1623 Phase 3 (batch-local mode only): the `IfcRepresentationMap` source ids
    /// this router has already materialized as a batch-local template. The first
    /// occurrence of a source inserts its id (materializes); later occurrences see
    /// the id present and don't-bake. Reset implicitly per batch — a fresh router is
    /// built per `produce_batch`. Unused (stays empty) in the native global mode.
    instanced_sources_materialized: RefCell<FxHashSet<u32>>,
    unsupported: RefCell<diagnostics::UnsupportedItemState>, // dropped items by `IfcType` + per-source bookkeeping
    /// Instance + configuration generation checked by pending item programs.
    execution_owner: ifc_lite_core::execution_owner::ExecutionOwner,
}

impl GeometryRouter {
    /// Set the RTC offset for large coordinate handling
    pub fn set_rtc_offset(&mut self, offset: (f64, f64, f64)) {
        self.execution_owner.changed();
        self.config.rtc_offset = offset;
    }

    /// Get the current RTC offset. Zero while a voided host is cut in its
    /// root frame, which applies the offset afterwards (`transforms::cut_frame`).
    pub fn rtc_offset(&self) -> (f64, f64, f64) {
        if self.in_cut_frame() { (0.0, 0.0, 0.0) } else { self.config.rtc_offset }
    }

    /// Check if RTC offset is active (non-zero)
    #[inline]
    pub fn has_rtc_offset(&self) -> bool {
        let (x, y, z) = self.rtc_offset();
        x != 0.0 || y != 0.0 || z != 0.0
    }

    /// Get the current unit scale factor
    pub fn unit_scale(&self) -> f64 {
        self.config.unit_scale
    }

    /// Attach a material-layer buildup index. After this, sub-mesh processing
    /// automatically slices single-solid elements whose buildup is sliceable
    /// (walls with `IfcMaterialLayerSetUsage`, etc.) into per-layer slabs.
    pub fn set_material_layer_index(&mut self, index: Arc<MaterialLayerIndex>) {
        self.material_layer_index = Some(index);
    }

    #[inline]
    pub(crate) fn material_layer_index(&self) -> Option<&MaterialLayerIndex> {
        self.material_layer_index.as_deref()
    }

    /// True when `element_id` carries a sliceable `IfcMaterialLayerSetUsage`, i.e.
    /// `process_element_with_submeshes` would split it into per-layer sub-meshes.
    /// Lets the mesh producer render the wall as ONE solid in 3D while still
    /// emitting the per-layer slices (tagged section-only) for the 2D cut.
    #[inline]
    pub fn is_material_layer_sliceable(&self, element_id: u32) -> bool {
        self.material_layer_index()
            .is_some_and(|idx| idx.is_sliceable(element_id))
    }

    /// Scale mesh positions from file units to meters
    #[inline]
    fn scale_mesh(&self, mesh: &mut Mesh) {
        processing::scale_positions(mesh, self.unit_scale());
    }

    /// Scale the translation component of a transform matrix from file units to meters
    /// The rotation/scale part stays unchanged, only translation (column 3) is scaled
    #[inline]
    fn scale_transform(&self, transform: &mut Matrix4<f64>) {
        let scale = self.unit_scale();
        if scale != 1.0 {
            transform[(0, 3)] *= scale;
            transform[(1, 3)] *= scale;
            transform[(2, 3)] *= scale;
        }
    }

    /// Resolve an element's ObjectPlacement to a scaled world-space transform matrix.
    /// Returns the 4x4 matrix as a flat column-major array of 16 f64 values.
    /// The translation component is scaled from file units to meters.
    ///
    /// Contributed by Mathias Søndergaard (Sonderwoods/Linkajou).
    pub fn resolve_scaled_placement(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<[f64; 16]> {
        self.admit_placement_scale()?;
        let transform = self.element_world_placement(entity, decoder)?;
        Ok(crate::math::mat4::col_major_array(&transform))
    }

    /// Get schema reference
    pub fn schema(&self) -> &IfcSchema {
        self.schema
    }
}

#[cfg(test)]
mod reference_opening_tests;
#[cfg(test)]
mod annotation_tests;
#[cfg(test)]
mod structural_tests;
