// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Chunked narrow-phase worker engine with shared instanced prototypes,
//! exact asymmetric AABB re-validation, Belady eviction, and soft per-worker
//! LRU byte budget (keeps the active pair pinned while evicting non-active meshes).

use std::rc::Rc;

use crate::aabb::Aabb;
use crate::broad_cursor::{check_packed_len, take_u32_slice};
use crate::bvh_cache::BvhLruCache;
use crate::narrow::test_pair_with_scratch;
use crate::narrow_scan::PairScratch;
use crate::tri_mesh::{instanced_world_vertex_f32, TriMesh, TriMeshScratch};

const INST_BIT: u32 = 1 << 31;
const SLOT_MASK: u32 = !INST_BIT;
const DEFAULT_MAX_BVH_BYTES: usize = 24 * 1024 * 1024;

/// Packed narrow-phase outcome of one worker chunk.
pub struct ChunkResult {
    pub meta: Vec<u32>,
    pub floats: Vec<f64>,
}

struct ChunkData<'a> {
    flat_pos: Rc<Vec<f32>>,
    flat_pos_r: &'a [u32],
    flat_idx: Rc<Vec<u32>>,
    flat_idx_r: &'a [u32],
    inst_proto_ids: &'a [u32],
    inst_mat3: &'a [f32],
    inst_origins: &'a [f64],
}

/// Persistent worker-side narrow-phase executor.
pub struct ChunkWorker {
    proto_pos: Vec<f32>,
    proto_pos_ranges: Vec<u32>,
    proto_idx: Rc<Vec<u32>>,
    proto_idx_ranges: Vec<u32>,
    scratch: TriMeshScratch,
    max_bvh_bytes: usize,
}

impl Default for ChunkWorker {
    fn default() -> Self { Self::new(DEFAULT_MAX_BVH_BYTES) }
}

impl ChunkWorker {
    pub fn new(max_bvh_bytes: usize) -> Self {
        Self {
            proto_pos: Vec::new(), proto_pos_ranges: Vec::new(),
            proto_idx: Rc::new(Vec::new()), proto_idx_ranges: Vec::new(),
            scratch: TriMeshScratch::default(), max_bvh_bytes,
        }
    }

