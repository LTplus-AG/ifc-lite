// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Incremental discovery and retry of shared placements.

use super::core::UnboundedStreamScannerCore;
use super::placement::STALE_SLOT;
use super::wire::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeSet;

const MAX_PENDING: usize = 16_384;

// The matrix can outlive its local pair. Keep the definition's loss flag
// with its dependencies until replacement, seeding or invalidation.
struct PromotedInputs {
    ids: [u32; 4],
    counted: bool,
}

#[derive(Default)]
pub(super) struct Promotions {
    // Child counts follow the lifetime of the local placement table.
    children: FxHashMap<u32, u32>,
    // A clipped definition already charged its loss. These IDs follow the
    // local pairs through retries and compaction, including non-root parents.
    pub(super) counted: FxHashSet<u32>,
    // Keep this allowance until compaction, even when a shared axis wakes
    // the entire pending set and the next chunk still needs a recent child.
    pub(super) peak_pending: usize,
    // (missing STEP id, placement id). Zero sorts ready work first, in ID
    // order. At most two keys per pending ID: a missing dependency and
    // the axis whose replacement could change that dependency.
    work: BTreeSet<(u32, u32)>,
    // Only promoted matrices need invalidation. At most four input IDs
    // (axis, point, two directions) per shared slot, even after eviction.
    inputs: FxHashMap<u32, PromotedInputs>,
    dependents: BTreeSet<(u32, u32)>,
    // Invalidated matrices awaiting a rebuild, with the inputs they were
    // promoted from. Each was present then, so one missing now was evicted.
    // At most one entry per shared slot.
    rebuilds: FxHashMap<u32, [u32; 4]>,
}

