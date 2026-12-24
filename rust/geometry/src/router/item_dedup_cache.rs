// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! [`ItemDedupCache`] and its backing [`ItemDedupCacheState`].

use super::diagnostics::ItemFailures;
use crate::Mesh;
use rustc_hash::FxHashMap;
use std::sync::{Arc, Mutex};

#[path = "mapped_leaf_cache.rs"]
mod mapped;
pub(super) use mapped::MappedKey;

/// Shared content-dedup cache: maps a 128-bit structural item hash to the
/// LOCAL (pre-placement, void-free, colour-free) item mesh PLUS its precomputed
/// instancing `rep_identity` (`Some` when instancing tagged it, else `None`).
/// Storing the rep beside the mesh lets a cache hit stamp it without re-running
/// the O(verts) `compute_mesh_hash_full` per occurrence. Build ONE per loaded
/// model with [`crate::GeometryRouter::new_dedup_cache`] and inject it into
/// every per-element / per-batch router via
/// [`crate::GeometryRouter::enable_content_dedup_shared`] so byte-identical
/// geometry is meshed once regardless of how the work is partitioned across
/// threads/batches.
///
/// An entry also holds the CSG failures recorded while its mesh was built. A hit
/// shares them with its own product, so every product that uses a failed
/// boolean reports it, whether it meshed the item or reused it (#4083). Nothing
/// about a failure is shared outside an entry, so neither element order nor the
/// winner of two racing misses decides whether an item reports.
pub type ItemDedupCache = Arc<ItemDedupCacheState>;

/// One published item. See [`ItemDedupCache`].
pub(super) struct CachedItem {
    pub(super) mesh: Arc<Mesh>,
    pub(super) rep: Option<u128>,
    /// `None` for an item that lost nothing.
    pub(super) reports: Option<ItemFailures>,
}

/// Backing state behind [`ItemDedupCache`]. Opaque outside this crate: every
/// field is private, and the only way to obtain or share one is
/// [`crate::GeometryRouter::new_dedup_cache`] /
/// [`crate::GeometryRouter::enable_content_dedup_shared`], so widening this
/// struct is not a public-API break for callers that follow that contract
/// (the only ones the type alias itself does not already lock into a
/// concrete map/lock shape).
#[derive(Default)]
pub struct ItemDedupCacheState {
    pub(super) meshes: Mutex<FxHashMap<u128, Arc<CachedItem>>>,
    /// Secondary index from direct-solid `rep_identity` (bit 127 set) to the
    /// first published [`Arc<Mesh>`], so every user of a repeated direct solid
    /// shares one unplaced source without copying it a second time.
    pub(super) by_rep_identity: Mutex<FxHashMap<u128, Arc<Mesh>>>,
    /// Same immutable model lifetime, separate from structural hash hits and
    /// from the merged source registry used for instance recovery (#13915).
    pub(super) mapped: mapped::MappedLeaves,
}

impl ItemDedupCacheState {
    /// Return the first published unplaced mesh for a direct-solid `rep_identity`.
    pub fn get_by_rep_identity(&self, rep_identity: u128) -> Option<Arc<Mesh>> {
        self.by_rep_identity
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&rep_identity)
            .cloned()
    }
}
