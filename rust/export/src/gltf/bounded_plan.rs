// SPDX-License-Identifier: MPL-2.0
//! Pass 1 collection and grouping plan for bounded-memory single-GLB export.

use std::sync::Arc;

use rustc_hash::{FxHashMap, FxHashSet};

use ifc_lite_core::EntityIndex;
use ifc_lite_processing::{build_entity_index_parallel, process, MeshCoordinateSpace};

use crate::material_key::MaterialKey;

use super::bounded_emit::assemble_bounded_plan;
use super::bounded_write::{BoundedGlbPlan, Retention, StreamedMeshMeta};
use super::finish::{with_finishes, OnFinishedBatch, SparseFinishes};
use super::material::{geom_color_key, FlatKey};
use super::matrix::{affine_inverse, compose_world_meta};
use super::nodes::{bounds_midpoint, site_restore};
use super::options::{GltfOptions, GltfStats, VisibilityFilter};
use super::streaming::streamed_request;

/// Projected size of the single-GLB export for a model, computed from pass 1
/// only (no output allocation) — issue #1516. A caller uses it to pick single
/// GLB vs multi-buffer glTF ([`super::export_gltf_streaming`]) WITHOUT the historical
/// "attempt the GLB, catch the 4 GiB panic, re-run as multi-buffer" dance.
#[derive(Debug, Clone, Copy)]
pub struct GlbSizeProjection {
    /// Projected total GLB container size in bytes (padded JSON + padded BIN +
    /// chunk headers). Exact when it fits; a lower bound once oversize (the
    /// truncated buffer numbers in the discarded JSON make it marginally short).
    pub total_bytes: u64,
    /// Projected BIN payload (positions + normals + indices), the value checked
    /// against the glTF 4 GiB per-buffer limit. Always exact (u64, no truncation).
    pub bin_bytes: u64,
    /// `false` when the projected GLB would exceed the glTF 32-bit (4 GiB) limit
    /// — route to [`super::export_gltf_streaming`] (multi-buffer) instead.
    pub fits_single_glb: bool,
    /// Coverage of the projected export (post content-dedup mesh/vertex/tri counts).
    pub stats: GltfStats,
}

/// Geometry identity and material. A glTF material belongs to the mesh primitive.
pub(super) type RepBucket = (u128, MaterialKey);

/// What one shape does about being shared, decided before the emission loop
/// so it can read the template's placement while holding the occurrence's
/// mutably.
///
/// Per bucket rather than per occurrence. The same plan indexed by mesh is
/// 208 bytes on every member of every group: on the 1 GB file's 151,282
/// occurrences that is 31 MB, which is what the whole plan costs in the
/// first place, on the path that exists to bound memory. A per-mesh plan
/// would also invert the template's placement once per occurrence; per bucket
/// it is inverted once per shape.
pub(super) struct RepGroup {
    pub(super) first: usize,
    /// `affine_inverse` of the template's world placement, which maps its
    /// baked geometry back into the shape's own frame.
    pub(super) m_ref_inv: [f64; 16],
    pub(super) template_origin: [f64; 3],
}

pub(super) struct Pass1Data {
    pub(super) metas: Vec<StreamedMeshMeta>,
    pub(super) material_finishes: SparseFinishes,
    pub(super) reps: Vec<(u128, [f64; 16])>,
    pub(super) rep_of: FxHashMap<u32, u32>,
    pub(super) retention: Retention,
    pub(super) scene_center: [f64; 3],
    pub(super) space: MeshCoordinateSpace,
    pub(super) rtc_zup: [f64; 3],
    pub(super) site_zup: Option<Vec<f64>>,
}

pub(super) struct GroupingPlan {
    refused: FxHashSet<u128>,
    pub(super) rep_groups: FxHashMap<RepBucket, RepGroup>,
    pub(super) key_counts: FxHashMap<FlatKey, u32>,
}

