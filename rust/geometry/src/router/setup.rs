// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Router construction and processor configuration.

use super::{
    transforms, ClassificationStats, CsgScopeState, GeometryRouter, ProcessorOrigin,
    ProcessorRegistry, RouterConfig,
};
use crate::processors::{BooleanClippingProcessor, CsgSolidProcessor};
use crate::tessellation::TessellationQuality;
use ifc_lite_core::{EntityDecoder, IfcSchema};
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::sync::OnceLock;

impl GeometryRouter {
    /// Create new router with default processors.
    ///
    /// Prefer `ifc_lite_processing::process` (inside `ifc_lite_processing::run_on_geometry_pool`)
    /// for full-model meshing. Driving `GeometryRouter::new` directly skips length-unit
    /// resolution, RTC rebasing for coordinates far from the origin (and `mesh.origin`),
    /// opening cuts with `IfcRelAggregates` void propagation, parallel execution, and
    /// large worker stacks.
    pub fn new() -> Self {
        // Routing metadata is immutable through this API. Keep one default
        // per process/wasm instance; processor diagnostics remain router-local.
        static SCHEMA: OnceLock<IfcSchema> = OnceLock::new();
        let schema = SCHEMA.get_or_init(IfcSchema::new);
        Self {
            schema,
            processors: ProcessorRegistry::new(),
            mapped_item_cache: RefCell::new(FxHashMap::default()),
            shared_mapped_item_cache: None, // armed by `enable_shared_mapped_item_cache`
            accounted_mapped_cache: None,
            mapped_cache_accounts: RefCell::new(Vec::new()),
            geometry_hash_cache: RefCell::new(FxHashMap::default()),
            item_dedup_cache: None, // armed by `with_units` / `enable_content_dedup_shared`
            content_sig_memo: RefCell::new(FxHashMap::default()),
            shape_keys: RefCell::default(),
            shared_brep_signatures: None,
            content_hash_oversized_ref_drops: RefCell::new(0),
            length_unit_refused: false,
            config: RouterConfig::default(),
            reference_openings: false,
            material_layer_index: None,
            cut_frame: transforms::cut_frame::CutFrameSlot::default(),
            #[cfg(not(target_arch = "wasm32"))] cut_cache: None,
            csg_failures: RefCell::new(FxHashMap::default()),
            stopped_csg_failures: RefCell::new(FxHashMap::default()),
            csg_scope: CsgScopeState::default(),
            classification_stats: RefCell::new(ClassificationStats::default()),
            host_opening_diagnostics: RefCell::new(FxHashMap::default()),
            unchanged_rectangular_cuts: RefCell::new(FxHashMap::default()),
            unchecked_opening_volumes: std::cell::Cell::new(0),
            rect_fast_stats: RefCell::new(crate::rect_fast::RectFastStats::default()),
            layer_slice_diag: RefCell::new(Vec::new()),
            voids_consumed_hosts: RefCell::new(FxHashSet::default()),
            output_instancing_plan: None, // armed by `enable_output_instancing`
            indexed_colour_split_ids: None, // armed by `enable_indexed_colour_split_guard`
            preserve_triangle_order: std::cell::Cell::new(false),
            instanced_sources_materialized: RefCell::new(FxHashSet::default()),
            unsupported: RefCell::new(Default::default()),
            execution_owner: Default::default(),
        }
    }

    /// Create router and extract unit scale from IFC file.
    /// Automatically finds IFCPROJECT (the decoder's cached locator) and
    /// extracts length unit conversion. `_content` is the decoder's own source,
    /// kept for API compatibility.
    ///
    /// Prefer `ifc_lite_processing::process` (inside `ifc_lite_processing::run_on_geometry_pool`)
    /// for full-model meshing. `with_units` resolves a single length scale only; callers
    /// driving the router directly still handle RTC rebasing (and `mesh.origin`),
    /// opening cuts with `IfcRelAggregates` void propagation (`void_index_from_content`),
    /// multi-project units, parallel execution, and large worker stacks themselves.
    pub fn with_units<T>(_content: &T, decoder: &mut EntityDecoder) -> Self
    where
        T: AsRef<[u8]> + ?Sized,
    {
        let scale = Self::project_unit_scale(decoder);
        let mut router = Self::with_scale(scale);
        router.arm_content_dedup();
        router
    }

    /// Create router with unit scale extracted from IFC file AND RTC offset for large coordinates
    /// This is the recommended method for georeferenced models (Swiss UTM, etc.)
    ///
    /// # Arguments
    /// * `content` - IFC file content
    /// * `decoder` - Entity decoder
    /// * `rtc_offset` - RTC offset to subtract from world coordinates (typically model centroid)
    pub fn with_units_and_rtc<T>(
        _content: &T,
        decoder: &mut ifc_lite_core::EntityDecoder,
        rtc_offset: (f64, f64, f64),
    ) -> Self
    where
        T: AsRef<[u8]> + ?Sized,
    {
        let scale = Self::project_unit_scale(decoder);
        let mut router = Self::with_scale_and_rtc(scale, rtc_offset);
        router.arm_content_dedup();
        router
    }

