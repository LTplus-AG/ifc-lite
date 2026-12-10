// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Chunked narrow-phase worker engine with shared instanced prototypes,
//! exact asymmetric AABB re-validation, Belady ref-counted eviction, and
//! hard per-worker LRU BVH byte cap.

use std::rc::Rc;

use crate::aabb::Aabb;
use crate::bvh_cache::BvhLruCache;
use crate::narrow::{test_pair, ClashStatus, DistanceKind};
use crate::tri_mesh::{instanced_world_vertex_f32, TriMesh, TriMeshScratch};

const INST_BIT: u32 = 1 << 31;
const SLOT_MASK: u32 = !INST_BIT;
const DEFAULT_MAX_BVH_BYTES: usize = 24 * 1024 * 1024;

struct Prototype {
    positions: Rc<Vec<f32>>,
    indices: Rc<Vec<u32>>,
}

/// Packed narrow-phase outcome of one worker chunk.
pub struct ChunkResult {
    pub orig_pair_idx: Vec<u32>,
    pub status: Vec<u8>,
    pub distance: Vec<f64>,
    pub distance_kind: Vec<u8>,
    pub depth_floor: Vec<f64>,
    pub points: Vec<f64>,
    pub bounds: Vec<f64>,
    /// Exact count of pairs that passed the exact asymmetric AABB gate.
    pub candidates_examined: u32,
    /// Exact AABB corners (`6` f64s per invalid/checked element) are internal;
    /// count of local elements dropped for having a non-finite axis.
    pub invalid_elements: u32,
}

/// Persistent worker-side narrow-phase executor.
///
/// Retains only shared instanced prototypes and tiny reusable build scratch
/// across chunks; all per-chunk flat geometry and `TriMesh` BVHs are released
/// before `run_chunk` returns.
pub struct ChunkWorker {
    prototypes: Vec<Prototype>,
    scratch: TriMeshScratch,
    max_bvh_bytes: usize,
}

impl Default for ChunkWorker {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_BVH_BYTES)
    }
}

impl ChunkWorker {
    pub fn new(max_bvh_bytes: usize) -> Self {
        Self {
            prototypes: Vec::new(),
            scratch: TriMeshScratch::default(),
            max_bvh_bytes,
        }
    }

    pub fn set_max_bvh_bytes(&mut self, max_bvh_bytes: usize) {
        self.max_bvh_bytes = max_bvh_bytes;
    }

    /// Register shared instanced prototype templates once per clash run.
    pub fn register_prototypes(
        &mut self,
        positions: &[f32],
        pos_ranges: &[u32],
        indices: &[u32],
        idx_ranges: &[u32],
    ) {
        self.prototypes.clear();
        let count = (pos_ranges.len() / 2).min(idx_ranges.len() / 2);
        self.prototypes.reserve(count);
        for p in 0..count {
            let po = pos_ranges[p * 2] as usize;
            let pl = pos_ranges[p * 2 + 1] as usize;
            let io = idx_ranges[p * 2] as usize;
            let il = idx_ranges[p * 2 + 1] as usize;
            let pos = if po.checked_add(pl).is_some_and(|end| end <= positions.len()) {
                positions[po..po + pl].to_vec()
            } else {
                Vec::new()
            };
            let idx = if io.checked_add(il).is_some_and(|end| end <= indices.len()) {
                indices[io..io + il].to_vec()
            } else {
                Vec::new()
            };
            self.prototypes.push(Prototype {
                positions: Rc::new(pos),
                indices: Rc::new(idx),
            });
        }
    }