impl GroupingPlan {
    pub(super) fn bucket_of(
        &self,
        mi: usize,
        m: &StreamedMeshMeta,
        reps: &[(u128, [f64; 16])],
        rep_of: &FxHashMap<u32, u32>,
        material_finishes: &SparseFinishes,
    ) -> Option<RepBucket> {
        rep_bucket_for(&self.refused, mi, m, reps, rep_of, material_finishes)
    }
}

fn rep_bucket_for(
    refused: &FxHashSet<u128>,
    mi: usize,
    m: &StreamedMeshMeta,
    reps: &[(u128, [f64; 16])],
    rep_of: &FxHashMap<u32, u32>,
    material_finishes: &SparseFinishes,
) -> Option<RepBucket> {
    let rid = reps[*rep_of.get(&(mi as u32))? as usize].0;
    if refused.contains(&rid) {
        return None;
    }
    Some((rid, MaterialKey::from_bits(m.color, material_finishes.bits_at(mi))))
}

/// Project the single-GLB size for `content` from pass 1 only — the world AABB +
/// per-mesh byte sizes the bounded assembler already computes — WITHOUT meshing
/// twice or allocating the output (#1516). Lets a caller pick single GLB vs
/// multi-buffer glTF up front. Meshes the model once (the price of an exact size).
pub fn project_glb_size(content: &[u8], opts: &GltfOptions) -> GlbSizeProjection {
    project_glb_size_impl(content, opts, None)
}

/// Shared-index [`project_glb_size`] (see [`super::try_export_glb_streaming_bounded_with_index`]).
pub fn project_glb_size_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> GlbSizeProjection {
    project_glb_size_impl(content, opts, Some(index))
}

fn project_glb_size_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> GlbSizeProjection {
    let index = index.or_else(|| Some(Arc::new(build_entity_index_parallel(content))));
    let plan = plan_bounded_glb(content, opts, index, 0);
    GlbSizeProjection {
        total_bytes: plan.total,
        bin_bytes: plan.bin_total,
        fits_single_glb: plan.bin_total <= u32::MAX as u64 && plan.total <= u32::MAX as u64,
        stats: plan.stats,
    }
}

/// Pass 1 of the bounded assembler: mesh the model once to gather per-mesh
/// metadata + the world AABB, build the complete glTF JSON, and compute the exact
/// output sizes — returning a [`BoundedGlbPlan`] the caller either writes
/// ([`super::bounded_write::write_bounded_glb`]) or inspects for size ([`project_glb_size`]).
/// Does NOT assert the 4 GiB limits; the caller decides (panic vs typed error).
pub(super) fn plan_bounded_glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    retain_budget: u64,
) -> BoundedGlbPlan {
    // A shared `index` (when present) is injected into BOTH passes' request
    // so neither re-scans `content` for its entity index (#1516).
    let pass1 = collect_pass1(content, opts, index, retain_budget);
    let grouping = build_grouping_plan(&pass1);
    assemble_bounded_plan(opts, pass1, grouping)
}

fn local_bounds(positions: &[f32]) -> ([f32; 3], [f32; 3]) {
    let mut lmin = [f32::INFINITY; 3];
    let mut lmax = [f32::NEG_INFINITY; 3];
    for p in positions.chunks_exact(3) {
        for (k, &v) in p.iter().enumerate() {
            if v < lmin[k] {
                lmin[k] = v;
            }
            if v > lmax[k] {
                lmax[k] = v;
            }
        }
    }
    (lmin, lmax)
}

