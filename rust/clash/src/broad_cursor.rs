// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Resumable paged broad-phase candidate cursor matching TS `broad.ts`
//! bit-for-bit without ever materializing all candidate pairs into memory at once.

use crate::aabb::Aabb;
use crate::bvh::Bvh;

struct PairSet {
    slots: Vec<u64>,
    len: usize,
}

impl PairSet {
    fn new() -> Self { Self { slots: Vec::new(), len: 0 } }
    fn find_slot(slots: &[u64], key: u64) -> usize {
        let mask = slots.len() - 1;
        let mut idx = (key.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as usize & mask;
        while slots[idx] != u64::MAX && slots[idx] != key { idx = (idx + 1) & mask; }
        idx
    }
    fn insert(&mut self, a: u32, b: u32) -> bool {
        let key = ((a as u64) << 32) | (b as u64);
        if self.len * 2 >= self.slots.len() {
            let mut next = vec![u64::MAX; (self.slots.len() * 2).max(64)];
            for &old in &self.slots {
                if old != u64::MAX {
                    let i = Self::find_slot(&next, old);
                    next[i] = old;
                }
            }
            self.slots = next;
        }
        let idx = Self::find_slot(&self.slots, key);
        if self.slots[idx] == key { return false; }
        self.slots[idx] = key;
        self.len += 1;
        true
    }
}

pub(crate) fn take_u32_slice<'a>(packed: &'a [u32], off: &mut usize, len: usize) -> &'a [u32] {
    let start = (*off).min(packed.len());
    let end = start.saturating_add(len).min(packed.len());
    *off = end;
    &packed[start..end]
}

pub(crate) fn read_aabb(flat: &[f64], e: usize) -> Aabb {
    let o = e * 6;
    match flat.get(o..o + 6) {
        Some(&[x0, y0, z0, x1, y1, z1]) => Aabb::new([x0, y0, z0], [x1, y1, z1]),
        _ => Aabb::new([0.0; 3], [0.0; 3]),
    }
}

/// Paged broad-phase iterator over `group_a` × (`group_b` or self).
pub struct BroadPhaseCursor {
    aabbs_f64: Vec<f64>,
    object_ids: Option<Vec<u32>>,
    group_a: Vec<u32>,
    group_b: Option<Vec<u32>>,
    bvh: Bvh,
    margin: f64,
    max_pairs: usize,
    outer_idx: usize,
    hits: Vec<u32>,
    hit_pos: usize,
    emitted_total: usize,
    done: bool,
    dedup_cross: Option<PairSet>,
}

impl BroadPhaseCursor {
    /// Unpack `[obj_len, a_len, b_len, has_group_b, max_pairs, ...obj_ids, ...group_a, ...group_b]`.
    pub fn from_packed(aabbs_f64: &[f64], packed: &[u32], margin: f64) -> Option<Self> {
        let &[obj_len, a_len, b_len, has_b, max_pairs, ..] = packed else { return None; };
        if a_len == 0 { return None; }
        let mut off = 5;
        let obj = take_u32_slice(packed, &mut off, obj_len as usize);
        let group_a = take_u32_slice(packed, &mut off, a_len as usize);
        let group_b = take_u32_slice(packed, &mut off, b_len as usize);
        let limit = if max_pairs == u32::MAX { usize::MAX } else { max_pairs as usize };
        Some(Self::new(
            aabbs_f64,
            if obj.is_empty() { None } else { Some(obj) },
            group_a,
            if has_b != 0 { Some(group_b) } else { None },
            margin,
            limit,
            false,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new(
        aabbs_f64: &[f64],
        object_ids: Option<&[u32]>,
        group_a_in: &[u32],
        group_b_in: Option<&[u32]>,
        margin: f64,
        max_pairs: usize,
        dedup_cross: bool,
    ) -> Self {
        let n = aabbs_f64.len() / 6;
        let n_u32 = n as u32;
        let aabbs = aabbs_f64[..n * 6].to_vec();
        let obj_ids = object_ids.and_then(|ids| (ids.len() >= n).then(|| ids[..n].to_vec()));
        let group_a: Vec<u32> = group_a_in.iter().copied().filter(|&g| g < n_u32).collect();
        let group_b: Option<Vec<u32>> =
            group_b_in.map(|b| b.iter().copied().filter(|&g| g < n_u32).collect());
        let is_empty = group_a.is_empty() || matches!(&group_b, Some(b) if b.is_empty());
        let bvh = if is_empty {
            Bvh::build_indexed(&[])
        } else {
            let mut bounds = Vec::with_capacity(group_a.len());
            for &g in &group_a {
                bounds.push(read_aabb(&aabbs, g as usize));
            }
            Bvh::build_indexed(&bounds)
        };
        let use_dedup = dedup_cross && group_b.is_some();
        Self {
            aabbs_f64: aabbs, object_ids: obj_ids, group_a, group_b, bvh, margin, max_pairs,
            outer_idx: 0, hits: Vec::new(), hit_pos: 0, emitted_total: 0, done: is_empty,
            dedup_cross: use_dedup.then(PairSet::new),
        }
    }

    pub fn is_done(&self) -> bool { self.done }

    /// Emit up to `page_limit` candidate pairs: `[start_ordinal, accepted, dropped, done_u32, a0, b0, ...]`.
    pub fn next_page_packed(&mut self, page_limit: usize) -> Vec<u32> {
        let start_ordinal = self.emitted_total as u32;
        let cap = if self.done || page_limit == 0 { 4 } else { 4 + page_limit.min(32_768) * 2 };
        let mut out = Vec::with_capacity(cap);
        out.extend_from_slice(&[start_ordinal, 0, 0, u32::from(self.done)]);
        if self.done || page_limit == 0 {
            return out;
        }
        let mut accepted: u32 = 0;
        let mut dropped: u32 = 0;
        let outer = self.group_b.as_deref().unwrap_or(&self.group_a);
        let is_cross = self.group_b.is_some();

        loop {
            if self.hit_pos >= self.hits.len() {
                if self.outer_idx >= outer.len() {
                    self.done = true;
                    break;
                }
                self.hits.clear();
                self.hit_pos = 0;
                let query = read_aabb(&self.aabbs_f64, outer[self.outer_idx] as usize).inflate(self.margin);
                self.bvh.query_aabb_into(&query, &mut self.hits);
                self.outer_idx += 1;
                continue;
            }
            let cur_outer = self.outer_idx - 1;
            let hit = self.hits[self.hit_pos] as usize;
            self.hit_pos += 1;
            let (a_global, b_global) = if is_cross {
                (self.group_a[hit], outer[cur_outer])
            } else {
                if hit <= cur_outer { continue; }
                (outer[cur_outer], self.group_a[hit])
            };
            let same_obj = match &self.object_ids {
                Some(ids) => ids.get(a_global as usize) == ids.get(b_global as usize),
                None => a_global == b_global,
            };
            if same_obj { continue; }
            if let Some(seen) = self.dedup_cross.as_mut() {
                let (lo, hi) = if a_global < b_global { (a_global, b_global) } else { (b_global, a_global) };
                if !seen.insert(lo, hi) { continue; }
            }
            if self.emitted_total < self.max_pairs {
                out.push(a_global);
                out.push(b_global);
                self.emitted_total += 1;
                accepted += 1;
                if (accepted as usize) >= page_limit && self.emitted_total < self.max_pairs {
                    break;
                }
            } else {
                dropped = dropped.saturating_add(1);
            }
        }
        out[1..4].copy_from_slice(&[accepted, dropped, u32::from(self.done)]);
        out
    }
}
