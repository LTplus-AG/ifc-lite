// SPDX-License-Identifier: MPL-2.0
//! Browser batch preparation. Warm indexes and decoder caches are scheduler
//! state; immutable production maps are captured once for the owned producer.
use crate::api::IfcAPI;
use super::batch_wire::BatchWire;
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, SharedMappedItemCache};
use ifc_lite_processing::element::{GeometryHashConfig, MeshProductionOptions, OwnedMeshProductionContext, OwnedMeshProductionData};
use ifc_lite_processing::style::GeometryStyleInfo;
use std::sync::Arc;

/// Session-constant style lookups shared across batches: colour map plus
/// per-style `GeometryStyleInfo` index (see the #1097 cache note below).
pub(super) type StyleMaps = std::sync::Arc<(
    rustc_hash::FxHashMap<u32, [f32; 4]>,
    std::sync::Arc<rustc_hash::FxHashMap<u32, ifc_lite_processing::style::GeometryStyleInfo>>,
)>;

pub(super) struct BatchSetup<'a> {
    pub decoder: EntityDecoder<'a>,
    pub router: GeometryRouter,
    /// Only for a file whose projects differ in their units (#14634).
    pub units: Option<super::project_units::BatchUnits<'a>>,
    pub ctx: Arc<OwnedMeshProductionContext>,
    pub opts: MeshProductionOptions,
    pub style_maps: StyleMaps,
    pub parts_to_skip: Arc<rustc_hash::FxHashSet<u32>>,
    pub mapped_item_cache: SharedMappedItemCache,
    pub void_index: Arc<rustc_hash::FxHashMap<u32, Vec<u32>>>,
    pub texture_index: Arc<rustc_hash::FxHashMap<u32, ifc_lite_geometry::ResolvedTextureMap>>,
    pub indexed_colour_full: Arc<rustc_hash::FxHashMap<u32, ifc_lite_processing::style::FullIndexedColourMap>>,
    pub element_material_colors: Arc<rustc_hash::FxHashMap<u32, Vec<[f32; 4]>>>,
}