fn collect_pass1(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    retain_budget: u64,
) -> Pass1Data {
    let filter = VisibilityFilter::new(opts);
    let mut yscratch = crate::frame::YUpScratch::new();
    // Intern IFC type names so each distinct type is heap-allocated once, not per mesh.
    let mut type_intern: FxHashMap<String, Arc<str>> = FxHashMap::default();
    let mut metas: Vec<StreamedMeshMeta> = Vec::new();
    let mut material_finishes = SparseFinishes::default();
    let mut reps: Vec<(u128, [f64; 16])> = Vec::new();
    let mut rep_of: FxHashMap<u32, u32> = FxHashMap::default();
    let mut retention = Retention::new(retain_budget);
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    // Pass 1's result carries `site_transform` and the RTC offset. Dropping it
    // is why this path kept emitting the site-local frame after the plain path
    // stopped, so the same file moved when it grew past the streaming
    // threshold.
    let meta_result = process(
        content,
        &with_finishes(streamed_request(opts, &index)),
        &mut OnFinishedBatch::new(|batch, finishes| {
            for (i, m) in batch.iter().enumerate() {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(&mut yscratch, &m.positions, &m.normals, &m.indices, m.origin);
                let y = &yscratch;
                // Same geometry-sanity gate as `view_ok` on the in-memory path.
                if y.indices.is_empty()
                    || y.positions.len() < 9
                    || !y.positions.len().is_multiple_of(3)
                    || y.normals.len() != y.positions.len()
                {
                    continue;
                }
                let (lmin, lmax) = local_bounds(&y.positions);
                // World AABB from the local bbox: `x as f64` is exact and the fold
                // is order-independent, so this equals the in-memory per-vertex fold.
                for k in 0..3 {
                    wmin[k] = wmin[k].min(lmin[k] as f64 + y.origin[k]);
                    wmax[k] = wmax[k].max(lmax[k] as f64 + y.origin[k]);
                }
                // Intern: clone the String key only the first time a type is seen; every
                // later mesh of that type just bumps the shared Arc<str> refcount.
                let ifc_type = match type_intern.get(m.ifc_type.as_str()) {
                    Some(a) => a.clone(),
                    None => {
                        let a: Arc<str> = Arc::from(m.ifc_type.as_str());
                        type_intern.insert(m.ifc_type.clone(), a.clone());
                        a
                    }
                };
                // Shape identity and this occurrence's composed world
                // placement, for meshes the geometry engine says are provably
                // shareable. `canonical_transform` marks the rotation-
                // normalized tier, where a template is congruent rather than
                // identical; the in-memory path refuses those groups and so
                // does this one.
                //
                // Beside `metas` rather than in it. An `InstanceMeta` is 424
                // bytes and one entry here is 160, which is what makes
                // rep-identity instancing affordable on the path that exists to
                // bound memory. Measured on a 1.05 GB model: about 30 MB of
                // plan against 680 MB of geometry not written (glTF 1.82 GB ->
                // 1.14 GB, peak RSS 6.02 GB -> 5.36 GB, same wall time).
                //
                // Out of the per-mesh struct for two reasons: only instanceable
                // meshes pay, and nothing reads it after planning, so it drops
                // instead of sitting beside the whole output buffer while pass
                // 2 writes it. (That 160 is this entry, not the per-mesh struct
                // -- `the_streamed_mesh_plan_stays_small` pins that separately
                // at 240, and it is 240 *because* this moved out.)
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
    let scene_center = if metas.is_empty() {
        [0.0, 0.0, 0.0]
    } else {
        bounds_midpoint(wmin, wmax)
    };
    let (space, rtc_zup, site_zup) = site_restore(&meta_result);
    Pass1Data { metas, material_finishes, reps, rep_of, retention, scene_center, space, rtc_zup, site_zup }
}

fn build_grouping_plan(pass1: &Pass1Data) -> GroupingPlan {
    // Rep identities whose occurrences disagree about shape size. Resolved
    // before any bucketing, because one disagreeing member refuses the whole
    // identity and it may be the last one seen.
    //
    // This is `collate_refs`' policy, arrived at the hard way. Keying the
    // bucket on size instead shares more -- on one 1 GB file, 532 rep groups of
    // 87,393 hold an occurrence clipped to a different vertex count, and
    // between them 22,343 of the 151,282 occurrences. But the collator's
    // refusal is a safety property rather than an oversight: `rep_identity` is
    // only the RepresentationMap entity id for a mapped item, so two
    // occurrences of one map clipped differently that land on the same vertex
    // and index counts are a group whose members are not one shape.
    // Sub-bucketing by size hands one of them the other's geometry, silently.
    // Refusing costs sharing; the other way costs correctness. What it costs,
    // measured on a 342 MB model: 34.5 MB of glTF instead of 25.0 MB, against
    // 108 MB with no instancing at all.
    //
    // This aligns the size rule with the collator, and it does not make the two
    // paths identical: the in-memory one refuses a whole group where any
    // occurrence has no instance side-channel, and this one drops that
    // occurrence and keeps the rest. See
    // `the_bounded_path_shares_at_least_as_much`, which pins that difference.
    //
    // The other difference, and it is a KNOWN GAP (#3666 follow-up): the
    // in-memory path additionally reconstructs each occurrence from
    // `(template, rel)` and compares it against that occurrence's own baked
    // vertices (`ifc_lite_geometry::instancing::verify_pairing`), so a
    // same-count rep_identity COLLISION is caught there and falls back to
    // flat. This path cannot run that check as written: it holds a plan, not
    // geometry — `retain_emitted_meshes: false` is the whole reason it bounds
    // memory — so nothing here has an occurrence's vertices to compare. Closing
    // it needs a streaming variant that retains one template's vertices per live
    // rep group and verifies each later occurrence as it streams past, which is
    // a memory-budget decision of its own, not a drop-in of the same call.
    let refused: FxHashSet<u128> = {
        let mut seen: FxHashMap<u128, (u32, u32)> = FxHashMap::default();
        let mut bad: FxHashSet<u128> = FxHashSet::default();
        for (i, meta) in pass1.metas.iter().enumerate() {
            let Some(&slot) = pass1.rep_of.get(&(i as u32)) else { continue };
            let rid = pass1.reps[slot as usize].0;
            match seen.get(&rid) {
                None => {
                    seen.insert(rid, (meta.nverts, meta.nidx));
                }
                Some(&size) if size != (meta.nverts, meta.nidx) => {
                    bad.insert(rid);
                }
                Some(_) => {}
            }
        }
        bad
    };
    let rep_groups: FxHashMap<RepBucket, RepGroup> = {
        let mut counts: FxHashMap<RepBucket, (usize, u32)> = FxHashMap::default();
        for (i, meta) in pass1.metas.iter().enumerate() {
            let Some(bucket) =
                rep_bucket_for(&refused, i, meta, &pass1.reps, &pass1.rep_of, &pass1.material_finishes)
            else {
                continue;
            };
            let e = counts.entry(bucket).or_insert((i, 0));
            e.1 += 1;
        }
        counts
            .into_iter()
            .filter(|&(_, (_, n))| n >= 2)
            .filter_map(|(bucket, (first, _))| {
                // A singular placement has no inverse, so the shape cannot be
                // recovered from its baked form and the bucket stays flat.
                let m_ref = pass1.reps[*pass1.rep_of.get(&(first as u32))? as usize].1;
                let m_ref_inv = affine_inverse(&m_ref)?;
                Some((
                    bucket,
                    RepGroup { first, m_ref_inv, template_origin: pass1.metas[first].origin },
                ))
            })
            .collect()
    };
    // Content-dedup over the flat remainder only. A rep-grouped mesh never
    // reads or writes `shared_cache`, so counting it here would make the sole
    // flat member of its key look shared: it would emit local geometry and a
    // node translation instead of the baked singleton, and write a cache entry
    // nothing reads. The in-memory twin counts the remainder, so this matches
    // rather than diverges from it.
    let mut key_counts: FxHashMap<FlatKey, u32> = FxHashMap::default();
    for (i, meta) in pass1.metas.iter().enumerate() {
        if rep_bucket_for(&refused, i, meta, &pass1.reps, &pass1.rep_of, &pass1.material_finishes)
            .is_some_and(|b| rep_groups.contains_key(&b))
        {
            continue;
        }
        *key_counts.entry((meta.key, pass1.material_finishes.bits_at(i))).or_insert(0) += 1;
    }
    GroupingPlan { refused, rep_groups, key_counts }
}