    /// Run narrow-phase clash detection over one bounded chunk of elements & pairs.
    ///
    /// - `elem_slots`: `M` entries where bit 31 = `0` indexes flat ranges,
    ///   bit 31 = `1` indexes instanced occurrence arrays.
    /// - `pair_a`, `pair_b`: local chunk indices (`0..M`).
    /// - `orig_pair_idx`: caller-assigned canonical ordinal preserved on findings.
    /// - `is_self_rule`: selects exact asymmetric AABB inflation matching TS `broad.ts`
    ///   (`true` => `aabb_a.inflate(margin).intersects(aabb_b)`,
    ///   `false` => `aabb_b.inflate(margin).intersects(aabb_a)`).
    #[allow(clippy::too_many_arguments)]
    pub fn run_chunk(
        &mut self,
        flat_positions: Vec<f32>,
        flat_pos_ranges: &[u32],
        flat_indices: Vec<u32>,
        flat_idx_ranges: &[u32],
        inst_proto_ids: &[u32],
        inst_mat3: &[f32],
        inst_origins: &[f64],
        elem_slots: &[u32],
        pair_a: &[u32],
        pair_b: &[u32],
        orig_pair_idx: &[u32],
        is_self_rule: bool,
        mode: u8,
        tolerance: f64,
        clearance: f64,
        report_touch: bool,
    ) -> ChunkResult {
        let flat_pos_rc = Rc::new(flat_positions);
        let flat_idx_rc = Rc::new(flat_indices);
        let is_clearance = mode == 1;
        let margin = tolerance.max(if is_clearance { clearance } else { 0.0 });

        let (exact_aabbs, invalid_elements) = compute_exact_aabbs(
            elem_slots, &flat_pos_rc, flat_pos_ranges, &self.prototypes, inst_proto_ids, inst_mat3, inst_origins,
        );
        let (active_pairs, mut remaining_uses) = filter_active_pairs(
            &exact_aabbs, pair_a, pair_b, orig_pair_idx, is_self_rule, margin,
        );

        let candidates_examined = active_pairs.len() as u32;
        let mut cache = BvhLruCache::new(self.max_bvh_bytes);
        let mut out = ChunkResult {
            orig_pair_idx: Vec::new(),
            status: Vec::new(),
            distance: Vec::new(),
            distance_kind: Vec::new(),
            depth_floor: Vec::new(),
            points: Vec::new(),
            bounds: Vec::new(),
            candidates_examined,
            invalid_elements,
        };

        for &(a, b, ord) in &active_pairs {
            let aabb_a = exact_aabbs[a as usize].expect("validated above");
            let aabb_b = exact_aabbs[b as usize].expect("validated above");
            if !cache.touch(a) {
                let m = build_local_mesh(
                    elem_slots[a as usize], &flat_pos_rc, flat_pos_ranges, &flat_idx_rc,
                    flat_idx_ranges, &self.prototypes, inst_proto_ids, inst_mat3, inst_origins, &mut self.scratch,
                );
                cache.insert(a, m, Some(b));
            }
            if !cache.touch(b) {
                let m = build_local_mesh(
                    elem_slots[b as usize], &flat_pos_rc, flat_pos_ranges, &flat_idx_rc,
                    flat_idx_ranges, &self.prototypes, inst_proto_ids, inst_mat3, inst_origins, &mut self.scratch,
                );
                cache.insert(b, m, Some(a));
            }
            let (mesh_a, mesh_b) = cache.get_pair(a, b);
            let res = test_pair(&aabb_a, mesh_a, &aabb_b, mesh_b, mode, tolerance, clearance, report_touch);
            if let Some(r) = res {
                out.orig_pair_idx.push(ord);
                out.status.push(r.status as u8);
                out.distance.push(r.distance);
                out.distance_kind.push(r.distance_kind as u8);
                out.depth_floor.push(r.depth_floor.unwrap_or(f64::NAN));
                out.points.extend_from_slice(&r.point);
                out.bounds.extend_from_slice(&r.bounds.min);
                out.bounds.extend_from_slice(&r.bounds.max);
            }
            remaining_uses[a as usize] -= 1;
            if remaining_uses[a as usize] == 0 { cache.remove(a); }
            if b != a {
                remaining_uses[b as usize] -= 1;
                if remaining_uses[b as usize] == 0 { cache.remove(b); }
            }
        }

        if self.scratch.tri_boxes.capacity() > 65_536 {
            self.scratch.tri_boxes = Vec::new();
            self.scratch.bvh_indices = Vec::new();
        }
        out
    }
}

fn compute_exact_aabbs(
    elem_slots: &[u32],
    flat_pos: &[f32],
    flat_pos_ranges: &[u32],
    prototypes: &[Prototype],
    inst_proto_ids: &[u32],
    inst_mat3: &[f32],
    inst_origins: &[f64],
) -> (Vec<Option<Aabb>>, u32) {
    let mut exact_aabbs = Vec::with_capacity(elem_slots.len());
    let mut invalid_elements: u32 = 0;
    for &desc in elem_slots {
        let aabb = if (desc & INST_BIT) == 0 {
            let (po, pl) = read_range(flat_pos_ranges, desc as usize, flat_pos.len());
            let slice = &flat_pos[po..po + pl];
            let mut acc = Aabb::finite_acc();
            for i in (0..slice.len().saturating_sub(2)).step_by(3) {
                acc.push([slice[i] as f64, slice[i + 1] as f64, slice[i + 2] as f64]);
            }
            acc.finish()
        } else {
            exact_instanced_aabb(prototypes, inst_proto_ids, inst_mat3, inst_origins, (desc & SLOT_MASK) as usize)
        };
        if aabb.is_none() { invalid_elements += 1; }
        exact_aabbs.push(aabb);
    }
    (exact_aabbs, invalid_elements)
}