impl UnboundedStreamScannerCore {
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn remember_shared_inputs(&mut self, pid: u32, axis: u32, counted: bool) {
        let Some(slot) = self.m_get(M_AXES, axis) else { return; };
        let start = slot as usize * 4;
        let quad = &self.v(V_AXIS_QUADS)[start..start + 3];
        let ids = [axis, quad[0], quad[1], quad[2]];
        self.promotions.inputs.insert(pid, PromotedInputs { ids, counted });
        for id in ids {
            if id != 0 { self.promotions.dependents.insert((id, pid)); }
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn forget_shared_inputs(&mut self, pid: u32) -> Option<([u32; 4], bool)> {
        self.promotions.rebuilds.remove(&pid);
        let PromotedInputs { ids, counted } = self.promotions.inputs.remove(&pid)?;
        for id in ids {
            if id != 0 { self.promotions.dependents.remove(&(id, pid)); }
        }
        Some((ids, counted))
    }

    /// Whether a rebuild waits on an input of its original promotion that a
    /// slab eviction has since dropped. Only a further redefinition could end
    /// that wait, and the superseded matrix is already published, so the
    /// caller reports a loss instead of waiting silently.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn rebuild_input_evicted(&self, pid: u32, input: u32) -> bool {
        input != 0
            && self.promotions.rebuilds.get(&pid).is_some_and(|ids| ids.contains(&input))
            && [M_AXES, M_POINT_SPANS, M_DIR_SPANS].iter().all(|&map| self.m_get(map, input).is_none())
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn invalidate_shared_input(&mut self, id: u32, out: &mut ChunkOutput) {
        while let Some(&key) = self.promotions.dependents.range((id, 0)..=(id, u32::MAX)).next() {
            let pid = key.1;
            self.promotions.dependents.remove(&key);
            let Some((ids, counted)) = self.forget_shared_inputs(pid) else { continue; };
            let Some(slot) = self.m_get(M_SHARED_PLACE, pid) else { continue; };
            let parent = self.v(V_SHARED_PARENTS)[(slot & !STALE_SLOT) as usize];
            let axis = ids[0];
            self.m_put(M_SHARED_PLACE, pid, slot | STALE_SLOT);
            self.promotions.rebuilds.insert(pid, ids);
            self.queue_placement(pid, 0, out, counted);
            if self.m_get(M_PENDING_PLACE, pid).is_some() && self.m_get(M_PLACEMENTS, pid).is_none() {
                // The matrix can outlive the local pair. Restore only the
                // affected pair if it has room in the bounded retry queue.
                self.store_placement(pid, parent, axis, counted);
            }
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn forget_pending(&mut self, id: u32) {
        if let Some(dep) = self.maps[M_PENDING_PLACE].remove(&id) {
            self.promotions.work.remove(&(dep, id));
            if let Some(axis) = self.axis_retry_key(id, dep) {
                self.promotions.work.remove(&(axis, id));
            }
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn axis_retry_key(&self, id: u32, dep: u32) -> Option<u32> {
        if dep == 0 { return None; }
        let (_, axis) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, id)?;
        (axis != 0 && axis != dep).then_some(axis)
    }

    // A zero dependency schedules a new root or spatial reference immediately.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn queue_placement(&mut self, pid: u32, dep: u32, out: &mut ChunkOutput, counted: bool) {
        if self.is_shared_settled(pid) || self.m_get(M_PENDING_PLACE, pid).is_some() { return; }
        if self.m(M_PENDING_PLACE).len() < MAX_PENDING {
            self.m_put(M_PENDING_PLACE, pid, dep);
            self.promotions.work.insert((dep, pid));
            if let Some(axis) = self.axis_retry_key(pid, dep) {
                self.promotions.work.insert((axis, pid));
            }
        } else if self.record_omitted_shared_placement(pid) && !counted {
            out.truncated_record_count += 1;
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn wake_placements(&mut self, dep: u32) {
        if dep == 0 || self.m(M_PENDING_PLACE).is_empty() { return; }
        while let Some(&(_, id)) = self.promotions.work.range((dep, 0)..=(dep, u32::MAX)).next() {
            self.forget_pending(id);
            self.m_put(M_PENDING_PLACE, id, 0);
            self.promotions.work.insert((0, id));
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn clear_local_placements(&mut self) {
        self.m_clear(M_PLACEMENTS);
        self.v_clear(V_PLACE_PAIRS);
        self.promotions.children.clear();
        self.promotions.counted.clear();
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn store_placement(&mut self, id: u32, parent: u32, axis: u32, counted: bool) {
        #[cfg(test)]
        { self.promotion_visits += 1; }
        if counted {
            self.promotions.counted.insert(id);
        } else {
            self.promotions.counted.remove(&id);
        }
        let old = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, id).map_or(0, |p| p.0);
        self.put_pair(M_PLACEMENTS, V_PLACE_PAIRS, id, parent, axis);
        if old == parent { return; }
        if let Some(n) = self.promotions.children.get_mut(&old) {
            *n -= 1;
            if *n == 0 {
                self.promotions.children.remove(&old);
            } else if *n == 1 && self.m_get(M_PENDING_PLACE, old).is_none() {
                // A replacement can undo the second child before this push ends.
                self.promotions.work.remove(&(0, old));
            }
        }
        if parent != 0 {
            let n = self.promotions.children.entry(parent).or_default();
            *n += 1;
            if *n == 2 && !self.is_shared_settled(parent) && self.m_get(M_PENDING_PLACE, parent).is_none() {
                self.promotions.work.insert((0, parent));
            }
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn promote_shared_placements(&mut self, out: &mut ChunkOutput) {
        let mut mat = [0.0f64; 12];
        while let Some(&(0, pid)) = self.promotions.work.first() {
            self.promotions.work.pop_first();
            #[cfg(test)]
            { self.promotion_visits += 1; }
            self.maps[M_PENDING_PLACE].remove(&pid);
            if self.is_shared_settled(pid) { continue; }
            let Some((parent, axis)) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, pid) else {
                self.queue_placement(pid, pid, out, false);
                continue;
            };
            let counted = self.promotions.counted.contains(&pid);
            if let Err(input) = self.local_affine_for_axis(axis, &mut mat) {
                if self.rebuild_input_evicted(pid, input) {
                    // Report now; a later redefinition of that input can
                    // still land the rebuild, and the omission is deduplicated.
                    self.promotions.rebuilds.remove(&pid);
                    if self.record_omitted_shared_placement(pid) && !counted {
                        out.truncated_record_count += 1;
                    }
                }
                self.queue_placement(pid, if input == 0 { pid } else { input }, out, counted);
                continue;
            }
            self.promotions.rebuilds.remove(&pid);
            let res = self.insert_shared_placement(pid, parent, &mat);
            if res == 2 {
                self.maps[M_OMITTED_SHARED].remove(&pid);
                self.remember_shared_inputs(pid, axis, counted);
                out.push_cols(COL_SHARED_PLACE_IDS, &[pid, parent]);
                extend_f64(&mut out.shared_place_mats, &mat);
            } else if res == 0 && self.record_omitted_shared_placement(pid) && !counted {
                out.truncated_record_count += 1;
            }
        }
    }
}
