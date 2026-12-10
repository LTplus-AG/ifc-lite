// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Compact leaf-tile sparse meshing for `?perf.unbounded=1`.
//!
//! Runs the exact canonical `produce_element_meshes_owned_styled` kernel over
//! the worker's bounded `SparseSource` arena, preserving cross-file
//! `IfcRepresentationMap` instancing EVEN under RTC shifts and at `count == 1`
//! per leaf tile, and packs outputs directly into 20 B/vertex `u16`-indexed
//! flat pages + 16 B/vertex canonical prototypes + 56 B instance records.

use super::unbounded_mesh_pack::{
    append_flat_mesh_paged, append_instance_record, pack_canonical_prototype, pack_rgba8,
    zup_world_to_yup_tile_rows, Bounds3, PackedPage, PackedPrototype,
};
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
use ifc_lite_processing::style::GeometryStyleInfo;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;
use wasm_bindgen::prelude::*;

const OPAQUE_ALPHA_CUTOFF: f32 = 0.99;

#[wasm_bindgen]
impl IfcAPI {
    /// Complete per-tile cleanup for unbounded tile meshers (Opus B1 & B2):
    /// drops ALL derived content slots and diagnostics while keeping only the
    /// sparse arena preamble.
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
    /// records whose `expressId` appears in sorted `wanted_ids` directly into
    /// the active `SparseSource` arena (zero JS STEP parsing, 64-bit safe).
    #[wasm_bindgen(js_name = sparseInstallFiltered)]
    pub fn sparse_install_filtered(&self, chunk: &[u8], wanted_ids: &[u32]) -> u32 {
        if wanted_ids.is_empty() || chunk.is_empty() {
            return 0;
        }
        let mut triples: Vec<(u32, usize, usize)> = Vec::new();
        let mut scanner = EntityScanner::new_at(chunk, 0);
        while let Some((id, _kw, start, end)) = scanner.next_entity() {
            if wanted_ids.binary_search(&id).is_ok() {
                triples.push((id, start, end.saturating_sub(start)));
            }
        }
        let installed = triples.len() as u32;
        if installed > 0 {
            self.with_sparse(|session| session.source.install(&triples, chunk));
        }
        installed
    }

    /// Mesh one leaf tile (or sub-batch of `<= 256` products) from the active
    /// `SparseSource` arena into compact WebGPU-ready pages + instanced records.
    #[wasm_bindgen(js_name = meshUnboundedTileSparse)]
    #[allow(clippy::too_many_arguments)]
    pub fn mesh_unbounded_tile_sparse(
        &self,
        product_ids: &[u32],
        unit_scale: f64,
        rtc_x: f64,
        rtc_y: f64,
        rtc_z: f64,
        needs_shift: bool,
        tile_origin_yup_x: f64,
        tile_origin_yup_y: f64,
        tile_origin_yup_z: f64,
        void_keys: &[u32],
        void_counts: &[u32],
        void_values: &[u32],
        style_ids: &[u32],
        style_colors: &[u8],
        plane_angle_to_radians: Option<f64>,
        known_rep_map_ids: &[u32],
        built_rep_map_ids: &[u32],
    ) -> Result<JsValue, JsValue> {
        let prepared = self
            .with_sparse(|session| {
                let index = session.source.index();
                let mut jobs = Vec::with_capacity(product_ids.len());
                for &id in product_ids {
                    if let Some((start, end)) = index.peek(id) {
                        jobs.push(JobSpan { id, start, end });
                    }
                }
                session.active_index = Some(Arc::clone(&index));
                (session.source.bytes(), index, jobs)
            })
            .ok_or_else(|| JsValue::from_str("meshUnboundedTileSparse: no active sparse session"))?;
        let (bytes, sparse_index, jobs) = prepared;

        let res = self.run_unbounded_tile_mesh(
            &bytes,
            sparse_index,
            &jobs,
            unit_scale,
            [rtc_x, rtc_y, rtc_z],
            needs_shift,
            [tile_origin_yup_x, tile_origin_yup_y, tile_origin_yup_z],
            void_keys,
            void_counts,
            void_values,
            style_ids,
            style_colors,
            plane_angle_to_radians,
            known_rep_map_ids,
            built_rep_map_ids,
        );
        self.with_sparse(|session| session.active_index = None);
        res
    }
}