impl IfcAPI {
    pub(super) fn prepare_batch<'a>(&self, content: &'a [u8], wire: &BatchWire<'_>, arm_instancing: bool, global_plan: Option<&super::global_plan::SharedGlobalPlan>) -> BatchSetup<'a> {
        let BatchWire { jobs_flat, unit_scale, rtc_x, rtc_y, rtc_z, needs_shift, void_keys, void_counts, void_values, style_ids, style_colors, plane_angle_to_radians, .. } = *wire;
        let material_element_ids = &wire.material_element_ids;
        let material_color_counts = &wire.material_color_counts;
        let material_colors_rgba = &wire.material_colors_rgba;
        // Geometry fingerprinting for the viewer's revision-diff feature.
        // When enabled we hash each entity's meshes *before* MeshDataJs::new
        // applies the Z-up→Y-up swap, in the native IFC frame, reconstructing
        // world coordinates as `local + rtc` so the file's RTC choice never
        // registers as a change. Disabled (None) => zero overhead.
        let hash_tolerance = self.geometry_hash_tolerance();
        let hash_world_rtc: [f64; 3] = if needs_shift {
            [rtc_x, rtc_y, rtc_z]
        } else {
            [0.0, 0.0, 0.0]
        };

        let mut decoder = self.batch_decoder(content, unit_scale, plane_angle_to_radians);

        let caches = self.batch_caches();
        let mapped_item_cache = caches.mapped_items.clone();

        // Only partitioned output can recover sub-threshold don't-bake meshes.
        // Shifted models and geometry hashing keep the materialized path.
        // A global instance plan instances MATERIALIZED meshes, so it disarms
        // the per-batch don't-bake placeholders: every mesh, and every geometry
        // fingerprint, is exactly what the unarmed batch produces.
        if let Some(plan) = global_plan {
            super::global_plan::resolve_mapped_items(plan, &mut decoder);
        }
        let project_units = self.project_units();
        // A placeholder stands for its source's first occurrence, whose units
        // need not be its own (#14634).
        let instancing_armed = project_units.is_none() && arm_instancing && !needs_shift && hash_tolerance.is_none() && global_plan.is_none();
        let instance_plan = if instancing_armed {
            self.mapped_instance_plan()
        } else {
            None
        };
        let layers = if !self.merge_layers() {
            Some(self.get_or_build_material_layer_index(content, &mut decoder))
        } else { None };

        // Reconstruct (or reuse per worker) void_index from the flat wire arrays.
        // Length-guarded inside `prepass::voids_from_flat` under panic=abort.
        let void_index = if self.skip_voids() {
            Arc::default()
        } else {
            self.batch_voids(void_keys, void_counts, void_values)
        };

        // #1097: the wire styles are session-constant, so build the colour map
        // AND the GeometryStyleInfo index the producer consumes ONCE per worker
        // and reuse across batches (was ~18 M HashMap inserts each on a 140 K-
        // styled model). Keyed by a cheap (len, first_id, last_id) signature.
        let style_maps = self.batch_styles(style_ids, style_colors);
        decoder.reserve_cache(jobs_flat.len() / 3 * 2);

        // When merge-layers is on, fetch (or lazily build) the set of
        // IfcBuildingElementPart express IDs to skip. Built once per worker
        // and reused across every subsequent batch on the same content via
        // the cached_parts_to_skip slot on IfcAPI.
        let parts_to_skip: std::sync::Arc<rustc_hash::FxHashSet<u32>> = if self.merge_layers() {
            self.get_or_build_parts_to_skip(content, &mut decoder)
        } else {
            std::sync::Arc::new(rustc_hash::FxHashSet::default())
        };

        // IfcIndexedColourMap index (geometry id → full per-triangle palette),
        // built once per worker (#858) — the canonical producer splits face
        // sets per palette group so multi-coloured triangles don't collapse to
        // the single dominant colour the prepass `geometry_styles` carries.
        let indexed_colour = self.get_or_build_indexed_colour_maps(content, &mut decoder);
        // #858 / EDGE-WASM-5 (#7691): with the don't-bake plan armed, keep
        // multi-colour indexed-colour sources flat so their palette split
        // survives; an instance placeholder carries ONE colour. The same id set
        // the native orchestrator arms (`style::indexed_colour_split_guard_ids`),
        // derived once per content alongside the maps.
        let router_in = |unit_scale, caches| ifc_lite_processing::execution::build_router(
            ifc_lite_geometry::RouterConfig {
                unit_scale,
                tessellation_quality: self.tessellation_quality(),
                skip_small_cuts: self.skip_small_cuts(),
                rtc_offset: if needs_shift { (rtc_x, rtc_y, rtc_z) } else { (0.0, 0.0, 0.0) },
                ..Default::default()
            },
            ifc_lite_processing::execution::SchedulerPolicy::PerBatch,
            caches, layers.clone(), instance_plan.as_ref(), indexed_colour.split_guard_ids.as_ref(),
        );
        let router = router_in(unit_scale, caches);
        let units = project_units.map(|table| super::project_units::BatchUnits {
            lanes: table.groups.iter().map(|group| (
                self.batch_decoder(content, group.unit_scale, Some(group.plane_angle_to_radians)),
                router_in(group.unit_scale, group.router_caches()),
            )).collect(),
            table,
        });

        // The canonical styled-item index the shared producer consumes — built
        // once per worker alongside `geometry_styles` above (#1097).
        // Surface textures + UV maps (#961), built once per worker (cheap
        // substring bail-out for untextured files).
        let texture_index = self.get_or_build_texture_index(content, &mut decoder);
        // #407/#913 §2.3: per-element material colour lists from the prepass
        // wire, cached per worker across batches just like `batch_styles`.
        let element_material_colors = match (
            material_element_ids.as_deref(),
            material_color_counts.as_deref(),
            material_colors_rgba.as_deref(),
        ) {
            (Some(ids), Some(counts), Some(rgba)) => self.batch_material_colors(ids, counts, rgba),
            _ => Arc::default(),
        };

        // One snapshot per batch: session caches shared, wire maps reused via Arc.
        let ctx = self.content.production_model.snapshot(OwnedMeshProductionData {
            void_index: Arc::clone(&void_index),
            geometry_style_index: std::sync::Arc::clone(&style_maps.1),
            indexed_colour_full: std::sync::Arc::clone(&indexed_colour.maps),
            element_material_colors: Arc::clone(&element_material_colors),
            texture_index: std::sync::Arc::clone(&texture_index),
            // The browser's axis change (IFC Z-up → WebGL Y-up) happens at the
            // FFI boundary in `MeshDataJs::from_mesh_data`, not here.
            site_local_rotation: None,
        });
        let opts = MeshProductionOptions {
            geometry_hash: hash_tolerance.map(|tolerance| GeometryHashConfig { tolerance, world_rtc: hash_world_rtc }),
            ..Default::default()
        };

        BatchSetup {
            decoder,
            router,
            units,
            ctx,
            opts,
            style_maps,
            parts_to_skip,
            mapped_item_cache,
            void_index,
            texture_index,
            indexed_colour_full: Arc::clone(&indexed_colour.maps),
            element_material_colors,
        }
    }

