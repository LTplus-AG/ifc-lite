// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Soft-budget LRU + Belady-evicted `TriMesh` BVH cache using a dense
//! `id -> slot` table. Non-active entries are evicted once `total_bytes + bytes`
//! exceeds `max_bytes`, while the currently tested pair `(id, protected)` stays
//! pinned so narrow-phase evaluation can complete even if that pair alone exceeds
//! `max_bytes` (including `max_bytes == 0`).

use crate::tri_mesh::TriMesh;

struct CacheEntry {
    id: u32,
    mesh: TriMesh,
    last_use: u32,
    bytes: usize,
    /// The part of `bytes` held by the lazy shell split; `0` until counted.
    shell_bytes: usize,
}

pub(crate) struct BvhLruCache {
    /// Dense `id -> (slot + 1)` table (`0` means absent).
    slots: Vec<u32>,
    entries: Vec<CacheEntry>,
    total_bytes: usize,
    max_bytes: usize,
    clock: u32,
}

impl BvhLruCache {
    pub(crate) fn new(max_bytes: usize) -> Self {
        Self { slots: Vec::new(), entries: Vec::new(), total_bytes: 0, max_bytes, clock: 0 }
    }

    pub(crate) fn remove(&mut self, id: u32) {
        let Some(slot_ref) = self.slots.get_mut(id as usize) else { return; };
        let slot_plus_one = *slot_ref;
        if slot_plus_one == 0 { return; }
        *slot_ref = 0;
        let idx = (slot_plus_one - 1) as usize;
        let removed = self.entries.swap_remove(idx);
        self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
        if let Some(moved) = self.entries.get(idx) {
            if let Some(s) = self.slots.get_mut(moved.id as usize) {
                *s = (idx + 1) as u32;
            }
        }
    }

    pub(crate) fn touch(&mut self, id: u32) -> bool {
        self.clock = self.clock.wrapping_add(1);
        let Some(&slot_plus_one) = self.slots.get(id as usize) else { return false; };
        if slot_plus_one == 0 { return false; }
        if let Some(e) = self.entries.get_mut((slot_plus_one - 1) as usize) {
            e.last_use = self.clock;
            return true;
        }
        false
    }

    pub(crate) fn insert(&mut self, id: u32, mesh: TriMesh, protected: u32) {
        self.clock = self.clock.wrapping_add(1);
        let bytes = mesh.mem_bytes();
        let uid = id as usize;
        if uid >= self.slots.len() { self.slots.resize(uid + 1, 0); }
        if self.slots[uid] != 0 { self.remove(id); }
        while self.total_bytes.saturating_add(bytes) > self.max_bytes {
            let mut victim = u32::MAX;
            let mut best_use = u32::MAX;
            for e in &self.entries {
                if e.id == id || e.id == protected { continue; }
                if e.last_use < best_use {
                    best_use = e.last_use;
                    victim = e.id;
                }
            }
            if victim == u32::MAX { break; }
            self.remove(victim);
        }
        let idx = self.entries.len();
        self.total_bytes = self.total_bytes.saturating_add(bytes);
        self.entries.push(CacheEntry { id, mesh, last_use: self.clock, bytes, shell_bytes: 0 });
        self.slots[uid] = (idx + 1) as u32;
    }

    /// Count the shell splits that testing this pair filled in after `insert`
    /// measured the meshes. The next `insert` evicts for them.
    pub(crate) fn count_shells(&mut self, id_a: u32, id_b: u32) {
        for id in [id_a, id_b] {
            let slot = (self.slots[id as usize] - 1) as usize;
            let entry = &mut self.entries[slot];
            if entry.shell_bytes != 0 { continue; }
            entry.shell_bytes = entry.mesh.shells.mem_bytes();
            entry.bytes = entry.bytes.saturating_add(entry.shell_bytes);
            self.total_bytes = self.total_bytes.saturating_add(entry.shell_bytes);
        }
    }

    pub(crate) fn get_pair(&self, id_a: u32, id_b: u32) -> (&TriMesh, &TriMesh) {
        let sa = (self.slots[id_a as usize] - 1) as usize;
        let sb = (self.slots[id_b as usize] - 1) as usize;
        (&self.entries[sa].mesh, &self.entries[sb].mesh)
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize { self.entries.len() }
}
