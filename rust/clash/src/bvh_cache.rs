// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded LRU + Belady-evicted `TriMesh` BVH cache shared by `ClashSession`
//! and `ChunkWorker`. Uses a dense `id -> slot` index table instead of
//! `HashMap` for O(1) zero-hash lookups and zero `hashbrown` WASM code bloat.

use crate::tri_mesh::TriMesh;

struct CacheEntry {
    id: u32,
    mesh: TriMesh,
    last_use: u64,
    bytes: usize,
}

pub(crate) struct BvhLruCache {
    /// Dense `id -> (slot + 1)` table (`0` means absent).
    slots: Vec<u32>,
    entries: Vec<CacheEntry>,
    total_bytes: usize,
    max_bytes: usize,
    clock: u64,
}

impl BvhLruCache {
    pub(crate) fn new(max_bytes: usize) -> Self {
        Self { slots: Vec::new(), entries: Vec::new(), total_bytes: 0, max_bytes, clock: 0 }
    }

    pub(crate) fn clear(&mut self) {
        for e in &self.entries {
            if let Some(slot) = self.slots.get_mut(e.id as usize) {
                *slot = 0;
            }
        }
        self.entries.clear();
        self.total_bytes = 0;
        self.clock = 0;
    }

    pub(crate) fn set_max_bytes(&mut self, max_bytes: usize) {
        self.max_bytes = max_bytes;
        self.evict_to_fit(0, None, None);
    }

    pub(crate) fn remove(&mut self, id: u32) {
        let Some(&slot_plus_one) = self.slots.get(id as usize) else { return; };
        if slot_plus_one == 0 { return; }
        let idx = (slot_plus_one - 1) as usize;
        self.slots[id as usize] = 0;
        let removed = self.entries.swap_remove(idx);
        self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
        if idx < self.entries.len() {
            let moved_id = self.entries[idx].id as usize;
            self.slots[moved_id] = (idx + 1) as u32;
        }
    }

    pub(crate) fn touch(&mut self, id: u32) -> bool {
        self.clock += 1;
        let Some(&slot_plus_one) = self.slots.get(id as usize) else { return false; };
        if slot_plus_one == 0 { return false; }
        self.entries[(slot_plus_one - 1) as usize].last_use = self.clock;
        true
    }

    pub(crate) fn insert(&mut self, id: u32, mesh: TriMesh, protected: Option<u32>) {
        self.clock += 1;
        let bytes = mesh.mem_bytes();
        let uid = id as usize;
        if uid >= self.slots.len() {
            self.slots.resize(uid + 1, 0);
        }
        if self.slots[uid] != 0 {
            self.remove(id);
        }
        self.evict_to_fit(bytes, Some(id), protected);
        let idx = self.entries.len();
        self.total_bytes = self.total_bytes.saturating_add(bytes);
        self.entries.push(CacheEntry { id, mesh, last_use: self.clock, bytes });
        self.slots[uid] = (idx + 1) as u32;
    }

    pub(crate) fn get_pair(&self, id_a: u32, id_b: u32) -> (&TriMesh, &TriMesh) {
        let sa = (self.slots[id_a as usize] - 1) as usize;
        let sb = (self.slots[id_b as usize] - 1) as usize;
        (&self.entries[sa].mesh, &self.entries[sb].mesh)
    }

    fn evict_to_fit(&mut self, incoming: usize, protect_a: Option<u32>, protect_b: Option<u32>) {
        while self.total_bytes.saturating_add(incoming) > self.max_bytes {
            let mut best_id: Option<u32> = None;
            let mut best_use = u64::MAX;
            for e in &self.entries {
                if Some(e.id) == protect_a || Some(e.id) == protect_b {
                    continue;
                }
                if e.last_use < best_use {
                    best_use = e.last_use;
                    best_id = Some(e.id);
                }
            }
            let Some(victim_id) = best_id else { break; };
            self.remove(victim_id);
        }
    }
}
