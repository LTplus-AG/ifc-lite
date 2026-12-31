// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Content keys and template keys of the global instance plan.
//!
//! Most repetition in real models is not `IfcMappedItem`: it is elements whose
//! geometry items are structurally identical (identical direct solids). When
//! key planning is on, the streaming pre-pass hashes every job's geometry
//! items ([`ifc_lite_geometry::GeometryRouter::geometry_item_key`]), counts
//! each key over the jobs that host no opening, and plans every key at or
//! above the gate. The pre-pass plans in doubling stages ([`key_plan_stages`],
//! [`StagedKeyPlanner`]) so the first wave never waits on hashing the model.
//! Plan indices are dense, ordered by the stage at which a key reached the
//! gate, then by its smallest member id, so the plan depends on the file only,
//! never on batch size or worker count.
//!
//! A template key is a u64 (`hi`, `lo`):
//! - mapped source: `hi` = the `IfcRepresentationMap` id (top bit clear),
//!   `lo` = a hash of the sub-mesh's topology;
//! - content key: `hi` = [`KEY_PLAN_TAG`] | plan index, `lo` = the sub-mesh's
//!   pre-placement identity folded with its topology (see [`template_key`]).
//!
//! Both halves name the template's exact local geometry: two meshes that
//! share a key share their local topology, so one template serves both.

use rustc_hash::{FxHashMap, FxHashSet};
use std::ops::Range;

/// No plan for this job.
pub(super) const KEY_PLAN_NONE: u32 = u32::MAX;
/// High bit of a content-key template key (mapped-source keys are ids).
pub(super) const KEY_PLAN_TAG: u32 = 0x8000_0000;
/// Sub-meshes of one planned element that may instance.
pub(super) const KEY_PLAN_MAX_SUBMESHES: usize = 16;
/// Plan indices must fit below the tag.
const KEY_PLAN_MAX_KEYS: usize = KEY_PLAN_TAG as usize;

/// The content-key plan for a job list.
#[cfg(test)]
#[derive(Default, Debug, PartialEq, Eq)]
pub(super) struct KeyPlan {
    /// Number of planned keys.
    pub keys: usize,
    /// Plan index per job (parallel to the job list), [`KEY_PLAN_NONE`] if unplanned.
    pub job_plan: Vec<u32>,
}

/// Whether a mapped source id can be a template key's `hi` word.
pub(super) fn is_mapped_key_id(id: u32) -> bool {
    id != 0 && id & KEY_PLAN_TAG == 0
}

/// The plan the pre-pass builds over `keys` (parallel to `job_ids`, jobs in
/// `voided` never count): [`StagedKeyPlanner`] over [`key_plan_stages`] with
/// a first wave of `first` jobs. `first` = `usize::MAX` plans in one stage:
/// every key with at least `gate` members, indexed by smallest member id.
#[cfg(test)]
pub(super) fn build_key_plan(job_ids: &[u32], keys: &[Option<u128>], voided: &FxHashSet<u32>, gate: u32, first: usize) -> KeyPlan {
    let mut planner = StagedKeyPlanner::new(gate);
    let job_plan = key_plan_stages(job_ids.len(), first)
        .into_iter()
        .flat_map(|r| planner.stage(&job_ids[r.clone()], &keys[r], voided))
        .collect();
    KeyPlan { keys: planner.keys(), job_plan }
}

/// The pre-pass's planning stages over `jobs` jobs: the first wave (`first`
/// jobs), then stages that double the planned prefix; none without jobs. Each
/// stage is hashed while the workers mesh the one before, so no stage waits on
/// hashing the whole model. Depends on the job count only.
pub(super) fn key_plan_stages(jobs: usize, first: usize) -> Vec<Range<usize>> {
    let mut stages = Vec::new();
    let (mut start, mut end) = (0, first.max(1).min(jobs));
    while start < jobs {
        stages.push(start..end);
        (start, end) = (end, end.saturating_mul(2).min(jobs));
    }
    stages
}

/// The content-key plan built stage by stage over a job list in order: a key
/// is planned from the stage at which its count over every job so far (that
/// hosts no opening) reaches the gate, and keeps its index for the rest of
/// the load. New keys of a stage are indexed after the earlier ones, by
/// ascending smallest member id. Members in stages before a key reached the
/// gate stay flat (fewer than `gate` of them per key). The plan depends on the
/// file and the stage ends only, never on batch size or worker count.
pub(super) struct StagedKeyPlanner {
    /// At least one.
    gate: u32,
    /// Members so far and smallest member id, per key.
    groups: FxHashMap<u128, (u32, u32)>,
    index: FxHashMap<u128, u32>,
}

// The plan limit applies after ordering. A row here indexes the entire stage.
#[cfg(target_pointer_width = "64")]
type StageRow = u128;
#[cfg(not(target_pointer_width = "64"))]
type StageRow = u64;