    pub fn register_prototypes_packed(
        &mut self, positions: Vec<f32>, indices: Vec<u32>, ranges: &[u32],
    ) -> Result<(), &'static str> {
        let Some(&count_u) = ranges.first() else {
            if positions.is_empty() && indices.is_empty() {
                self.register_prototypes(positions, &[], indices, &[]);
                return Ok(());
            }
            return Err("truncated packed header");
        };
        let count = count_u as usize;
        let span = count.checked_mul(2).ok_or("packed header overflow")?;
        check_packed_len(ranges, 1, &[span, span])?;
        let mut off = 1;
        let pos_r = take_u32_slice(ranges, &mut off, span);
        let idx_r = take_u32_slice(ranges, &mut off, span);
        for pid in 0..count {
            if read_range(pos_r, pid, positions.len()).is_none()
                || read_range(idx_r, pid, indices.len()).is_none()
            {
                return Err("prototype range out of bounds");
            }
        }
        self.register_prototypes(positions, pos_r, indices, idx_r);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn run_chunk_packed(
        &mut self,
        flat_positions: Vec<f32>, flat_indices: Vec<u32>, packed: &[u32],
        inst_mat3: &[f32], inst_origins: &[f64], tolerance: f64, clearance: f64,
    ) -> Result<ChunkResult, &'static str> {
        let &[pos_r_len, idx_r_len, inst_len, elem_len, pair_len, flags, ..] = packed else {
            return Err("truncated packed header");
        };
        let pair_n = pair_len as usize;
        let inst_n = inst_len as usize;
        check_packed_len(packed, 6, &[pos_r_len as usize, idx_r_len as usize, inst_n, elem_len as usize, pair_n, pair_n, pair_n])?;
        if inst_n.checked_mul(9).is_none_or(|need| inst_mat3.len() < need)
            || inst_n.checked_mul(3).is_none_or(|need| inst_origins.len() < need)
        {
            return Err("truncated packed body");
        }
        let mut off = 6;
        let pos_r = take_u32_slice(packed, &mut off, pos_r_len as usize);
        let idx_r = take_u32_slice(packed, &mut off, idx_r_len as usize);
        let inst_proto_ids = take_u32_slice(packed, &mut off, inst_len as usize);
        let elem_slots = take_u32_slice(packed, &mut off, elem_len as usize);
        let pair_a = take_u32_slice(packed, &mut off, pair_n);
        let pair_b = take_u32_slice(packed, &mut off, pair_n);
        let orig_pair_idx = take_u32_slice(packed, &mut off, pair_n);
        Ok(self.run_chunk(
            flat_positions, pos_r, flat_indices, idx_r,
            inst_proto_ids, inst_mat3, inst_origins, elem_slots,
            pair_a, pair_b, orig_pair_idx,
            (flags & 1) != 0, ((flags >> 1) & 1) as u8, tolerance, clearance, (flags & 4) != 0,
        ))
    }

    pub fn register_prototypes(
        &mut self, positions: Vec<f32>, pos_ranges: &[u32], indices: Vec<u32>, idx_ranges: &[u32],
    ) {
        self.scratch = TriMeshScratch::default();
        self.proto_pos = positions;
        self.proto_pos_ranges = pos_ranges.to_vec();
        self.proto_idx = Rc::new(indices);
        self.proto_idx_ranges = idx_ranges.to_vec();
    }

    #[cfg(test)]
    pub(crate) fn scratch_capacities(&self) -> (usize, usize) {
        (self.scratch.tri_boxes.capacity(), self.scratch.bvh_indices.capacity())
    }

    /// Run narrow-phase clash detection over one bounded chunk of elements & pairs.
    #[allow(clippy::too_many_arguments)]
    pub fn run_chunk(
        &mut self,
        flat_positions: Vec<f32>, flat_pos_ranges: &[u32],
        flat_indices: Vec<u32>, flat_idx_ranges: &[u32],
        inst_proto_ids: &[u32], inst_mat3: &[f32], inst_origins: &[f64],
        elem_slots: &[u32], pair_a: &[u32], pair_b: &[u32], orig_pair_idx: &[u32],
        is_self_rule: bool, mode: u8, tolerance: f64, clearance: f64, report_touch: bool,
    ) -> ChunkResult {
        let data = ChunkData {
            flat_pos: Rc::new(flat_positions), flat_pos_r: flat_pos_ranges,
            flat_idx: Rc::new(flat_indices), flat_idx_r: flat_idx_ranges,
            inst_proto_ids, inst_mat3, inst_origins,
        };
        let margin = tolerance.max(if mode == 1 { clearance } else { 0.0 });
        let (aabbs, valid, invalid_elements) = self.compute_exact_aabbs(&data, elem_slots);
        let (active_pairs, mut remaining_uses) = filter_active_pairs(
            &aabbs, &valid, pair_a, pair_b, orig_pair_idx, is_self_rule, margin,
        );

        let mut cache = BvhLruCache::new(self.max_bvh_bytes);
        let mut meta = Vec::new();
        meta.extend_from_slice(&[(active_pairs.len() / 3) as u32, invalid_elements, 0]);
        let mut floats: Vec<f64> = Vec::new();
        let mut hit_count: u32 = 0;
        let mut scratch = PairScratch::default();

        for triple in active_pairs.chunks_exact(3) {
            let (a, b, ord) = (triple[0], triple[1], triple[2]);
            self.ensure_local_mesh(&mut cache, &data, a, b, elem_slots[a as usize]);
            self.ensure_local_mesh(&mut cache, &data, b, a, elem_slots[b as usize]);
            let (mesh_a, mesh_b) = cache.get_pair(a, b);
            if let Some(r) = test_pair_with_scratch(
                &aabbs[a as usize], mesh_a, &aabbs[b as usize], mesh_b,
                mode, tolerance, clearance, report_touch, &mut scratch,
            ) {
                hit_count += 1;
                meta.push(ord);
                meta.push((r.status as u32) | ((r.distance_kind as u32) << 8));
                floats.extend_from_slice(&[
                    r.distance, r.depth_floor.unwrap_or(f64::NAN),
                    r.point[0], r.point[1], r.point[2],
                    r.bounds.min[0], r.bounds.min[1], r.bounds.min[2],
                    r.bounds.max[0], r.bounds.max[1], r.bounds.max[2],
                ]);
            }
            cache.count_shells(a, b);
            remaining_uses[a as usize] -= 1;
            if remaining_uses[a as usize] == 0 { cache.remove(a); }
            if a != b {
                remaining_uses[b as usize] -= 1;
                if remaining_uses[b as usize] == 0 { cache.remove(b); }
            }
        }
        if let Some(m) = meta.get_mut(2) { *m = hit_count; }
        if self.scratch.tri_boxes.capacity() > 65_536 {
            self.scratch.tri_boxes = Vec::new();
            self.scratch.bvh_indices = Vec::new();
        }
        ChunkResult { meta, floats }
    }

    fn compute_exact_aabbs(&self, data: &ChunkData<'_>, elem_slots: &[u32]) -> (Vec<Aabb>, Vec<u8>, u32) {
        let m = elem_slots.len();
        let mut aabbs = Vec::with_capacity(m);
        let mut valid = Vec::with_capacity(m);
        let mut invalid_elements: u32 = 0;
        for &desc in elem_slots {
            let aabb = if (desc & INST_BIT) == 0 {
                let s = desc as usize;
                match (
                    read_range(data.flat_pos_r, s, data.flat_pos.len()),
                    read_range(data.flat_idx_r, s, data.flat_idx.len()),
                ) {
                    (Some((po, pl)), Some(_)) => {
                        let mut acc = Aabb::finite_acc();
                        for c in data.flat_pos[po..po + pl].chunks_exact(3) {
                            acc.push([c[0] as f64, c[1] as f64, c[2] as f64]);
                        }
                        acc.finish()
                    }
                    _ => None,
                }
            } else {
                self.exact_instanced_aabb(data, (desc & SLOT_MASK) as usize)
            };
            if let Some(ab) = aabb {
                aabbs.push(ab);
                valid.push(1);
            } else {
                invalid_elements += 1;
                aabbs.push(Aabb::new([0.0; 3], [0.0; 3]));
                valid.push(0);
            }
        }
        (aabbs, valid, invalid_elements)
    }

    fn proto_ranges(&self, pid: usize) -> Option<(usize, usize, usize, usize)> {
        let (po, pl) = read_range(&self.proto_pos_ranges, pid, self.proto_pos.len())?;
        let (io, il) = read_range(&self.proto_idx_ranges, pid, self.proto_idx.len())?;
        Some((po, pl, io, il))
    }

    fn exact_instanced_aabb(&self, data: &ChunkData<'_>, slot: usize) -> Option<Aabb> {
        let (pid, mat3, origin) = read_inst_params(data, slot)?;
        let (po, pl, _, _) = self.proto_ranges(pid)?;
        let origin_is_zero = origin[0] == 0.0 && origin[1] == 0.0 && origin[2] == 0.0;
        let mut acc = Aabb::finite_acc();
        for c in self.proto_pos[po..po + pl].chunks_exact(3) {
            let v = instanced_world_vertex_f32(c[0], c[1], c[2], &mat3, &origin, origin_is_zero);
            acc.push([v[0] as f64, v[1] as f64, v[2] as f64]);
        }
        acc.finish()
    }

    fn ensure_local_mesh(&mut self, cache: &mut BvhLruCache, data: &ChunkData<'_>, id: u32, pin: u32, desc: u32) {
        if cache.touch(id) { return; }
        let mesh = if (desc & INST_BIT) == 0 {
            let s = desc as usize;
            match (
                read_range(data.flat_pos_r, s, data.flat_pos.len()),
                read_range(data.flat_idx_r, s, data.flat_idx.len()),
            ) {
                (Some((po, pl)), Some((io, il))) => TriMesh::from_flat_f32(
                    Rc::clone(&data.flat_pos), po, pl, Rc::clone(&data.flat_idx), io, il, &mut self.scratch,
                ),
                _ => TriMesh::empty(),
            }
        } else {
            let s = (desc & SLOT_MASK) as usize;
            match read_inst_params(data, s).and_then(|(pid, mat3, origin)| {
                let (po, pl, io, il) = self.proto_ranges(pid)?;
                Some((po, pl, io, il, mat3, origin))
            }) {
                Some((po, pl, io, il, mat3, origin)) => TriMesh::from_instanced_f32(
                    &self.proto_pos[po..po + pl], Rc::clone(&self.proto_idx), io, il, mat3, origin, &mut self.scratch,
                ),
                None => TriMesh::empty(),
            }
        };
        cache.insert(id, mesh, pin);
    }
}

