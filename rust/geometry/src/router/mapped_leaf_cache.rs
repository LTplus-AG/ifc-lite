// SPDX-License-Identifier: MPL-2.0
//! Flat styled IfcMappedItem leaves (#13915). Cache only the local item, so
//! every occurrence still walks the map, pays the logical budget and resolves
//! its own ids, styles, transforms, source hygiene and opening cuts.
use crate::resource::mesh::resident_bytes;
use crate::router::{GeometryRouter, ProcessorOrigin};
use crate::{Mesh, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use rustc_hash::FxHashMap;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

/// Split the model's 8 MiB and 2048 entries across independent locks. One
/// lock for all lookups and evictions serialized native pipe-heavy jobs.
const SHARDS: usize = 8;
const MAX_BYTES: u64 = 8 * 1024 * 1024 / SHARDS as u64;
const MAX_ENTRIES: usize = 2048 / SHARDS;
const HISTORY: usize = 1024;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct MappedKey {
    item: u32,
    quality: TessellationQuality,
    strict: bool,
    local_frame: bool,
    scale: u64,
    length: u64,
    angle: u64,
    rtc: [u64; 3],
}

impl MappedKey {
    // Take separate high bits for the shard and admission history. Adjacent
    // solids can have STEP ids spaced by a constant power of two.
    fn bucket(&self) -> usize {
        let hash = self.item.wrapping_mul(0x9e37_79b9);
        (hash >> (u32::BITS - (SHARDS * HISTORY).ilog2())) as usize
    }

    pub(in crate::router) fn new(
        router: &GeometryRouter,
        item: &DecodedEntity,
        decoder: &EntityDecoder,
        rtc: (f64, f64, f64),
    ) -> Option<Self> {
        // Only the full, immutable source has stable leaf identities. A
        // sparse arena may acquire missing references between batches.
        if decoder.is_sparse()
            || router.in_cut_frame()
            || router.length_unit_refused()
            || router.output_instancing_plan().is_some()
            || router.processor_origin(&item.ifc_type) != Some(ProcessorOrigin::Builtin)
        {
            return None;
        }
        let (length, angle) = decoder.cached_unit_scales()?;
        Some(Self {
            item: item.id,
            quality: router.tessellation_quality(),
            strict: decoder.strict_reals(),
            local_frame: router.local_frame_enabled(),
            scale: router.unit_scale().to_bits(),
            length: length.to_bits(),
            angle: angle.to_bits(),
            rtc: [rtc.0.to_bits(), rtc.1.to_bits(), rtc.2.to_bits()],
        })
    }
}

struct Entry {
    mesh: Arc<Mesh>,
    rep: Option<u128>,
    referenced: bool,
}

#[derive(Default)]
pub(in crate::router) struct MappedLeaves([Mutex<Shard>; SHARDS]);

impl MappedLeaves {
    fn index(key: &MappedKey) -> usize {
        key.bucket() / HISTORY
    }

    fn shard(&self, key: &MappedKey) -> std::sync::MutexGuard<'_, Shard> {
        self.0[Self::index(key)]
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    pub(in crate::router) fn get(&self, key: &MappedKey) -> Option<(Arc<Mesh>, Option<u128>)> {
        self.shard(key).get(key)
    }

    pub(in crate::router) fn insert(&self, key: MappedKey, mesh: Arc<Mesh>, rep: Option<u128>) {
        let Ok(bytes) = resident_bytes(&mesh) else {
            return;
        };
        if bytes <= MAX_BYTES {
            self.shard(&key).insert(key, &mesh, rep, bytes);
        }
    }
}

/// Give reused catalogue parts a second chance as one-off sources stream
/// through. Only the occurrence gets a deep copy, outside the lock.
#[derive(Default)]
struct Shard {
    entries: FxHashMap<MappedKey, Entry>,
    order: VecDeque<(MappedKey, u64)>,
    history: Vec<u32>,
    bytes: u64,
}

impl Shard {
    fn get(&mut self, key: &MappedKey) -> Option<(Arc<Mesh>, Option<u128>)> {
        let entry = self.entries.get_mut(key)?;
        entry.referenced = true;
        Some((Arc::clone(&entry.mesh), entry.rep))
    }

    fn insert(&mut self, key: MappedKey, mesh: &Arc<Mesh>, rep: Option<u128>, bytes: u64) {
        // Two native jobs may have meshed the same leaf concurrently.
        if self.entries.contains_key(&key) {
            return;
        }
        // Once full, don't evict catalogue parts for a stream of unique runs.
        // Remember only ids (32 KiB per model). A collision can delay admission
        // but never substitutes for a full key comparison on a hit.
        if self.bytes + bytes > MAX_BYTES || self.entries.len() >= MAX_ENTRIES {
            if self.history.is_empty() {
                self.history.resize(HISTORY, 0);
            }
            let slot = &mut self.history[key.bucket() % HISTORY];
            if std::mem::replace(slot, key.item) != key.item {
                return;
            }
        }
        while self.bytes + bytes > MAX_BYTES || self.entries.len() >= MAX_ENTRIES {
            // `MappedLeaves::insert` admits only `bytes <= MAX_BYTES`, so an empty shard never
            // enters this loop, whatever the size of the mesh in the file.
            let (old, size) = self.order.pop_front().expect("nonempty mapped leaf cache");
            // At most one extra pass: the same lock excludes new hits.
            let entry = self.entries.get_mut(&old).expect("queued mapped leaf");
            if std::mem::take(&mut entry.referenced) {
                self.order.push_back((old, size));
                continue;
            }
            self.entries.remove(&old);
            self.bytes -= size;
        }
        self.bytes += bytes;
        self.order.push_back((key, bytes));
        self.entries.insert(
            key,
            Entry {
                mesh: Arc::clone(mesh),
                rep,
                referenced: false,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issue_13915_eviction_bounds_spare_capacity_and_metadata() {
        let cache = MappedLeaves::default();
        let key = |item| MappedKey {
            item,
            quality: TessellationQuality::Medium,
            strict: true,
            local_frame: false,
            scale: 1f64.to_bits(),
            length: 1f64.to_bits(),
            angle: 1f64.to_bits(),
            rtc: [0; 3],
        };
        let source = |bytes| {
            let mut mesh = Mesh::new();
            mesh.positions = Vec::with_capacity(bytes as usize / 4);
            mesh.positions.extend([1., 2., 3.]);
            Arc::new(mesh)
        };
        let mut ids = (1..).filter(|&id| MappedLeaves::index(&key(id)) == 0);
        let items: Vec<_> = ids.by_ref().take(10).map(key).collect();
        for &item in &items[..8] {
            cache.insert(item, source(MAX_BYTES / 8), None);
        }
        let hot = cache.get(&items[0]).unwrap().0;
        cache.insert(items[8], source(MAX_BYTES / 8), None);
        assert!(
            cache.get(&items[8]).is_none(),
            "one-off cannot displace a resident"
        );
        cache.insert(items[8], source(MAX_BYTES / 8), None);
        // Observe without another hit. Its second chance has been spent.
        assert!(Arc::ptr_eq(
            &hot,
            &cache.shard(&items[0]).entries[&items[0]].mesh
        ));
        assert!(cache.get(&items[1]).is_none(), "evict the one-off first");
        let bytes = cache.shard(&items[0]).bytes;
        cache.insert(items[8], source(12), None);
        cache.insert(items[9], source(MAX_BYTES + 4), None);
        cache.insert(items[9], source(MAX_BYTES + 4), None);
        assert_eq!(
            cache.shard(&items[0]).bytes,
            bytes,
            "racing and oversized inserts are ignored"
        );
        assert!(cache.get(&items[9]).is_none());
        for item in ids.take(MAX_ENTRIES + 1).map(key) {
            cache.insert(item, source(12), None);
            cache.insert(item, source(12), None);
        }
        assert!(
            cache.get(&items[0]).is_none(),
            "a cold part eventually leaves"
        );
        let shard = cache.shard(&items[0]);
        assert_eq!(shard.entries.len(), MAX_ENTRIES);
        assert_eq!(shard.bytes, MAX_ENTRIES as u64 * 12);
    }
}
