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
use super::unbounded_mesh_wire::{tile_mesh_to_js, PackedTileMesh};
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
use rustc_hash::{FxHashMap, FxHashSet};
use std::borrow::Cow;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

const OPAQUE_ALPHA_CUTOFF: f32 = 0.99;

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
    /// active `SparseSource` arena (returns 0 if no sparse session is active).
    #[wasm_bindgen(js_name = sparseInstallFiltered)]
    pub fn sparse_install_filtered(&self, chunk: &[u8], wanted_ids: &[u32]) -> u32 {
        if wanted_ids.is_empty() || chunk.is_empty() {
            return 0;
        }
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
        if triples.is_empty() {
            return 0;
        }
        self.with_sparse(|session| {
            session.source.install(&triples, chunk);
            triples.len() as u32
        })
        .unwrap_or(0)
    }

    /// Mesh one leaf tile (or sub-batch of `<= 256` products) from the active
    /// `SparseSource` arena into compact WebGPU-ready pages + instanced records.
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
        known_rep_map_ids: &[u32], built_rep_map_ids: &[u32],
    ) -> Result<JsValue, JsValue> {
        let mesh = self
            .mesh_unbounded_tile_sparse_raw(
                product_ids, unit_scale, [rtc_x, rtc_y, rtc_z], needs_shift,
                [tile_origin_yup_x, tile_origin_yup_y, tile_origin_yup_z],
                void_keys, void_counts, void_values, style_ids, style_colors,
                plane_angle_to_radians, known_rep_map_ids, built_rep_map_ids,
            )
            .map_err(|msg| JsValue::from_str(&msg))?;
        Ok(tile_mesh_to_js(&mesh))
    }
}