    fn batch_decoder<'a>(&self, content: &'a [u8], unit_scale: f64, plane_angle_to_radians: Option<f64>) -> EntityDecoder<'a> {
        let mut decoder = match self.active_sparse_index() {
            // Out-of-core batch: `content` is the sparse arena.
            Some(sparse) => EntityDecoder::with_sparse_index(content, sparse),
            None => EntityDecoder::with_arc_columnar_index(content, self.batch_entity_index(content)),
        }
        .with_strict_reals(); // #7678
        // Seed the unit-scale caches so curve/arc tessellation never re-pays the
        // O(file) IFCPROJECT scan: this decoder is fresh on every batch call,
        // and `plane_angle_to_radians()` would otherwise walk the whole DATA
        // section per batch on files whose IFCPROJECT sits near the end
        // (IfcOpenShell exports) — the geometry-stream stall on large models.
        let plane_angle_to_radians = plane_angle_to_radians
            .unwrap_or_else(|| self.get_or_resolve_plane_angle(&mut decoder));
        decoder.seed_unit_scales(unit_scale, plane_angle_to_radians);

        decoder
    }

    fn batch_entity_index(&self, content: &[u8]) -> std::sync::Arc<ifc_lite_core::ColumnarEntityIndex> {
            // Mutex briefly held: peek at cache, build-if-empty, clone Arc.
            // The clone is what gets handed to rayon — no lock contention
            // on the per-job hot path that follows. Poison panics here
            // (an earlier panic-with-lock-held has corrupted the cache).
            let mut slot = self.content.cached_entity_index
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(existing) = slot.as_ref() {
                std::sync::Arc::clone(existing)
            } else {
                // No setEntityIndex was delivered (non-streaming path): scan the
                // file straight into sorted columns, skipping the FxHashMap.
                let built = std::sync::Arc::new(super::scan_columnar_index(content));
                *slot = Some(std::sync::Arc::clone(&built));
                built
            }
    }

    fn batch_styles(&self, style_ids: &[u32], style_colors: &[u8]) -> StyleMaps {
        {
            let sig_len = style_ids.len();
            let sig_first = style_ids.first().copied().unwrap_or(0);
            let sig_last = style_ids.last().copied().unwrap_or(0);
            let mut slot = self.content.cached_geometry_styles
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match slot.as_ref() {
                Some((l, f, la, arc)) if *l == sig_len && *f == sig_first && *la == sig_last => {
                    std::sync::Arc::clone(arc)
                }
                _ => {
                    let colors = ifc_lite_processing::prepass::style_colors_from_flat(
                        style_ids,
                        style_colors,
                    );
                    let index: rustc_hash::FxHashMap<u32, GeometryStyleInfo> = colors
                        .iter()
                        .map(|(&id, &c)| (id, GeometryStyleInfo::from_color(c)))
                        .collect();
                    let arc = std::sync::Arc::new((colors, std::sync::Arc::new(index)));
                    *slot = Some((sig_len, sig_first, sig_last, std::sync::Arc::clone(&arc)));
                    arc
                }
            }
        }
    }

    fn batch_voids(&self, keys: &[u32], counts: &[u32], values: &[u32]) -> Arc<rustc_hash::FxHashMap<u32, Vec<u32>>> {
        if keys.is_empty() || counts.len() != keys.len() { return Arc::default(); }
        let mut slot = self.content.cached_void_index.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(((ck, cc, cv), arc)) = slot.as_ref() {
            if ck.as_slice() == keys && cc.as_slice() == counts && cv.as_slice() == values {
                return Arc::clone(arc);
            }
        }
        let arc = Arc::new(ifc_lite_processing::prepass::voids_from_flat(keys, counts, values));
        *slot = Some(((keys.to_vec(), counts.to_vec(), values.to_vec()), Arc::clone(&arc)));
        arc
    }

    fn batch_material_colors(&self, ids: &[u32], counts: &[u32], rgba: &[u8]) -> Arc<rustc_hash::FxHashMap<u32, Vec<[f32; 4]>>> {
        if ids.is_empty() || counts.len() != ids.len() { return Arc::default(); }
        let mut slot = self.content.cached_material_colors.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(((ci, cc, cr), arc)) = slot.as_ref() {
            if ci.as_slice() == ids && cc.as_slice() == counts && cr.as_slice() == rgba {
                return Arc::clone(arc);
            }
        }
        let arc = Arc::new(ifc_lite_processing::prepass::material_colors_from_flat(ids, counts, rgba));
        *slot = Some(((ids.to_vec(), counts.to_vec(), rgba.to_vec()), Arc::clone(&arc)));
        arc
    }
}
