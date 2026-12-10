// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Resumable paged broad-phase candidate cursor matching TS `broad.ts`
//! bit-for-bit (exact BVH split/visit order, asymmetric self vs cross-group
//! inflation, `sameClashObject` skipping BEFORE counting, and run-global
//! `maxCandidatePairs` accounting) without ever materializing all candidate
//! pairs into memory at once.

use std::collections::HashSet;

use crate::aabb::Aabb;
use crate::bvh::Bvh;

/// One bounded page of broad-phase candidate pairs.
pub struct BroadPage {
    /// Interleaved `[a0, b0, a1, b1, ...]` GLOBAL element indices.
    pub pairs: Vec<u32>,
    /// Starting ordinal (0-based) of the first pair in this page.
    pub start_ordinal: u32,
    /// Number of candidate pairs accepted in this page (`pairs.len() / 2`).
    pub accepted: u32,
    /// Number of candidate pairs dropped due to `max_pairs` while finishing.
    pub dropped: u32,
    /// True once no further candidates remain.
    pub done: bool,
}

/// Paged broad-phase iterator over `group_a` × (`group_b` or self).
pub struct BroadPhaseCursor {
    aabbs: Vec<Aabb>,
    object_ids: Vec<u32>,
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
    dedup_cross: Option<HashSet<(u32, u32)>>,
}

impl BroadPhaseCursor {
    /// Build a broad-phase cursor over flat `f64` AABBs (`6` per element).
    ///
    /// `object_ids`: optional dense IDs per element (`same_object(a, b)` iff
    /// `object_ids[a] == object_ids[b]`). When omitted, falls back to index
    /// equality (`a == b`).
    /// `dedup_cross`: when `true` (legacy `ClashSession::run_rule` ABI), deduplicates
    /// unordered cross-group pairs `(min(a,b), max(a,b))`; when `false` (TS `broad.ts`
    /// authoritative stream), emits every oriented cross-group hit.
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
        let mut aabbs = Vec::with_capacity(n);
        for e in 0..n {
            let o = e * 6;
            aabbs.push(Aabb::new(
                [aabbs_f64[o], aabbs_f64[o + 1], aabbs_f64[o + 2]],
                [aabbs_f64[o + 3], aabbs_f64[o + 4], aabbs_f64[o + 5]],
            ));
        }
        let obj_ids: Vec<u32> = match object_ids {
            Some(ids) if ids.len() >= n => ids[..n].to_vec(),
            _ => (0..n as u32).collect(),
        };
        let n_u32 = n as u32;
        let group_a: Vec<u32> = group_a_in.iter().copied().filter(|&g| g < n_u32).collect();
        let group_b: Option<Vec<u32>> =
            group_b_in.map(|b| b.iter().copied().filter(|&g| g < n_u32).collect());

        let is_empty = group_a.is_empty() || matches!(&group_b, Some(b) if b.is_empty());
        let bvh = if is_empty {
            Bvh::build(&[])
        } else {
            let items: Vec<(u32, Aabb)> = group_a
                .iter()
                .enumerate()
                .map(|(i, &g)| (i as u32, aabbs[g as usize]))
                .collect();
            Bvh::build(&items)
        };

        let use_dedup = dedup_cross && group_b.is_some();
        Self {
            aabbs,
            object_ids: obj_ids,
            group_a,
            group_b,
            bvh,
            margin,
            max_pairs,
            outer_idx: 0,
            hits: Vec::new(),
            hit_pos: 0,
            emitted_total: 0,
            done: is_empty,
            dedup_cross: if use_dedup { Some(HashSet::new()) } else { None },
        }
    }

    pub fn is_done(&self) -> bool {
        self.done
    }

    /// Emit up to `page_limit` candidate pairs. When `max_pairs` is reached,
    /// finishes scanning remaining pairs strictly to compute exact `dropped`.
    pub fn next_page(&mut self, page_limit: usize) -> BroadPage {
        let start_ordinal = self.emitted_total as u32;
        if self.done || page_limit == 0 {
            return BroadPage {
                pairs: Vec::new(),
                start_ordinal,
                accepted: 0,
                dropped: 0,
                done: self.done,
            };
        }

        let mut pairs = Vec::with_capacity(page_limit.min(32_768).saturating_mul(2));
        let mut accepted: u32 = 0;
        let mut dropped: u32 = 0;
        let outer_len = match &self.group_b {
            Some(gb) => gb.len(),
            None => self.group_a.len(),
        };

        loop {
            if self.hit_pos >= self.hits.len() {
                if self.outer_idx >= outer_len {
                    self.done = true;
                    break;
                }
                self.hits.clear();
                self.hit_pos = 0;
                let query_global = match &self.group_b {
                    Some(gb) => gb[self.outer_idx],
                    None => self.group_a[self.outer_idx],
                };
                let query = self.aabbs[query_global as usize].inflate(self.margin);
                self.bvh.query_aabb_into(&query, &mut self.hits);
                self.outer_idx += 1;
                continue;
            }

            let cur_outer = self.outer_idx - 1;
            let hit = self.hits[self.hit_pos] as usize;
            self.hit_pos += 1;

            let (a_global, b_global) = match &self.group_b {
                Some(gb) => (self.group_a[hit], gb[cur_outer]),
                None => {
                    if hit <= cur_outer {
                        continue;
                    }
                    (self.group_a[cur_outer], self.group_a[hit])
                }
            };

            if self.object_ids[a_global as usize] == self.object_ids[b_global as usize] {
                continue;
            }
            if let Some(seen) = self.dedup_cross.as_mut() {
                let key = if a_global < b_global { (a_global, b_global) } else { (b_global, a_global) };
                if !seen.insert(key) {
                    continue;
                }
            }

            if self.emitted_total < self.max_pairs {
                pairs.push(a_global);
                pairs.push(b_global);
                self.emitted_total += 1;
                accepted += 1;
                if (accepted as usize) >= page_limit && self.emitted_total < self.max_pairs {
                    break;
                }
            } else {
                dropped = dropped.saturating_add(1);
            }
        }

        BroadPage {
            pairs,
            start_ordinal,
            accepted,
            dropped,
            done: self.done,
        }
    }
}