    /// Create router with pre-calculated unit scale
    pub fn with_scale(unit_scale: f64) -> Self {
        Self::from_config(RouterConfig {
            unit_scale,
            ..RouterConfig::default()
        })
    }

    /// Create a router with an explicit per-mesh local-frame policy.
    ///
    /// This is intentionally a constructor rather than a mutable switch: mesh
    /// caches are frame-dependent, so the policy must be fixed before any
    /// geometry is produced.
    pub fn with_scale_and_local_frame(unit_scale: f64, enabled: bool) -> Self {
        let local_frame = Some(enabled);
        Self::from_config(RouterConfig {
            unit_scale,
            local_frame,
            ..RouterConfig::default()
        })
    }

    /// Create router with RTC offset for large coordinate handling
    /// Use this for georeferenced models (e.g., Swiss UTM coordinates)
    pub fn with_rtc(rtc_offset: (f64, f64, f64)) -> Self {
        Self::from_config(RouterConfig {
            rtc_offset,
            ..RouterConfig::default()
        })
    }

    /// Create router with both unit scale and RTC offset
    pub fn with_scale_and_rtc(unit_scale: f64, rtc_offset: (f64, f64, f64)) -> Self {
        Self::from_config(RouterConfig {
            unit_scale,
            rtc_offset,
            ..RouterConfig::default()
        })
    }

    /// Create router with a specific tessellation quality level
    pub fn with_quality(quality: TessellationQuality) -> Self {
        Self::from_config(RouterConfig {
            tessellation_quality: quality,
            ..RouterConfig::default()
        })
    }

    /// Create router with both unit scale and tessellation quality
    pub fn with_scale_and_quality(unit_scale: f64, quality: TessellationQuality) -> Self {
        Self::from_config(RouterConfig {
            unit_scale,
            tessellation_quality: quality,
            ..RouterConfig::default()
        })
    }

    /// Set the tessellation quality level.
    ///
    /// A quality change invalidates `mapped_item_cache` (keyed by RepresentationMap
    /// id, not by quality) and the record of which sources' and openings' drops
    /// are already counted, since every one is re-walked; all are cleared. The
    /// content-hash-keyed caches stay correct.
    pub fn set_tessellation_quality(&mut self, quality: TessellationQuality) {
        if self.config.tessellation_quality == quality {
            return;
        }
        self.execution_owner.changed();
        self.config.tessellation_quality = quality;
        self.mapped_item_cache.get_mut().clear();
        self.unsupported.get_mut().forget_sources();
    }

    /// Get the current tessellation quality level
    #[inline]
    pub fn tessellation_quality(&self) -> TessellationQuality {
        self.config.tessellation_quality
    }

    /// Set the per-build small-cut skip (#1286) and re-register the boolean /
    /// CSG / mapped processors so they carry it. Tier-independent: the viewer
    /// turns this on to skip tiny steel copes/notches for fast first paint while
    /// the tessellation tier stays at `Medium` (curves keep full density).
    ///
    /// Scoped to this router instance, so a concurrent native build with the
    /// skip off is unaffected (this replaced a process-wide static that bled
    /// across builds). `false` (default) keeps every cut, byte-identical to
    /// before the optimization.
    pub fn set_skip_small_cuts(&mut self, on: bool) {
        if self.config.skip_small_cuts == on {
            return;
        }
        self.config.skip_small_cuts = on;
        self.register_skip_dependent_processors();
    }

    /// Get the current per-build small-cut skip flag.
    #[inline]
    pub fn skip_small_cuts(&self) -> bool {
        self.config.skip_small_cuts
    }

    /// (Re)register the processors whose behavior depends on `skip_small_cuts`
    /// so they pick up the current value. Called at construction and whenever
    /// [`Self::set_skip_small_cuts`] flips the flag; `register` overwrites the
    /// existing map entries keyed by IFC type.
    /// The processors this replaces are DROPPED, and a dropped processor takes
    /// its failure log with it. Sweep first, so flipping the flag mid-pass can
    /// never discard records the pipeline had not drained yet (#3821).
    fn register_skip_dependent_processors(&mut self) {
        self.drain_processor_failures();
        self.register_with_origin(
            Box::new(BooleanClippingProcessor::with_skip_small_cuts(self.config.skip_small_cuts)),
            ProcessorOrigin::ConfiguredBuiltin,
        );
        self.register_with_origin(
            Box::new(CsgSolidProcessor::with_skip_small_cuts(self.config.skip_small_cuts)),
            ProcessorOrigin::ConfiguredBuiltin,
        );
    }
}

impl Default for GeometryRouter {
    fn default() -> Self {
        Self::new()
    }
}
