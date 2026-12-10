// SPDX-License-Identifier: MPL-2.0
//! Pass 1A of the bounded single-GLB exporter: streaming metadata collection,
//! rep-identity grouping, and flat content-hash multiplicity counts.

use std::sync::Arc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::material_key::MaterialKey;
use ifc_lite_core::EntityIndex;
use ifc_lite_processing::{process, ProcessingResult};

use super::bounded::{streamed_request, Retention, StreamedMeshMeta};
use super::finish::{with_finishes, OnFinishedBatch, SparseFinishes};
use super::material::{geom_color_key, FlatKey};
use super::matrix::{affine_inverse, compose_world_meta};
use super::nodes::bounds_midpoint;
use super::options::{GltfOptions, VisibilityFilter};

/// Geometry identity and material. A glTF material belongs to the mesh primitive.
pub(super) type RepBucket = (u128, MaterialKey);

pub(super) struct RepGroup {
    pub(super) first: usize,
    pub(super) m_ref_inv: [f64; 16],
    pub(super) template_origin: [f64; 3],
}

pub(super) struct CollectedMetadata {
    pub(super) meta_result: ProcessingResult,
    pub(super) metas: Vec<StreamedMeshMeta>,
    pub(super) material_finishes: SparseFinishes,
    pub(super) reps: Vec<(u128, [f64; 16])>,
    pub(super) rep_of: FxHashMap<u32, u32>,
    pub(super) retention: Retention,
    pub(super) scene_center: [f64; 3],
}

/// Stage 1: stream the model once to collect per-mesh metadata, world AABB,
/// rep-identity candidates, and optional retained shapes within `retain_budget`.
pub(super) fn collect_bounded_metadata(
    content: &[u8],
    opts: &GltfOptions,
    index: &Option<Arc<EntityIndex>>,
    retain_budget: u64,
) -> CollectedMetadata {
    let filter = VisibilityFilter::new(opts);
    let mut yscratch = crate::frame::YUpScratch::new();
    let mut type_intern: FxHashMap<String, Arc<str>> = FxHashMap::default();
    let mut metas: Vec<StreamedMeshMeta> = Vec::new();
    let mut material_finishes = SparseFinishes::default();
    let mut reps: Vec<(u128, [f64; 16])> = Vec::new();
    let mut rep_of: FxHashMap<u32, u32> = FxHashMap::default();
    let mut retention = Retention::new(retain_budget);
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];

    let meta_result = process(
        content,
        &with_finishes(streamed_request(opts, index)),
        &mut OnFinishedBatch::new(|batch, finishes| {
            for (i, m) in batch.iter().enumerate() {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(
                    &mut yscratch,
                    &m.positions,
                    &m.normals,
                    &m.indices,
                    m.origin,
                );
                let y = &yscratch;
                if y.indices.is_empty()
                    || y.positions.len() < 9
                    || !y.positions.len().is_multiple_of(3)
                    || y.normals.len() != y.positions.len()
                {
                    continue;
                }
                let mut lmin = [f32::INFINITY; 3];
                let mut lmax = [f32::NEG_INFINITY; 3];
                for p in y.positions.chunks_exact(3) {
                    for (k, &v) in p.iter().enumerate() {
                        if v < lmin[k] {
                            lmin[k] = v;
                        }
                        if v > lmax[k] {
                            lmax[k] = v;
                        }
                    }
                }
                for k in 0..3 {
                    wmin[k] = wmin[k].min(lmin[k] as f64 + y.origin[k]);
                    wmax[k] = wmax[k].max(lmax[k] as f64 + y.origin[k]);
                }
                let ifc_type = match type_intern.get(m.ifc_type.as_str()) {
                    Some(a) => a.clone(),
                    None => {
                        let a: Arc<str> = Arc::from(m.ifc_type.as_str());
                        type_intern.insert(m.ifc_type.clone(), a.clone());
                        a
                    }
                };
                let instanceable = m
                    .instance
                    .as_ref()
                    .filter(|i| i.instanceable && i.canonical_transform.is_none());
                if let Some(inst) = instanceable {
                    rep_of.insert(metas.len() as u32, reps.len() as u32);
                    reps.push((inst.rep_identity, compose_world_meta(inst)));
                }
                let key = geom_color_key(&y.positions, &y.normals, &y.indices, m.color);
                material_finishes.record(metas.len(), m.color, finishes[i]);
                metas.push(StreamedMeshMeta {
                    express_id: m.express_id,
                    ifc_type,
                    global_id: m.global_id.clone(),
                    color: m.color,
                    origin: y.origin,
                    nverts: (y.positions.len() / 3) as u32,
                    nidx: y.indices.len() as u32,
                    local_min: lmin,
                    local_max: lmax,
                    key,
                    write: None,
                });
                retention.keep(key, y);
            }
        }),
    );
    let scene_center = if metas.is_empty() { [0.0, 0.0, 0.0] } else { bounds_midpoint(wmin, wmax) };
    CollectedMetadata { meta_result, metas, material_finishes, reps, rep_of, retention, scene_center }
}

