// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Resumable paged broad-phase candidate cursor with strictly `O(N)` state
//! (no per-pair hash set) and exact unordered cross-group deduplication.

use crate::aabb::Aabb;
use crate::bvh::Bvh;

pub(crate) fn check_packed_len(packed: &[u32], header: usize, parts: &[usize]) -> Result<(), &'static str> {
    let mut total = header;
    for &p in parts {
        total = total.checked_add(p).ok_or("packed header overflow")?;
    }
    if packed.len() < total { return Err("truncated packed buffer"); }
    Ok(())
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
    /// Present only when `group_a` and `group_b` overlap: `in_a[g] != 0` iff `g ∈ group_a`,
    /// and `b_pos[g]` is `g`'s unique index in `group_b` (or `u32::MAX` if absent).
    /// Gives exact unordered cross-group dedup in `O(N)` memory even under `max_pairs = 1`.
    in_a: Vec<u8>,
    b_pos: Vec<u32>,
}

impl BroadPhaseCursor {
    /// Unpack `[obj_len, a_len, b_len, has_group_b, max_pairs, ...obj_ids, ...group_a, ...group_b]`.
    /// Returns `Err` on truncated headers or bodies; `[0, 0, 0, 0, 0]` cleanly clears (`Ok(None)`).
    pub fn from_packed(aabbs_f64: &[f64], packed: &[u32], margin: f64) -> Result<Option<Self>, &'static str> {
        let &[obj_len, a_len, b_len, has_b, max_pairs, ..] = packed else {
            return Err("truncated packed header");
        };
        check_packed_len(packed, 5, &[obj_len as usize, a_len as usize, b_len as usize])?;
        if a_len == 0 {
            return Ok(None);
        }
        let mut off = 5;
        let obj = take_u32_slice(packed, &mut off, obj_len as usize);
        let group_a = take_u32_slice(packed, &mut off, a_len as usize);
        let group_b = take_u32_slice(packed, &mut off, b_len as usize);
        let limit = if max_pairs == u32::MAX { usize::MAX } else { max_pairs as usize };
        Ok(Some(Self::new(
            aabbs_f64,
            if obj.is_empty() { None } else { Some(obj) },
            group_a,
            if has_b != 0 { Some(group_b) } else { None },
            margin,
            limit,
        )))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new(
        aabbs_f64: &[f64],
        object_ids: Option<&[u32]>,
        group_a_in: &[u32],
        group_b_in: Option<&[u32]>,
        margin: f64,
        max_pairs: usize,
    ) -> Self {
        let n = aabbs_f64.len() / 6;
        let n_u32 = n as u32;
        let aabbs = aabbs_f64[..n * 6].to_vec();
        let obj_ids = object_ids.and_then(|ids| (ids.len() >= n).then(|| ids[..n].to_vec()));

        let mut seen_a = vec![0u8; n];
        let mut group_a = Vec::with_capacity(group_a_in.len());
        for &g in group_a_in {
            if g < n_u32 && seen_a[g as usize] == 0 {
                seen_a[g as usize] = 1;
                group_a.push(g);
            }
        }

        let mut b_pos = Vec::new();
        let mut has_overlap = false;
        let group_b: Option<Vec<u32>> = group_b_in.map(|b_in| {
            let mut pos = vec![u32::MAX; n];
            let mut gb = Vec::with_capacity(b_in.len());
            for &g in b_in {
                if g < n_u32 && pos[g as usize] == u32::MAX {
                    pos[g as usize] = gb.len() as u32;
                    if seen_a[g as usize] != 0 { has_overlap = true; }
                    gb.push(g);
                }
            }
            if has_overlap { b_pos = pos; }
            gb
        });

        let is_empty = group_a.is_empty() || matches!(&group_b, Some(b) if b.is_empty());
        let bvh = if is_empty {
            Bvh::build_indexed(&[])
        } else {
            let mut bounds = Vec::with_capacity(group_a.len());
            for &g in &group_a { bounds.push(read_aabb(&aabbs, g as usize)); }
            Bvh::build_indexed(&bounds)
        };
        let in_a = if has_overlap && !is_empty { seen_a } else { Vec::new() };
        if is_empty { b_pos.clear(); }
        Self {
            aabbs_f64: aabbs, object_ids: obj_ids, group_a, group_b, bvh, margin, max_pairs,
            outer_idx: 0, hits: Vec::new(), hit_pos: 0, emitted_total: 0, done: is_empty,
            in_a, b_pos,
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
            if !self.b_pos.is_empty() {
                let prev_b = self.b_pos[a_global as usize];
                if prev_b < (cur_outer as u32)
                    && self.in_a[b_global as usize] != 0
                    && read_aabb(&self.aabbs_f64, a_global as usize)
                        .inflate(self.margin)
                        .intersects(&read_aabb(&self.aabbs_f64, b_global as usize))
                {
                    continue;
                }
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
