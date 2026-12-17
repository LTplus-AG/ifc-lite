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
use std::sync::Arc;

/// Per model (per worker in the browser). Bound both the backing allocations
/// and the number of keys/headers. Don't let one large source flush the cache.
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 2048;
const MAX_ITEM_BYTES: u64 = MAX_BYTES / 8;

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

/// Give reused catalogue parts a second chance as one-off sources stream
/// through. Only the occurrence gets a deep copy, outside the lock.
#[derive(Default)]
pub(in crate::router) struct MappedLeaves {
    entries: FxHashMap<MappedKey, Entry>,
    order: VecDeque<(MappedKey, u64)>,
    bytes: u64,
}

impl MappedLeaves {
    pub(in crate::router) fn get(&mut self, key: &MappedKey) -> Option<(Arc<Mesh>, Option<u128>)> {
        let entry = self.entries.get_mut(key)?;
        entry.referenced = true;
        Some((Arc::clone(&entry.mesh), entry.rep))
    }

    pub(in crate::router) fn insert(&mut self, key: MappedKey, mesh: Arc<Mesh>, rep: Option<u128>) {
        // Two native jobs may have meshed the same leaf concurrently.
        if self.entries.contains_key(&key) {
            return;
        }
        let Ok(bytes) = resident_bytes(&mesh) else {
            return;
        };
        if bytes > MAX_ITEM_BYTES {
            return;
        }
        while self.bytes + bytes > MAX_BYTES || self.entries.len() >= MAX_ENTRIES {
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
        self.entries.insert(key, Entry { mesh, rep, referenced: false });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issue_13915_eviction_bounds_spare_capacity_and_metadata() {
        let mut cache = MappedLeaves::default();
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
        for id in 0..8 {
            cache.insert(key(id), source(MAX_ITEM_BYTES), None);
        }
        let hot = cache.get(&key(0)).unwrap().0;
        cache.insert(key(8), source(MAX_ITEM_BYTES), None);
        // Observe without another hit. Its second chance has been spent.
        assert!(Arc::ptr_eq(&hot, &cache.entries[&key(0)].mesh));
        assert!(cache.get(&key(1)).is_none(), "evict the one-off first");
        let bytes = cache.bytes;
        cache.insert(key(8), source(12), None);
        cache.insert(key(9), source(MAX_ITEM_BYTES + 4), None);
        assert_eq!(
            cache.bytes, bytes,
            "racing and oversized inserts are ignored"
        );
        assert!(cache.get(&key(9)).is_none());
        for id in 10..=10 + MAX_ENTRIES as u32 {
            cache.insert(key(id), source(12), None);
        }
        assert_eq!(cache.entries.len(), MAX_ENTRIES);
        assert!(cache.get(&key(0)).is_none(), "a cold part eventually leaves");
        assert!(cache.get(&key(10)).is_none());
        assert_eq!(cache.bytes, MAX_ENTRIES as u64 * 12);
    }
}