fn filter_active_pairs(
    aabbs: &[Aabb], valid: &[u8], pair_a: &[u32], pair_b: &[u32], orig_pair_idx: &[u32],
    is_self_rule: bool, margin: f64,
) -> (Vec<u32>, Vec<u32>) {
    let pair_count = pair_a.len().min(pair_b.len()).min(orig_pair_idx.len());
    let mut active_pairs: Vec<u32> = Vec::with_capacity(pair_count * 3);
    let mut remaining_uses = vec![0u32; aabbs.len()];
    for p in 0..pair_count {
        let (a_u, b_u, ord) = (pair_a[p], pair_b[p], orig_pair_idx[p]);
        let (a, b) = (a_u as usize, b_u as usize);
        if a >= valid.len() || b >= valid.len() || valid[a] == 0 || valid[b] == 0 {
            continue;
        }
        let (ab_a, ab_b) = (aabbs[a], aabbs[b]);
        let passes = if is_self_rule { ab_a.inflate(margin).intersects(&ab_b) } else { ab_b.inflate(margin).intersects(&ab_a) };
        if !passes { continue; }
        remaining_uses[a] += 1;
        if a != b {
            remaining_uses[b] += 1;
        }
        active_pairs.extend_from_slice(&[a_u, b_u, ord]);
    }
    (active_pairs, remaining_uses)
}

fn read_range(ranges: &[u32], slot: usize, max_len: usize) -> Option<(usize, usize)> {
    let start = slot.checked_mul(2)?;
    let end = start.checked_add(2)?;
    let &[off_u, len_u] = ranges.get(start..end)? else { return None; };
    let (off, len) = (off_u as usize, len_u as usize);
    off.checked_add(len).filter(|&e| e <= max_len).map(|_| (off, len))
}

fn read_inst_params(data: &ChunkData<'_>, slot: usize) -> Option<(usize, [f32; 9], [f64; 3])> {
    let pid = *data.inst_proto_ids.get(slot)? as usize;
    let m0 = slot.checked_mul(9)?;
    let m1 = m0.checked_add(9)?;
    let o0 = slot.checked_mul(3)?;
    let o1 = o0.checked_add(3)?;
    let m: [f32; 9] = data.inst_mat3.get(m0..m1)?.try_into().ok()?;
    let o: [f64; 3] = data.inst_origins.get(o0..o1)?.try_into().ok()?;
    Some((pid, m, o))
}

#[cfg(test)]
#[path = "chunk_runner_tests.rs"]
mod tests;