fn stage_row(min_id: u32, row: usize) -> StageRow {
    StageRow::from(min_id) << usize::BITS | row as StageRow
}

impl StagedKeyPlanner {
    pub(super) fn new(gate: u32) -> Self {
        Self { gate: gate.max(1), groups: FxHashMap::default(), index: FxHashMap::default() }
    }

    /// Planned keys so far.
    pub(super) fn keys(&self) -> usize {
        self.index.len()
    }

    /// Plan the next stage's jobs (`keys` parallel to `job_ids`): the plan index per job, [`KEY_PLAN_NONE`] if unplanned.
    pub(super) fn stage(&mut self, job_ids: &[u32], keys: &[Option<u128>], voided: &FxHashSet<u32>) -> Vec<u32> {
        let eligible: Vec<Option<u128>> =
            job_ids.iter().zip(keys).map(|(id, key)| key.filter(|_| !voided.contains(id))).collect();
        let mut touched: Vec<u128> = Vec::new();
        for (&id, key) in job_ids.iter().zip(&eligible) {
            if let Some(k) = key {
                let group = self.groups.entry(*k).or_insert((0, u32::MAX));
                group.0 += 1;
                group.1 = group.1.min(id);
                // Counts rise by one, so a key meets the gate once.
                if group.0 == self.gate {
                    touched.push(*k);
                }
            }
        }
        // By lowest element id, then by key: rows of the sorted keys break ties.
        touched.sort_unstable();
        let mut fresh: Vec<StageRow> =
            touched.iter().enumerate().map(|(row, k)| stage_row(self.groups[k].1, row)).collect();
        fresh.sort_unstable();
        fresh.truncate(KEY_PLAN_MAX_KEYS.saturating_sub(self.index.len()));
        for packed in fresh {
            let k = touched[packed as usize];
            let next = self.index.len() as u32;
            self.index.insert(k, next);
        }
        eligible.iter().map(|key| key.and_then(|k| self.index.get(&k).copied()).unwrap_or(KEY_PLAN_NONE)).collect()
    }
}

/// Element ids that host an opening (`IfcRelVoidsElement.RelatingBuildingElement`).
pub(super) fn voided_hosts(content: &[u8], void_rels: &[(u32, usize, usize)]) -> FxHashSet<u32> {
    void_rels
        .iter()
        .filter_map(|&(_, s, e)| content.get(s..e))
        .flat_map(|bytes| ifc_lite_processing::discovery::record_refs_at(bytes, 4))
        .collect()
}

/// Whether a world placement mirrors, so that a copy finished under it lists its
/// triangles in the reverse of the shape's own order.
pub(super) fn is_mirrored(world_row_major: &[f64; 16]) -> bool {
    ifc_lite_geometry::is_mirroring(&ifc_lite_geometry::Matrix4::from_row_slice(world_row_major))
}

/// The finished `indices` in the order of the shape itself: every triangle
/// reversed when the copy is `mirrored`, as [`to_local`] writes them.
fn own_order(indices: &[u32], mirrored: bool) -> impl Iterator<Item = u32> + '_ {
    (0..indices.len()).map(move |i| {
        let whole = i - i % 3 + 2 < indices.len();
        indices[match i % 3 {
            1 if mirrored && whole => i + 1,
            2 if mirrored => i - 1,
            _ => i,
        }]
    })
}

/// Whether a finished copy lists the triangles of `template` (in its own
/// order). A [`template_key`] is a hash, so a shared key alone does not say so.
pub(super) fn same_triangles(template: &[u32], finished: &[u32], mirrored: bool) -> bool {
    template.len() == finished.len() && own_order(finished, mirrored).eq(template.iter().copied())
}

/// Word-wise FNV-1a over a mesh's topology (vertex count, sub-mesh index,
/// indices): deterministic on every target.
fn topology_hash(vertex_count: usize, sub: usize, indices: impl Iterator<Item = u32>) -> u32 {
    let mut h = ifc_lite_core::hash::Fnv1a64::new();
    h.mix_word(vertex_count as u64).mix_word(sub as u64);
    for i in indices {
        h.mix_word(u64::from(i));
    }
    let h = h.finish();
    (h ^ (h >> 32)) as u32
}

/// Template key of sub-mesh `sub` of a planned element: `hi` names the plan
/// entry (a mapped source id, or [`KEY_PLAN_TAG`] | content-key plan index),
/// `lo` the mesh's pre-placement identity `rep` folded with its topology in the
/// order of the shape itself. A mirrored copy is the same shape and shares the
/// key; occurrences of one plan entry that mesh differently (triangles dropped
/// by the degenerate backstop, another material sub-mesh) get one template per
/// variant. Two variants can still meet on one key, so whoever joins copies
/// compares the triangles ([`same_triangles`]).
pub(super) fn template_key(hi: u32, rep: u128, sub: usize, mesh: &ifc_lite_processing::MeshData) -> u64 {
    let mirrored = mesh
        .instance
        .as_ref()
        .is_some_and(|meta| is_mirrored(&ifc_lite_geometry::compose_instance_world_row_major(meta)));
    let variant = topology_hash(mesh.positions.len() / 3, sub, own_order(&mesh.indices, mirrored));
    ((hi as u64) << 32) | (super::prepass_affinity::fold_u128_to_u32(rep) ^ variant) as u64
}

