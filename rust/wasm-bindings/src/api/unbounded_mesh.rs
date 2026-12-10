// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact leaf-tile sparse meshing for unbounded IFC streaming.
//!
//! Runs the exact canonical `produce_element_meshes_owned_styled` kernel over
//! the worker's bounded `SparseSource` arena, resolves authored surface styles,
//! material-chain colors, and indexed color maps via canonical `resolve_prepass`,
//! preserves cross-file `IfcRepresentationMap` instancing EVEN under RTC shifts
//! and at `count == 1` per leaf tile, and packs outputs into 20 B/vertex
//! `u16`-indexed flat pages + 16 B/vertex canonical prototypes + 56 B instances.

use super::unbounded_mesh_pack::{
    append_flat_mesh_paged, append_instance_record, pack_canonical_prototype, pack_rgba8,
    zup_world_to_yup_tile_rows, Bounds3, PackedPage, PackedPrototype,
};
use super::unbounded_mesh_wire::{tile_mesh_to_js, PackedInstancedGroup, PackedTileMesh};
use super::IfcAPI;
use ifc_lite_core::{EntityDecoder, EntityScanner};
use ifc_lite_geometry::{
    GeometryRouter, MappedInstancePlan, RouterConfig, SharedMappedItemCache,
};
use ifc_lite_processing::element::{
    produce_element_meshes_owned_styled, ElementJobKind, ElementMeshJob, MeshProductionOptions,
    OwnedMeshProductionData, StyleSource,
};
use ifc_lite_processing::execution::{build_router, decode_job, job_type, JobSpan, SchedulerPolicy};
use ifc_lite_processing::prepass::{resolve_prepass, PrepassSpans, ResolveOptions};
use ifc_lite_processing::style::{indexed_colour_split_guard_ids, GeometryStyleInfo};
use ifc_lite_processing::RawInstanceOccurrence;
use rustc_hash::{FxHashMap, FxHashSet};
use std::borrow::Cow;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

const OPAQUE_ALPHA_CUTOFF: f32 = 0.99;

struct TileStyleContext {
    ctx: Arc<ifc_lite_processing::element::OwnedMeshProductionContext>,
    style_colors_map: FxHashMap<u32, [f32; 4]>,
    split_guard_ids: Option<Arc<FxHashSet<u32>>>,
}

#[wasm_bindgen]
impl IfcAPI {
    /// Complete per-tile cleanup for unbounded tile meshers: drops ALL derived
    /// content slots and diagnostics while keeping only the sparse arena preamble.
    #[wasm_bindgen(js_name = sparseEndTile)]
    pub fn sparse_end_tile(&self) {
        self.content.clear_derived();
        self.reset_pipeline_diagnostics();
        self.with_sparse(|session| {
            session.source.reset();
            session.indexed_at_generation = None;
            session.active_index = None;
        });
    }

    /// Scan a raw STEP block slice (`<= 4 MiB`) in Rust and install ONLY the
    /// records whose `expressId` appears in `wanted_ids` directly into the
    /// active `SparseSource` arena. Precondition: `chunk` must begin at a STEP
    /// record boundary (not mid-comment or mid-record); whole-file input and
    /// record-boundary slices are valid. Returns newly installed record count,
    /// or throws if `sparseBegin` was not called.
    #[wasm_bindgen(js_name = sparseInstallFiltered)]
    pub fn sparse_install_filtered(&self, chunk: &[u8], wanted_ids: &[u32]) -> Result<u32, JsValue> {
        self.sparse_install_filtered_raw(chunk, wanted_ids)
            .map_err(JsValue::from_str)
    }

    /// Mesh one leaf tile (`<= 256` products) from the active `SparseSource` arena.
    /// When `plane_angle_to_radians` is omitted, resolves from installed
    /// `IfcProject`/`IfcUnitAssignment` records (defaulting to `1.0` rad if absent,
    /// so degree models without installed unit records must pass it explicitly).
    #[wasm_bindgen(js_name = meshUnboundedTileSparse)]
    #[allow(clippy::too_many_arguments)]
    pub fn mesh_unbounded_tile_sparse(
        &self,
        product_ids: &[u32], unit_scale: f64,
        rtc_x: f64, rtc_y: f64, rtc_z: f64, needs_shift: bool,
        tile_origin_yup_x: f64, tile_origin_yup_y: f64, tile_origin_yup_z: f64,
        void_keys: &[u32], void_counts: &[u32], void_values: &[u32],
        style_ids: &[u32], style_colors: &[u8],
        plane_angle_to_radians: Option<f64>,
        known_rep_map_ids: &[u32], built_proto_hashes: &[u32],
    ) -> Result<JsValue, JsValue> {
        let mesh = self
            .mesh_unbounded_tile_sparse_raw(
                product_ids, unit_scale, [rtc_x, rtc_y, rtc_z], needs_shift,
                [tile_origin_yup_x, tile_origin_yup_y, tile_origin_yup_z],
                void_keys, void_counts, void_values, style_ids, style_colors,
                plane_angle_to_radians, known_rep_map_ids, built_proto_hashes,
            )
            .map_err(|msg| JsValue::from_str(&msg))?;
        Ok(tile_mesh_to_js(&mesh))
    }
}