/// Stage 2: refuse rep-identities whose occurrences disagree on vertex/index counts,
/// build invertible rep-identity groups, and count content-hash repeats over the flat remainder.
pub(super) fn build_rep_and_flat_groups(
    metas: &[StreamedMeshMeta],
    material_finishes: &SparseFinishes,
    reps: &[(u128, [f64; 16])],
    rep_of: &FxHashMap<u32, u32>,
) -> (FxHashSet<u128>, FxHashMap<RepBucket, RepGroup>, FxHashMap<FlatKey, u32>) {
    let mut seen: FxHashMap<u128, (u32, u32)> = FxHashMap::default();
    let mut refused: FxHashSet<u128> = FxHashSet::default();
    for (i, meta) in metas.iter().enumerate() {
        let Some(&slot) = rep_of.get(&(i as u32)) else { continue };
        let rid = reps[slot as usize].0;
        match seen.get(&rid) {
            None => {
                seen.insert(rid, (meta.nverts, meta.nidx));
            }
            Some(&size) if size != (meta.nverts, meta.nidx) => {
                refused.insert(rid);
            }
            Some(_) => {}
        }
    }

    let bucket_of = |mi: usize, m: &StreamedMeshMeta| -> Option<RepBucket> {
        let rid = reps[*rep_of.get(&(mi as u32))? as usize].0;
        if refused.contains(&rid) {
            return None;
        }
        Some((rid, MaterialKey::from_bits(m.color, material_finishes.bits_at(mi))))
    };

    let mut counts: FxHashMap<RepBucket, (usize, u32)> = FxHashMap::default();
    for (i, meta) in metas.iter().enumerate() {
        let Some(bucket) = bucket_of(i, meta) else { continue };
        let e = counts.entry(bucket).or_insert((i, 0));
        e.1 += 1;
    }
    let rep_groups: FxHashMap<RepBucket, RepGroup> = counts
        .into_iter()
        .filter(|&(_, (_, n))| n >= 2)
        .filter_map(|(bucket, (first, _))| {
            let m_ref = reps[*rep_of.get(&(first as u32))? as usize].1;
            let m_ref_inv = affine_inverse(&m_ref)?;
            Some((bucket, RepGroup { first, m_ref_inv, template_origin: metas[first].origin }))
        })
        .collect();

    let mut key_counts: FxHashMap<FlatKey, u32> = FxHashMap::default();
    for (i, meta) in metas.iter().enumerate() {
        if bucket_of(i, meta).is_some_and(|b| rep_groups.contains_key(&b)) {
            continue;
        }
        *key_counts.entry((meta.key, material_finishes.bits_at(i))).or_insert(0) += 1;
    }
    (refused, rep_groups, key_counts)
}