/// The `hi` word of a content-key plan entry.
pub(super) fn content_key_hi(index: u32) -> u32 {
    KEY_PLAN_TAG | index
}

/// A pre-RTC row-major world placement in the post-RTC frame: `T(-rtc) · M`.
pub(super) fn post_rtc(world: &[f64; 16], rtc: [f64; 3]) -> [f64; 16] {
    let mut m = *world;
    // Row-major: translation is column 3, scaled by the homogeneous m[15].
    m[3] -= rtc[0] * m[15];
    m[7] -= rtc[1] * m[15];
    m[11] -= rtc[2] * m[15];
    m
}

/// `m` taken back through the placement `world_row_major` (pre-RTC, row-major):
/// positions `W⁻¹ · (origin + p)` relative to the local bounding-box centre,
/// which becomes the template origin; normals by `Wᵀ`, renormalized; triangles
/// reversed when `W` mirrors, so the template has the order of the shape itself
/// and not of the mirrored copy it is taken from. `None`
/// when `W` is singular or the mesh is empty.
pub(super) fn to_local(
    m: &ifc_lite_processing::MeshData,
    world_row_major: &[f64; 16],
    rtc: [f64; 3],
) -> Option<ifc_lite_geometry::Mesh> {
    if m.positions.is_empty() || m.indices.is_empty() {
        return None;
    }
    let w = ifc_lite_geometry::Matrix4::<f64>::from_row_slice(&post_rtc(world_row_major, rtc));
    let inv = w.try_inverse()?;
    let local: Vec<[f64; 3]> = m
        .positions
        .chunks_exact(3)
        .map(|p| {
            let q = [m.origin[0] + p[0] as f64, m.origin[1] + p[1] as f64, m.origin[2] + p[2] as f64, 1.0];
            let r = |row: usize| (0..4).map(|c| inv[(row, c)] * q[c]).sum::<f64>();
            let wq = r(3);
            [r(0) / wq, r(1) / wq, r(2) / wq]
        })
        .collect();
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in &local {
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    let origin: [f64; 3] = std::array::from_fn(|k| 0.5 * (lo[k] + hi[k]));
    if !origin.iter().all(|v| v.is_finite()) {
        return None;
    }
    let mut out = ifc_lite_geometry::Mesh::new();
    out.origin = origin;
    out.positions = local.iter().flat_map(|p| std::array::from_fn::<f32, 3, _>(|k| (p[k] - origin[k]) as f32)).collect();
    out.normals.reserve(m.normals.len());
    for n in m.normals.chunks_exact(3) {
        // Wᵀ on the linear part: v_i = Σ_r w[r][i] · n_r.
        let v: [f64; 3] = std::array::from_fn(|i| (0..3).map(|r| w[(r, i)] * n[r] as f64).sum());
        let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        let s = if len > 0.0 { 1.0 / len } else { 1.0 };
        out.normals.extend_from_slice(&[(v[0] * s) as f32, (v[1] * s) as f32, (v[2] * s) as f32]);
    }
    out.indices = m.indices.clone();
    ifc_lite_geometry::rewind_if_mirrored(&mut out.indices, &w);
    Some(out)
}

#[cfg(test)]
#[path = "global_key_plan_tests.rs"]
mod tests;

#[cfg(test)]
mod stage_row_tests {
    use super::stage_row;

    #[test]
    fn stage_row_orders_by_min_id_then_row() {
        let mut keys = [stage_row(1, 0), stage_row(0, 7), stage_row(0, 2), stage_row(u32::MAX, 0)];
        keys.sort_unstable();
        assert_eq!(keys.map(|key| key as usize), [2, 7, 0, 0]);
        assert_eq!(keys.map(|key| (key >> usize::BITS) as u32), [0, 0, 1, u32::MAX]);
    }

    // #13918. Truncation happens after ordering, so even rows above the plan limit
    // must retain all bits while the stage chooses the first keys.
    #[cfg(target_pointer_width = "64")]
    #[test]
    fn stage_order_preserves_full_rows_before_truncation() {
        let high = 1usize << 32;
        let mut keys =
            [stage_row(1, 0), stage_row(0, high), stage_row(0, high - 1), stage_row(0, 0)];
        keys.sort_unstable();
        assert_eq!(keys.map(|key| key as usize), [0, high - 1, high, 0]);
        assert_eq!(keys.map(|key| (key >> usize::BITS) as u32), [0, 0, 0, 1]);
    }
}