impl IfcAPI {
    pub(super) fn sparse_install_filtered_raw(
        &self,
        chunk: &[u8],
        wanted_ids: &[u32],
    ) -> Result<u32, &'static str> {
        self.with_sparse(|session| {
            if wanted_ids.is_empty() || chunk.is_empty() { return 0; }
            let sorted: Cow<'_, [u32]> = if wanted_ids.windows(2).all(|w| w[0] <= w[1]) {
                Cow::Borrowed(wanted_ids)
            } else {
                let mut copy = wanted_ids.to_vec();
                copy.sort_unstable();
                copy.dedup();
                Cow::Owned(copy)
            };
            let mut triples: Vec<(u32, usize, usize)> = Vec::new();
            let mut scanner = EntityScanner::new_at(chunk, 0);
            while let Some((id, _kw, start, end)) = scanner.next_entity() {
                if sorted.binary_search(&id).is_ok() {
                    triples.push((id, start, end.saturating_sub(start)));
                }
            }
            if triples.is_empty() { return 0; }
            let before = session.source.stats().installed_records_total;
            session.source.install(&triples, chunk);
            (session.source.stats().installed_records_total - before) as u32
        })
        .ok_or("no active sparse session — call sparseBegin first")
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn mesh_unbounded_tile_sparse_raw(
        &self,
        product_ids: &[u32], unit_scale: f64, rtc_zup: [f64; 3], needs_shift: bool,
        tile_origin_yup: [f64; 3],
        void_keys: &[u32], void_counts: &[u32], void_values: &[u32],
        style_ids: &[u32], style_colors: &[u8],
        plane_angle_to_radians: Option<f64>,
        known_rep_map_ids: &[u32], built_proto_hashes: &[u32],
    ) -> Result<PackedTileMesh, String> {
        let prepared = self
            .with_sparse(|session| {
                let index = session.source.index();
                let mut jobs = Vec::with_capacity(product_ids.len());
                let mut missing_product_ids = Vec::new();
                for &id in product_ids {
                    if let Some((start, end)) = index.lookup(id) {
                        jobs.push(JobSpan { id, start, end });
                    } else {
                        missing_product_ids.push(id);
                    }
                }
                session.active_index = Some(Arc::clone(&index));
                (session.source.bytes(), index, jobs, missing_product_ids)
            })
            .ok_or_else(|| "meshUnboundedTileSparse: no active sparse session".to_string())?;
        let (bytes, sparse_index, jobs, missing_product_ids) = prepared;

        let mut mesh = self.run_unbounded_tile_mesh(
            &bytes, sparse_index, &jobs, unit_scale, rtc_zup, needs_shift, tile_origin_yup,
            void_keys, void_counts, void_values, style_ids, style_colors,
            plane_angle_to_radians, known_rep_map_ids, built_proto_hashes,
        );
        mesh.missing_product_ids = missing_product_ids;
        self.with_sparse(|session| session.active_index = None);
        Ok(mesh)
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_tile_prepass(
        &self,
        content: &[u8],
        decoder: &mut EntityDecoder<'_>,
        void_keys: &[u32], void_counts: &[u32], void_values: &[u32],
        style_ids: &[u32], style_colors: &[u8],
    ) -> TileStyleContext {
        let mut spans = PrepassSpans::default();
        let mut arena_scan = EntityScanner::new_at(content, 0);
        while let Some((id, kw, start, end)) = arena_scan.next_entity() {
            spans.stash(kw, id, start, end);
        }
        let mut resolved = resolve_prepass(
            &spans,
            decoder,
            ResolveOptions { collect_indexed_colour_full: true, defer_attached_styles: false },
        );
        for (host, openings) in ifc_lite_processing::prepass::voids_from_flat(void_keys, void_counts, void_values) {
            let dst = resolved.void_index.entry(host).or_default();
            let mut seen: FxHashSet<u32> = dst.iter().copied().collect();
            for op in openings {
                if seen.insert(op) { dst.push(op); }
            }
        }
        for (gid, color) in ifc_lite_processing::prepass::style_colors_from_flat(style_ids, style_colors) {
            resolved.geometry_style_index.insert(gid, GeometryStyleInfo::from_color(color));
        }
        let style_colors_map: FxHashMap<u32, [f32; 4]> = resolved
            .geometry_style_index
            .iter()
            .map(|(&id, info)| (id, info.color))
            .collect();
        let split_guard_ids = indexed_colour_split_guard_ids(&resolved.indexed_colour_full);
        crate::api::content_lifetime::discard(&self.content.cached_texture_index);
        let texture_index = self.get_or_build_texture_index(content, decoder);
        let ctx = self.content.production_model.snapshot(OwnedMeshProductionData {
            void_index: Arc::new(resolved.void_index),
            geometry_style_index: Arc::new(resolved.geometry_style_index),
            indexed_colour_full: Arc::new(resolved.indexed_colour_full),
            element_material_colors: Arc::new(resolved.element_material_colors),
            texture_index,
            site_local_rotation: None,
        });
        TileStyleContext { ctx, style_colors_map, split_guard_ids }
    }

    fn build_tile_router(
        &self,
        unit_scale: f64,
        eff_rtc: [f64; 3],
        known_rep_map_ids: &[u32],
        split_guard_ids: Option<&Arc<FxHashSet<u32>>>,
    ) -> (GeometryRouter, SharedMappedItemCache) {
        let instance_plan: Option<MappedInstancePlan> = if known_rep_map_ids.is_empty() {
            None
        } else {
            let mut plan = FxHashMap::default();
            for &rm_id in known_rep_map_ids { plan.insert(rm_id, (1000u32, 0u32)); }
            Some(Arc::new(plan))
        };
        let mapped_cache: SharedMappedItemCache = GeometryRouter::new_mapped_item_cache();
        let caches = ifc_lite_processing::execution::RouterCaches {
            brep_signatures: GeometryRouter::new_brep_signature_cache(),
            items: GeometryRouter::new_dedup_cache(),
            mapped_items: Arc::clone(&mapped_cache),
        };
        let mut router = build_router(
            RouterConfig {
                unit_scale,
                tessellation_quality: self.tessellation_quality(),
                skip_small_cuts: self.skip_small_cuts(),
                rtc_offset: (eff_rtc[0], eff_rtc[1], eff_rtc[2]),
                ..Default::default()
            },
            SchedulerPolicy::PerBatch,
            caches,
            None,
            instance_plan.as_ref(),
            split_guard_ids,
        );
        // Disable batch-local first-occurrence flattening so every occurrence
        // (even count == 1 in a leaf tile) instances against `mapped_cache`.
        router.set_instancing_batch_local(false);
        (router, mapped_cache)
    }

    #[allow(clippy::too_many_arguments)]
    fn run_unbounded_tile_mesh(
        &self,
        content: &[u8], sparse_index: Arc<ifc_lite_core::SparseIndex>, jobs: &[JobSpan],
        unit_scale: f64, rtc_zup: [f64; 3], needs_shift: bool, tile_origin_yup: [f64; 3],
        void_keys: &[u32], void_counts: &[u32], void_values: &[u32],
        style_ids: &[u32], style_colors: &[u8],
        plane_angle_to_radians: Option<f64>,
        known_rep_map_ids: &[u32], built_proto_hashes: &[u32],
    ) -> PackedTileMesh {
        let mut decoder = EntityDecoder::with_sparse_index(content, sparse_index).with_strict_reals();
        let plane_angle = plane_angle_to_radians.unwrap_or_else(|| self.get_or_resolve_plane_angle(&mut decoder));
        decoder.seed_unit_scales(unit_scale, plane_angle);
        decoder.reserve_cache(jobs.len() * 2);

        let style = self.resolve_tile_prepass(
            content, &mut decoder, void_keys, void_counts, void_values, style_ids, style_colors,
        );
        let eff_rtc = if needs_shift { rtc_zup } else { [0.0; 3] };
        let (router, mapped_cache) =
            self.build_tile_router(unit_scale, eff_rtc, known_rep_map_ids, style.split_guard_ids.as_ref());
        let opts = MeshProductionOptions::default();

        let mut opaque_pages: Vec<PackedPage> = Vec::new();
        let mut trans_pages: Vec<PackedPage> = Vec::new();
        let mut product_ids: Vec<u32> = Vec::new();
        let mut product_colors: Vec<u32> = Vec::new();
        let mut failed_product_ids: Vec<u32> = Vec::new();
        let mut product_slot_map: FxHashMap<(u32, u32), u32> = FxHashMap::default();
        let mut bounds = Bounds3::empty();
        let mut raw_occurrences: Vec<RawInstanceOccurrence> = Vec::new();
        let mut flat_triangles: u32 = 0;

        for &span in jobs {
            let Ok(entity) = decode_job(&mut decoder, span, SchedulerPolicy::PerBatch) else {
                failed_product_ids.push(span.id);
                continue;
            };
            let ifc_type = job_type(&entity, content, span, None);
            let (element_color, element_source) = if !style.style_colors_map.is_empty() {
                match crate::api::styling::resolve_element_style(&entity, &style.style_colors_map, &mut decoder) {
                    Some((c, src)) => (Some(c), src),
                    None => (None, StyleSource::Unavailable),
                }
            } else {
                (None, StyleSource::Unavailable)
            };
            let job = ElementMeshJob {
                id: span.id, ifc_type, entity: &entity,
                kind: ElementJobKind::Product, element_color, metadata: None,
            };
            let Ok(produced) = produce_element_meshes_owned_styled(
                &job, element_source, &style.ctx, &opts, &mut decoder, &router,
            ) else {
                failed_product_ids.push(span.id);
                continue;
            };
            let (produced, _, _) = produced.into_parts();
            raw_occurrences.extend(produced.instance_occurrences);
            for mesh in produced.meshes {
                if mesh.positions.is_empty() || mesh.indices.is_empty() { continue; }
                let rgba8 = pack_rgba8(mesh.color);
                let prod_slot = *product_slot_map.entry((mesh.express_id, rgba8)).or_insert_with(|| {
                    let idx = product_ids.len() as u32;
                    product_ids.push(mesh.express_id);
                    product_colors.push(rgba8);
                    idx
                });
                let target_pages = if mesh.color[3] >= OPAQUE_ALPHA_CUTOFF {
                    &mut opaque_pages
                } else {
                    &mut trans_pages
                };
                flat_triangles = flat_triangles.saturating_add((mesh.indices.len() / 3) as u32);
                append_flat_mesh_paged(
                    &mesh.positions, &mesh.normals, &mesh.indices, mesh.origin, prod_slot,
                    tile_origin_yup, target_pages, &mut bounds,
                );
            }
        }

        let (new_protos, inst_groups, instance_count) = pack_tile_instances(
            &mapped_cache, &raw_occurrences, built_proto_hashes, eff_rtc, tile_origin_yup, &mut bounds,
        );
        PackedTileMesh {
            opaque_pages, trans_pages, product_ids, product_colors,
            missing_product_ids: Vec::new(), failed_product_ids, new_protos, inst_groups,
            bounds, flat_triangles, instance_count,
        }
    }
}

