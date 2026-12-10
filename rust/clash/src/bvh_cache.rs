// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded LRU + Belady-evicted `TriMesh` BVH cache shared by `ClashSession`
//! and `ChunkWorker` (non-generic to avoid WASM code-size duplication).

use std::collections::HashMap;

use crate::tri_mesh::TriMesh;

struct CacheEntry {
    mesh: TriMesh,
    last_use: u64,
    bytes: usize,
}

pub(crate) struct BvhLruCache {
    entries: HashMap<u32, CacheEntry>,
    total_bytes: usize,
    max_bytes: usize,
    clock: u64,
}

impl BvhLruCache {
    pub(crate) fn new(max_bytes: usize) -> Self {
        Self { entries: HashMap::new(), total_bytes: 0, max_bytes, clock: 0 }
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
        self.clock = 0;
    }

    pub(crate) fn set_max_bytes(&mut self, max_bytes: usize) {
        self.max_bytes = max_bytes;
        self.evict_to_fit(0, None, None);
    }

    pub(crate) fn remove(&mut self, id: u32) {
        if let Some(entry) = self.entries.remove(&id) {
            self.total_bytes = self.total_bytes.saturating_sub(entry.bytes);
        }
    }

    pub(crate) fn touch(&mut self, id: u32) -> bool {
        self.clock += 1;
        if let Some(entry) = self.entries.get_mut(&id) {
            entry.last_use = self.clock;
            return true;
        }
        false
    }

    pub(crate) fn insert(&mut self, id: u32, mesh: TriMesh, protected: Option<u32>) {
        self.clock += 1;
        let bytes = mesh.mem_bytes();
        self.evict_to_fit(bytes, Some(id), protected);
        self.total_bytes = self.total_bytes.saturating_add(bytes);
        self.entries.insert(id, CacheEntry { mesh, last_use: self.clock, bytes });
    }

    pub(crate) fn get_pair(&self, id_a: u32, id_b: u32) -> (&TriMesh, &TriMesh) {
        (
            &self.entries.get(&id_a).expect("id_a loaded").mesh,
            &self.entries.get(&id_b).expect("id_b loaded").mesh,
        )
    }

    fn evict_to_fit(&mut self, incoming: usize, protect_a: Option<u32>, protect_b: Option<u32>) {
        while self.total_bytes.saturating_add(incoming) > self.max_bytes {
            let victim = self
                .entries
                .iter()
                .filter(|(&k, _)| Some(k) != protect_a && Some(k) != protect_b)
                .min_by_key(|(_, v)| v.last_use)
                .map(|(&k, _)| k);
            let Some(victim_id) = victim else { break; };
            self.remove(victim_id);
        }
    }
}
