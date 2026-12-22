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
    let start = *off;
    *off = start + len;
    &packed[start..start + len]
}

pub(crate) fn read_aabb(flat: &[f64], e: usize) -> Aabb {
    let o = e * 6;
    match flat.get(o..o + 6) {
        Some(&[x0, y0, z0, x1, y1, z1]) => Aabb::new([x0, y0, z0], [x1, y1, z1]),
        _ => Aabb::new([0.0; 3], [0.0; 3]),
    }
}

/// Filter `< n_u32` and deduplicate preserving first-occurrence order using `O(|raw|)`
/// memory (no `O(N)` table). Strictly-increasing inputs take a zero-extra-alloc fast path.
fn dedup_group(raw: &[u32], n_u32: u32) -> (Vec<u32>, Option<Vec<u32>>) {
    let mut prev: Option<u32> = None;
    let mut strict = true;
    for &g in raw {
        if g >= n_u32 || prev.is_some_and(|p| g <= p) { strict = false; break; }
        prev = Some(g);
    }
    if strict { return (raw.to_vec(), None); }
    let mut sorted = Vec::with_capacity(raw.len());
    for &g in raw { if g < n_u32 { sorted.push(g); } }
    crate::tri_bvh::sort_dedup_u32(&mut sorted);
    let mut seen = vec![0u8; sorted.len()];
    let mut out = Vec::with_capacity(sorted.len());
    for &g in raw {
        let (mut lo, mut hi) = (0usize, sorted.len());
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if sorted[mid] < g { lo = mid + 1; } else { hi = mid; }
        }
        if lo < sorted.len() && sorted[lo] == g && seen[lo] == 0 {
            seen[lo] = 1;
            out.push(g);
        }
    }
    (out, Some(sorted))
}

fn sorted_slices_overlap(a: &[u32], b: &[u32]) -> bool {
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        if a[i] == b[j] { return true; }
        if a[i] < b[j] { i += 1; } else { j += 1; }
    }
    false
}

const IN_A_BIT: u32 = 1 << 31;
const B_POS_MASK: u32 = !IN_A_BIT;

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
    /// Present only when `group_a` and `group_b` overlap: bit 31 = `g ∈ group_a`,
    /// low 31 bits = `g`'s unique index in `group_b` (or `B_POS_MASK` if absent).
    /// Gives exact unordered cross-group dedup in `O(N)` memory even under `max_pairs = 1`.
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
        if !aabbs_f64.len().is_multiple_of(6)
            || (obj_len != 0 && (obj_len as usize) < aabbs_f64.len() / 6)
        {
            return Err("truncated packed body");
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
        let obj_ids = object_ids.map(|ids| ids[..ids.len().min(n)].to_vec());

        let (group_a, sorted_a) = dedup_group(group_a_in, n_u32);
        let (group_b, sorted_b) = match group_b_in {
            Some(b_in) => {
                let (gb, sb) = dedup_group(b_in, n_u32);
                (Some(gb), sb)
            }
            None => (None, None),
        };

        let is_empty = group_a.is_empty() || matches!(&group_b, Some(b) if b.is_empty());
        let has_overlap = !is_empty
            && group_b.as_deref().is_some_and(|gb| {
                let sa = sorted_a.as_deref().unwrap_or(&group_a);
                let sb = sorted_b.as_deref().unwrap_or(gb);
                sorted_slices_overlap(sa, sb)
            });
        let b_pos = if has_overlap {
            let mut bp = vec![B_POS_MASK; n];
            if let Some(gb) = &group_b {
                for (pos, &g) in gb.iter().enumerate() { bp[g as usize] = pos as u32; }
            }
            for &g in &group_a { bp[g as usize] |= IN_A_BIT; }
            bp
        } else {
            Vec::new()
        };

        let bvh = if is_empty {
            Bvh::build_indexed(&[])
        } else {
            let mut bounds = Vec::with_capacity(group_a.len());
            for &g in &group_a { bounds.push(read_aabb(&aabbs, g as usize)); }
            Bvh::build_indexed(&bounds)
        };
        Self {
            aabbs_f64: aabbs, object_ids: obj_ids, group_a, group_b, bvh, margin, max_pairs,
            outer_idx: 0, hits: Vec::new(), hit_pos: 0, emitted_total: 0, done: is_empty,
            b_pos,
        }
    }

    pub fn is_done(&self) -> bool { self.done }

    #[cfg(test)]
    pub(crate) fn dedup_table_capacities(&self) -> (usize, usize) {
        (0, self.b_pos.capacity())
    }

    /// Return `[start_ordinal, accepted, dropped, done_u32, a0, b0, ...]`.
    /// Accepted and dropped pairs share the page limit. Once the cap is reached,
    /// a page may contain only a dropped count. Keep reading until done.
    /// A zero limit inspects the cursor without advancing it.
    pub fn next_page_packed(&mut self, page_limit: usize) -> Vec<u32> {
        let start_ordinal = self.emitted_total as u32;
        let remaining = self.max_pairs - self.emitted_total;
        let reserve = if self.done { 0 } else { page_limit.min(remaining).min(32_768) };
        let mut out = Vec::with_capacity(4 + reserve * 2);
        out.extend_from_slice(&[start_ordinal, 0, 0, u32::from(self.done)]);
        if self.done || page_limit == 0 {
            return out;
        }
        // Both counts must fit in the packed header, including on 64-bit hosts.
        let page_limit = u32::try_from(page_limit).unwrap_or(u32::MAX);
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
            let same_obj = a_global == b_global
                || self.object_ids.as_deref().is_some_and(|ids| {
                    matches!(
                        (ids.get(a_global as usize), ids.get(b_global as usize)),
                        (Some(ia), Some(ib)) if ia == ib
                    )
                });
            if same_obj { continue; }
            if !self.b_pos.is_empty() {
                let prev_b = self.b_pos[a_global as usize] & B_POS_MASK;
                if prev_b < (cur_outer as u32)
                    && (self.b_pos[b_global as usize] & IN_A_BIT) != 0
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
            } else {
                dropped += 1;
            }
            if accepted + dropped == page_limit {
                break;
            }
        }
        out[1..4].copy_from_slice(&[accepted, dropped, u32::from(self.done)]);
        out
    }
}