/// Pack instanced occurrences, deduplicating prototypes by 64-bit content hash
/// (`built_proto_hashes` interleaved `[lo, hi]` pairs) rather than file-local ID.
fn pack_tile_instances(
    mapped_cache: &SharedMappedItemCache,
    raw_occurrences: &[RawInstanceOccurrence],
    built_proto_hashes: &[u32],
    eff_rtc: [f64; 3],
    tile_origin_yup: [f64; 3],
    bounds: &mut Bounds3,
) -> (Vec<PackedPrototype>, Vec<PackedInstancedGroup>, u32) {
    let mut seen_hashes: FxHashSet<u64> = built_proto_hashes
        .chunks_exact(2)
        .map(|p| u64::from(p[0]) | (u64::from(p[1]) << 32))
        .collect();
    let (mut new_protos, mut group_bounds, mut inst_groups) = (Vec::new(), Vec::new(), Vec::new());
    let mut rep_to_group: FxHashMap<u32, u32> = FxHashMap::default();
    let mut instance_count: u32 = 0;

    let guard = mapped_cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    for occ in raw_occurrences {
        let rep_id = occ.rep_identity as u32;
        let Some(src_mesh) = guard.get(&rep_id) else { continue; };
        if src_mesh.positions.is_empty() || src_mesh.indices.is_empty() { continue; }
        let grp_idx = match rep_to_group.get(&rep_id) {
            Some(&idx) => idx as usize,
            None => {
                let packed = pack_canonical_prototype(rep_id, &src_mesh.positions, &src_mesh.normals, &src_mesh.indices);
                let hash64 = u64::from(packed.content_hash_lo) | (u64::from(packed.content_hash_hi) << 32);
                let idx = inst_groups.len();
                group_bounds.push((packed.local_min, packed.local_max));
                inst_groups.push(PackedInstancedGroup {
                    rep_map_id: rep_id, content_hash_lo: packed.content_hash_lo,
                    content_hash_hi: packed.content_hash_hi, instances: Vec::new(),
                });
                rep_to_group.insert(rep_id, idx as u32);
                if seen_hashes.insert(hash64) { new_protos.push(packed); }
                idx
            }
        };
        let rows = zup_world_to_yup_tile_rows(&occ.world_transform, src_mesh.origin, eff_rtc, tile_origin_yup);
        let (lmin, lmax) = group_bounds[grp_idx];
        bounds.expand_transformed_box(&rows, tile_origin_yup, lmin, lmax);
        append_instance_record(&mut inst_groups[grp_idx].instances, &rows, pack_rgba8(occ.color), occ.express_id);
        instance_count += 1;
    }
    (new_protos, inst_groups, instance_count)
}

#[cfg(test)]
#[path = "unbounded_mesh_tests.rs"]
mod tests;