impl IfcAPI {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn mesh_unbounded_tile_sparse_raw(
        &self,
        product_ids: &[u32], unit_scale: f64, rtc_zup: [f64; 3], needs_shift: bool,
        tile_origin_yup: [f64; 3],
        void_keys: &[u32], void_counts: &[u32], void_values: &[u32],
        style_ids: &[u32], style_colors: &[u8],
        plane_angle_to_radians: Option<f64>,
        known_rep_map_ids: &[u32], built_rep_map_ids: &[u32],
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
            plane_angle_to_radians, known_rep_map_ids, built_rep_map_ids,
        );
        mesh.missing_product_ids = missing_product_ids;
        self.with_sparse(|session| session.active_index = None);
        Ok(mesh)
    }

    #[allow(clippy::too_many_arguments)]
    fn run_unbounded_tile_mesh(
        &self,
        content: &[u8], sparse_index: Arc<ifc_lite_core::SparseIndex>, jobs: &[JobSpan],
        unit_scale: f64, rtc_zup: [f64; 3], needs_shift: bool, tile_origin_yup: [f64; 3],
        void_keys: &[u32], void_counts: &[u32], void_values: &[u32],
        style_ids: &[u32], style_colors: &[u8],
        plane_angle_to_radians: Option<f64>,
        known_rep_map_ids: &[u32], built_rep_map_ids: &[u32],
    ) -> PackedTileMesh {
        let mut decoder = EntityDecoder::with_sparse_index(content, sparse_index).with_strict_reals();
        let angle = plane_angle_to_radians.unwrap_or(std::f64::consts::PI / 180.0);
        decoder.seed_unit_scales(unit_scale, angle);
        decoder.reserve_cache(jobs.len() * 2);

        // Scan the active sparse arena with the canonical prepass resolver so
        // authored IfcStyledItem colors, IfcRelAssociatesMaterial chains,
        // IfcIndexedColourMaps, and arena voids match native/browser parity.
        let mut spans = PrepassSpans::default();
        let mut arena_scan = EntityScanner::new_at(content, 0);
        while let Some((id, kw, start, end)) = arena_scan.next_entity() {
            spans.stash(kw, id, start, end);
        }
        let mut resolved = resolve_prepass(
            &spans,
            &mut decoder,
            ResolveOptions {
                collect_indexed_colour_full: true,
                defer_attached_styles: false,
            },
        );

        let extra_voids = ifc_lite_processing::prepass::voids_from_flat(
            void_keys, void_counts, void_values,
        );
        for (host, openings) in extra_voids {
            let dst = resolved.void_index.entry(host).or_default();
            for op in openings {
                if !dst.contains(&op) {
                    dst.push(op);
                }
            }
        }
        let void_index = Arc::new(resolved.void_index);

        let extra_styles =
            ifc_lite_processing::prepass::style_colors_from_flat(style_ids, style_colors);
        for (gid, color) in extra_styles {
            resolved
                .geometry_style_index
                .insert(gid, GeometryStyleInfo::from_color(color));
        }
        let style_colors_map: FxHashMap<u32, [f32; 4]> = resolved
            .geometry_style_index
            .iter()
            .map(|(&id, info)| (id, info.color))
            .collect();
        let split_guard_ids = indexed_colour_split_guard_ids(&resolved.indexed_colour_full);
        let indexed_colour_full = Arc::new(resolved.indexed_colour_full);
        let element_material_colors = Arc::new(resolved.element_material_colors);
        crate::api::content_lifetime::discard(&self.content.cached_texture_index);
        let texture_index = self.get_or_build_texture_index(content, &mut decoder);

        // Arm don't-bake instancing for ALL known IfcRepresentationMaps EVEN under
        // RTC shifts and at count == 1 per tile.
        let instance_plan: Option<MappedInstancePlan> = if known_rep_map_ids.is_empty() {
            None
        } else {
            let mut plan = FxHashMap::default();
            for &rm_id in known_rep_map_ids {
                // Template item id `0` never matches a real IfcMappedItem, so every
                // occurrence uses the canonical shared mesh in `mapped_cache`.
                plan.insert(rm_id, (1000u32, 0u32));
            }
            Some(Arc::new(plan))
        };

        let mapped_cache: SharedMappedItemCache = GeometryRouter::new_mapped_item_cache();
        let caches = ifc_lite_processing::execution::RouterCaches {
            brep_signatures: GeometryRouter::new_brep_signature_cache(),
            items: GeometryRouter::new_dedup_cache(),
            mapped_items: Arc::clone(&mapped_cache),
        };
        let eff_rtc = if needs_shift { rtc_zup } else { [0.0; 3] };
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
            split_guard_ids.as_ref(),
        );
        // Disable batch-local first-occurrence flattening so every occurrence
        // (even count == 1 in a leaf tile) instances against `mapped_cache`.
        router.set_instancing_batch_local(false);

        let ctx = self.content.production_model.snapshot(OwnedMeshProductionData {
            void_index,
            geometry_style_index: Arc::new(resolved.geometry_style_index),
            indexed_colour_full,
            element_material_colors,
            texture_index,
            site_local_rotation: None,
        });
        let opts = MeshProductionOptions::default();

        let mut opaque_pages: Vec<PackedPage> = Vec::new();
        let mut trans_pages: Vec<PackedPage> = Vec::new();
        let mut product_ids: Vec<u32> = Vec::new();
        let mut product_colors: Vec<u32> = Vec::new();
        let mut product_slot_map: FxHashMap<(u32, u32), u32> = FxHashMap::default();
        let mut bounds = Bounds3::empty();
        let mut raw_occurrences: Vec<ifc_lite_processing::RawInstanceOccurrence> = Vec::new();
        let mut flat_triangles: u32 = 0;

        for &span in jobs {
            let Ok(entity) = decode_job(&mut decoder, span, SchedulerPolicy::PerBatch) else {
                continue;
            };
            let ifc_type = job_type(&entity, content, span, None);
            let (element_color, element_source) = if !style_colors_map.is_empty() {
                match crate::api::styling::resolve_element_style(&entity, &style_colors_map, &mut decoder) {
                    Some((c, src)) => (Some(c), src),
                    None => (None, StyleSource::Unavailable),
                }
            } else {
                (None, StyleSource::Unavailable)
            };
            let job = ElementMeshJob {
                id: span.id,
                ifc_type,
                entity: &entity,
                kind: ElementJobKind::Product,
                element_color,
                metadata: None,
            };
            let Ok(produced) = produce_element_meshes_owned_styled(
                &job, element_source, &ctx, &opts, &mut decoder, &router,
            ) else {
                continue;
            };
            let (produced, _, _) = produced.into_parts();
            raw_occurrences.extend(produced.instance_occurrences);
            for mesh in produced.meshes {
                if mesh.positions.is_empty() || mesh.indices.is_empty() {
                    continue;
                }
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
                    &mesh.positions, &mesh.normals, &mesh.indices, prod_slot,
                    tile_origin_yup, target_pages, &mut bounds,
                );
            }
        }

        // Pack canonical prototypes (for repMaps not yet built) + 56 B instances.
        let built_set: FxHashSet<u32> = built_rep_map_ids.iter().copied().collect();
        let mut new_protos: Vec<PackedPrototype> = Vec::new();
        let mut proto_bounds: FxHashMap<u32, ([f32; 3], [f32; 3])> = FxHashMap::default();
        let mut inst_by_rep: FxHashMap<u32, Vec<u8>> = FxHashMap::default();
        let mut emitted_proto_ids: FxHashSet<u32> = FxHashSet::default();
        let mut instance_count: u32 = 0;

        {
            let guard = mapped_cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            for occ in &raw_occurrences {
                let rep_id = occ.rep_identity as u32;
                let Some(src_mesh) = guard.get(&rep_id) else { continue; };
                if src_mesh.positions.is_empty() || src_mesh.indices.is_empty() {
                    continue;
                }
                if let std::collections::hash_map::Entry::Vacant(e) = proto_bounds.entry(rep_id) {
                    let packed = pack_canonical_prototype(
                        rep_id, &src_mesh.positions, &src_mesh.normals, &src_mesh.indices,
                    );
                    e.insert((packed.local_min, packed.local_max));
                    if !built_set.contains(&rep_id) && emitted_proto_ids.insert(rep_id) {
                        new_protos.push(packed);
                    }
                }
                let rows = zup_world_to_yup_tile_rows(&occ.world_transform, eff_rtc, tile_origin_yup);
                if let Some(&(lmin, lmax)) = proto_bounds.get(&rep_id) {
                    bounds.expand_transformed_box(&rows, tile_origin_yup, lmin, lmax);
                }
                let buf = inst_by_rep.entry(rep_id).or_default();
                append_instance_record(buf, &rows, pack_rgba8(occ.color), occ.express_id);
                instance_count += 1;
            }
        }

        PackedTileMesh {
            opaque_pages,
            trans_pages,
            product_ids,
            product_colors,
            missing_product_ids: Vec::new(),
            new_protos,
            inst_by_rep,
            bounds,
            flat_triangles,
            instance_count,
        }
    }
}

#[cfg(test)]
#[path = "unbounded_mesh_tests.rs"]
mod tests;