impl IfcAPI {
    #[allow(clippy::too_many_arguments)]
    fn run_unbounded_tile_mesh(
        &self,
        content: &[u8],
        sparse_index: Arc<ifc_lite_core::SparseIndex>,
        jobs: &[JobSpan],
        unit_scale: f64,
        rtc_zup: [f64; 3],
        needs_shift: bool,
        tile_origin_yup: [f64; 3],
        void_keys: &[u32],
        void_counts: &[u32],
        void_values: &[u32],
        style_ids: &[u32],
        style_colors: &[u8],
        plane_angle_to_radians: Option<f64>,
        known_rep_map_ids: &[u32],
        built_rep_map_ids: &[u32],
    ) -> Result<JsValue, JsValue> {
        let mut decoder = EntityDecoder::with_sparse_index(content, sparse_index).with_strict_reals();
        let angle = plane_angle_to_radians.unwrap_or(std::f64::consts::PI / 180.0);
        decoder.seed_unit_scales(unit_scale, angle);
        decoder.reserve_cache(jobs.len() * 2);

        // Fresh per-tile maps (no stale cross-tile cache collisions — fixes B2).
        let void_index = Arc::new(ifc_lite_processing::prepass::voids_from_flat(
            void_keys, void_counts, void_values,
        ));
        let style_colors_map =
            ifc_lite_processing::prepass::style_colors_from_flat(style_ids, style_colors);
        let style_info_map: FxHashMap<u32, GeometryStyleInfo> = style_colors_map
            .iter()
            .map(|(&id, &c)| (id, GeometryStyleInfo::from_color(c)))
            .collect();
        let indexed_colour = self.get_or_build_indexed_colour_maps(content, &mut decoder);
        let texture_index = self.get_or_build_texture_index(content, &mut decoder);

        // Arm don't-bake instancing for ALL known IfcRepresentationMaps EVEN under
        // RTC shifts and at count == 1 per tile (fixes B3 and PR #13141).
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
        let router = build_router(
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
            indexed_colour.split_guard_ids.as_ref(),
        );

        let ctx = self.content.production_model.snapshot(OwnedMeshProductionData {
            void_index,
            geometry_style_index: Arc::new(style_info_map),
            indexed_colour_full: Arc::clone(&indexed_colour.maps),
            element_material_colors: Arc::default(),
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

        Ok(tile_mesh_to_js(
            &opaque_pages, &trans_pages, &product_ids, &product_colors,
            &new_protos, &inst_by_rep, &bounds, flat_triangles, instance_count,
        ))
    }
}

#[allow(clippy::too_many_arguments)]
fn tile_mesh_to_js(
    opaque_pages: &[PackedPage],
    trans_pages: &[PackedPage],
    product_ids: &[u32],
    product_colors: &[u32],
    new_protos: &[PackedPrototype],
    inst_by_rep: &FxHashMap<u32, Vec<u8>>,
    bounds: &Bounds3,
    flat_triangles: u32,
    instance_count: u32,
) -> JsValue {
    let pack_pages = |pages: &[PackedPage]| -> js_sys::Array {
        let arr = js_sys::Array::new_with_length(pages.len() as u32);
        for (i, p) in pages.iter().enumerate() {
            let o = js_sys::Object::new();
            crate::api::set_js_prop(&o, "vertices", &js_sys::Uint8Array::from(p.vertices.as_slice()));
            crate::api::set_js_prop(&o, "indices", &js_sys::Uint16Array::from(p.indices.as_slice()));
            crate::api::set_js_prop(&o, "vertexCount", &JsValue::from(p.vertex_count as u32));
            arr.set(i as u32, o.into());
        }
        arr
    };
    let protos_arr = js_sys::Array::new_with_length(new_protos.len() as u32);
    for (i, p) in new_protos.iter().enumerate() {
        let o = js_sys::Object::new();
        crate::api::set_js_prop(&o, "repMapId", &JsValue::from(p.rep_map_id));
        crate::api::set_js_prop(&o, "hashLo", &JsValue::from(p.content_hash_lo));
        crate::api::set_js_prop(&o, "hashHi", &JsValue::from(p.content_hash_hi));
        crate::api::set_js_prop(&o, "vertices", &js_sys::Uint8Array::from(p.vertices.as_slice()));
        crate::api::set_js_prop(&o, "indices", &js_sys::Uint32Array::from(p.indices.as_slice()));
        let lb = [p.local_min[0], p.local_min[1], p.local_min[2], p.local_max[0], p.local_max[1], p.local_max[2]];
        crate::api::set_js_prop(&o, "localBounds", &js_sys::Float32Array::from(lb.as_slice()));
        protos_arr.set(i as u32, o.into());
    }
    let inst_arr = js_sys::Array::new_with_length(inst_by_rep.len() as u32);
    for (i, (&rep_id, bytes)) in inst_by_rep.iter().enumerate() {
        let o = js_sys::Object::new();
        crate::api::set_js_prop(&o, "repMapId", &JsValue::from(rep_id));
        crate::api::set_js_prop(&o, "instances", &js_sys::Uint8Array::from(bytes.as_slice()));
        inst_arr.set(i as u32, o.into());
    }
    let root = js_sys::Object::new();
    crate::api::set_js_prop(&root, "opaquePages", &pack_pages(opaque_pages));
    crate::api::set_js_prop(&root, "transparentPages", &pack_pages(trans_pages));
    crate::api::set_js_prop(&root, "productIds", &js_sys::Uint32Array::from(product_ids));
    crate::api::set_js_prop(&root, "productColors", &js_sys::Uint32Array::from(product_colors));
    crate::api::set_js_prop(&root, "prototypes", &protos_arr);
    crate::api::set_js_prop(&root, "instancedGroups", &inst_arr);
    let b = if bounds.valid {
        [bounds.min[0], bounds.min[1], bounds.min[2], bounds.max[0], bounds.max[1], bounds.max[2]]
    } else {
        [0.0; 6]
    };
    crate::api::set_js_prop(&root, "bounds", &js_sys::Float64Array::from(b.as_slice()));
    crate::api::set_js_prop(&root, "hasBounds", &JsValue::from(bounds.valid));
    crate::api::set_js_prop(&root, "flatTriangles", &JsValue::from(flat_triangles));
    crate::api::set_js_prop(&root, "instanceCount", &JsValue::from(instance_count));
    root.into()
}