fn filter_active_pairs(
    exact_aabbs: &[Option<Aabb>],
    pair_a: &[u32],
    pair_b: &[u32],
    orig_pair_idx: &[u32],
    is_self_rule: bool,
    margin: f64,
) -> (Vec<(u32, u32, u32)>, Vec<u32>) {
    let m = exact_aabbs.len();
    let pair_count = pair_a.len().min(pair_b.len()).min(orig_pair_idx.len());
    let mut active_pairs = Vec::new();
    let mut remaining_uses = vec![0u32; m];
    for k in 0..pair_count {
        let a = pair_a[k] as usize;
        let b = pair_b[k] as usize;
        if a >= m || b >= m { continue; }
        let (Some(ab_a), Some(ab_b)) = (exact_aabbs[a], exact_aabbs[b]) else { continue; };
        let passes = if is_self_rule {
            ab_a.inflate(margin).intersects(&ab_b)
        } else {
            ab_b.inflate(margin).intersects(&ab_a)
        };
        if !passes { continue; }
        remaining_uses[a] += 1;
        remaining_uses[b] += 1;
        active_pairs.push((a as u32, b as u32, orig_pair_idx[k]));
    }
    (active_pairs, remaining_uses)
}

#[inline]
fn read_range(ranges: &[u32], slot: usize, max_len: usize) -> (usize, usize) {
    if slot * 2 + 1 >= ranges.len() {
        return (0, 0);
    }
    let off = ranges[slot * 2] as usize;
    let len = ranges[slot * 2 + 1] as usize;
    if off.checked_add(len).is_some_and(|end| end <= max_len) {
        (off, len)
    } else {
        (0, 0)
    }
}

fn read_inst_params(
    inst_proto_ids: &[u32],
    inst_mat3: &[f32],
    inst_origins: &[f64],
    slot: usize,
) -> Option<(usize, [f32; 9], [f64; 3])> {
    if slot >= inst_proto_ids.len() || slot * 9 + 8 >= inst_mat3.len() || slot * 3 + 2 >= inst_origins.len() {
        return None;
    }
    let pid = inst_proto_ids[slot] as usize;
    let m = &inst_mat3[slot * 9..slot * 9 + 9];
    let o = &inst_origins[slot * 3..slot * 3 + 3];
    Some((
        pid,
        [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]],
        [o[0], o[1], o[2]],
    ))
}

fn exact_instanced_aabb(
    prototypes: &[Prototype],
    inst_proto_ids: &[u32],
    inst_mat3: &[f32],
    inst_origins: &[f64],
    slot: usize,
) -> Option<Aabb> {
    let (pid, mat3, origin) = read_inst_params(inst_proto_ids, inst_mat3, inst_origins, slot)?;
    let proto = prototypes.get(pid)?;
    let origin_is_zero = origin[0] == 0.0 && origin[1] == 0.0 && origin[2] == 0.0;
    let mut acc = Aabb::finite_acc();
    for o in (0..proto.positions.len().saturating_sub(2)).step_by(3) {
        let v = instanced_world_vertex_f32(
            proto.positions[o],
            proto.positions[o + 1],
            proto.positions[o + 2],
            &mat3,
            &origin,
            origin_is_zero,
        );
        acc.push([v[0] as f64, v[1] as f64, v[2] as f64]);
    }
    acc.finish()
}

#[allow(clippy::too_many_arguments)]
fn build_local_mesh(
    desc: u32,
    flat_pos: &Rc<Vec<f32>>,
    flat_pos_ranges: &[u32],
    flat_idx: &Rc<Vec<u32>>,
    flat_idx_ranges: &[u32],
    prototypes: &[Prototype],
    inst_proto_ids: &[u32],
    inst_mat3: &[f32],
    inst_origins: &[f64],
    scratch: &mut TriMeshScratch,
) -> TriMesh {
    if (desc & INST_BIT) == 0 {
        let s = desc as usize;
        let (po, pl) = read_range(flat_pos_ranges, s, flat_pos.len());
        let (io, il) = read_range(flat_idx_ranges, s, flat_idx.len());
        TriMesh::from_flat_f32(Rc::clone(flat_pos), po, pl, Rc::clone(flat_idx), io, il, scratch)
    } else {
        let s = (desc & SLOT_MASK) as usize;
        if let Some((pid, mat3, origin)) = read_inst_params(inst_proto_ids, inst_mat3, inst_origins, s) {
            if let Some(proto) = prototypes.get(pid) {
                return TriMesh::from_instanced_f32(
                    Rc::clone(&proto.positions),
                    Rc::clone(&proto.indices),
                    mat3,
                    origin,
                    scratch,
                );
            }
        }
        TriMesh::empty()
    }
}

// Keep unused status/kind imports clean if needed externally
const _: () = {
    let _ = ClashStatus::Hard as u8;
    let _ = DistanceKind::Mesh as u8;
};

#[cfg(test)]
#[path = "chunk_runner_tests.rs"]
mod tests;
