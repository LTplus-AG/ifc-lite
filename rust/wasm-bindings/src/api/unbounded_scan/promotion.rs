// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Incremental discovery and retry of shared placements.

use super::core::UnboundedStreamScannerCore;
use super::placement::STALE_SLOT;
use super::wire::*;
use rustc_hash::FxHashMap;
use std::collections::BTreeSet;

const MAX_PENDING: usize = 16_384;

#[derive(Default)]
pub(super) struct Promotions {
    // Child counts follow the lifetime of the local placement table.
    children: FxHashMap<u32, u32>,
    // Keep this allowance until compaction, even when a shared axis wakes
    // the entire pending set and the next chunk still needs a recent child.
    pub(super) peak_pending: usize,
    // (missing STEP id, placement id). Zero sorts ready work first, in ID
    // order. At most two keys per pending ID: a missing dependency and
    // the axis whose replacement could change that dependency.
    work: BTreeSet<(u32, u32)>,
    // Only promoted matrices need invalidation. At most four input IDs
    // (axis, point, two directions) per shared slot, even after eviction.
    inputs: FxHashMap<u32, [u32; 4]>,
    dependents: BTreeSet<(u32, u32)>,
}

impl UnboundedStreamScannerCore {
    fn remember_shared_inputs(&mut self, pid: u32, axis: u32) {
        let Some(slot) = self.m_get(M_AXES, axis) else { return; };
        let start = slot as usize * 4;
        let quad = &self.v(V_AXIS_QUADS)[start..start + 3];
        let inputs = [axis, quad[0], quad[1], quad[2]];
        self.promotions.inputs.insert(pid, inputs);
        for id in inputs {
            if id != 0 { self.promotions.dependents.insert((id, pid)); }
        }
    }

    pub(super) fn forget_shared_inputs(&mut self, pid: u32) -> Option<u32> {
        let inputs = self.promotions.inputs.remove(&pid)?;
        for id in inputs {
            if id != 0 { self.promotions.dependents.remove(&(id, pid)); }
        }
        Some(inputs[0])
    }

    pub(super) fn invalidate_shared_input(&mut self, id: u32, out: &mut ChunkOutput) {
        while let Some(&key) = self.promotions.dependents.range((id, 0)..=(id, u32::MAX)).next() {
            let pid = key.1;
            self.promotions.dependents.remove(&key);
            let Some(axis) = self.forget_shared_inputs(pid) else { continue; };
            let Some(slot) = self.m_get(M_SHARED_PLACE, pid) else { continue; };
            let parent = self.v(V_SHARED_PARENTS)[slot as usize];
            self.m_put(M_SHARED_PLACE, pid, slot | STALE_SLOT);
            self.queue_placement(pid, 0, out, false);
            if self.m_get(M_PENDING_PLACE, pid).is_some() && self.m_get(M_PLACEMENTS, pid).is_none() {
                // The matrix can outlive the local pair. Restore only the
                // affected pair if it has room in the bounded retry queue.
                self.store_placement(pid, parent, axis);
            }
        }
    }

    pub(super) fn forget_pending(&mut self, id: u32) {
        if let Some(dep) = self.maps[M_PENDING_PLACE].remove(&id) {
            self.promotions.work.remove(&(dep, id));
            if let Some(axis) = self.axis_retry_key(id, dep) {
                self.promotions.work.remove(&(axis, id));
            }
        }
    }

    fn axis_retry_key(&self, id: u32, dep: u32) -> Option<u32> {
        if dep == 0 { return None; }
        let (_, axis) = self.get_pair(M_PLACEMENTS, V_PLACE_PAIRS, id)?;
        (axis != 0 && axis != dep).then_some(axis)
    }

    // A zero dependency schedules a new root or spatial reference immediately.
    pub(super) fn queue_placement(&mut self, pid: u32, dep: u32, out: &mut ChunkOutput, counted: bool) {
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

    pub(super) fn wake_placements(&mut self, dep: u32) {
        if dep == 0 || self.m(M_PENDING_PLACE).is_empty() { return; }
        while let Some(&(_, id)) = self.promotions.work.range((dep, 0)..=(dep, u32::MAX)).next() {
            self.forget_pending(id);
            self.m_put(M_PENDING_PLACE, id, 0);
            self.promotions.work.insert((0, id));
        }
    }

    pub(super) fn clear_local_placements(&mut self) {
        self.m_clear(M_PLACEMENTS);
        self.v_clear(V_PLACE_PAIRS);
        self.promotions.children.clear();
    }

    pub(super) fn store_placement(&mut self, id: u32, parent: u32, axis: u32) {
        #[cfg(test)]
        { self.promotion_visits += 1; }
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

    fn missing_dependency(&self, axis: u32) -> u32 {
        let Some(slot) = self.m_get(M_AXES, axis) else { return axis; };
        let start = slot as usize * 4;
        let quad = &self.v(V_AXIS_QUADS)[start..start + 4];
        if quad[0] != 0 && self.m_get(M_POINT_SPANS, quad[0]).is_none() { return quad[0]; }
        for &dir in &quad[1..3] {
            if dir != 0 && self.m_get(M_DIR_SPANS, dir).is_none() { return dir; }
        }
        axis
    }

    pub(super) fn promote_shared_placements(&mut self, out: &mut ChunkOutput) {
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
            if !self.local_affine_for_axis(axis, &mut mat) {
                let dep = if axis == 0 { pid } else { self.missing_dependency(axis) };
                self.queue_placement(pid, dep, out, false);
                continue;
            }
            let res = self.insert_shared_placement(pid, parent, &mat);
            if res == 2 {
                self.maps[M_OMITTED_SHARED].remove(&pid);
                self.remember_shared_inputs(pid, axis);
                out.push_cols(COL_SHARED_PLACE_IDS, &[pid, parent]);
                extend_f64(&mut out.shared_place_mats, &mat);
            } else if res == 0 && self.record_omitted_shared_placement(pid) {
                out.truncated_record_count += 1;
            }
        }
    }
}
