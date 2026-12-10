// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded LRU + Belady-evicted `TriMesh` BVH cache shared by `ClashSession`
//! and `ChunkWorker`.

use std::collections::HashMap;

use crate::tri_mesh::TriMesh;

struct CacheEntry {
    mesh: TriMesh,
    last_use: u64,
    bytes: usize,
}

/// Per-worker / per-session `TriMesh` cache with a hard byte ceiling.
///
/// Combined with caller-driven `remaining_uses` ref-counting (Belady-optimal
/// immediate drop when an element's last pair completes), this guarantees
/// bounded BVH memory even on 100M+ triangle models.
pub(crate) struct BvhLruCache {
    entries: HashMap<u32, CacheEntry>,
    total_bytes: usize,
    max_bytes: usize,
    clock: u64,
}

impl BvhLruCache {
    pub(crate) fn new(max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            total_bytes: 0,
            max_bytes,
            clock: 0,
        }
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

    /// Immediately release element `id` (called when `remaining_uses[id] == 0`).
    pub(crate) fn remove(&mut self, id: u32) {
        if let Some(entry) = self.entries.remove(&id) {
            self.total_bytes = self.total_bytes.saturating_sub(entry.bytes);
        }
    }

    /// Ensure both `id_a` and `id_b` are resident without evicting each other,
    /// then invoke `f(&mesh_a, &mesh_b)`.
    pub(crate) fn with_pair<R>(
        &mut self,
        id_a: u32,
        id_b: u32,
        mut build: impl FnMut(u32) -> TriMesh,
        f: impl FnOnce(&TriMesh, &TriMesh) -> R,
    ) -> R {
        self.ensure_loaded(id_a, Some(id_b), &mut build);
        self.ensure_loaded(id_b, Some(id_a), &mut build);
        let mesh_a = &self.entries.get(&id_a).expect("id_a loaded").mesh;
        let mesh_b = &self.entries.get(&id_b).expect("id_b loaded").mesh;
        f(mesh_a, mesh_b)
    }

    fn ensure_loaded(
        &mut self,
        id: u32,
        protected: Option<u32>,
        build: &mut impl FnMut(u32) -> TriMesh,
    ) {
        self.clock += 1;
        if let Some(entry) = self.entries.get_mut(&id) {
            entry.last_use = self.clock;
            return;
        }
        let mesh = build(id);
        let bytes = mesh.mem_bytes();
        self.evict_to_fit(bytes, Some(id), protected);
        self.total_bytes = self.total_bytes.saturating_add(bytes);
        self.entries.insert(
            id,
            CacheEntry {
                mesh,
                last_use: self.clock,
                bytes,
            },
        );
    }

    fn evict_to_fit(&mut self, incoming: usize, protect_a: Option<u32>, protect_b: Option<u32>) {
        while self.total_bytes.saturating_add(incoming) > self.max_bytes {
            let victim = self
                .entries
                .iter()
                .filter(|(&k, _)| Some(k) != protect_a && Some(k) != protect_b)
                .min_by_key(|(_, v)| v.last_use)
                .map(|(&k, _)| k);
            let Some(victim_id) = victim else {
                break;
            };
            self.remove(victim_id);
        }
    }
}
