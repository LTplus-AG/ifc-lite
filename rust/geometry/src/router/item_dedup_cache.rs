// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! [`ItemDedupCache`] and its backing [`ItemDedupCacheState`].
//!
//! Split out of `router/mod.rs` (module-size ratchet) when #4083's
//! `diagnostic_claimed` companion set gave the type its own doc-worthy shape.

use crate::Mesh;
use rustc_hash::{FxHashMap, FxHashSet};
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
/// Also carries `diagnostic_claimed` (#4083, double-count half only — see
/// [`ItemDedupCacheState::claim_diagnostic`]): a SEPARATE small key set, not a
/// diagnostic payload attached to `meshes`. It never changes what a mesh-cache
/// HIT returns (still no diagnostic — that omission half of #4083 is
/// untouched) and never gates mesh computation; it only lets two racing
/// routers that both MISS the mesh cache agree on which ONE of them keeps the
/// CSG diagnostic it independently recorded for that miss, so one logical
/// operation is not counted twice. A budget-independent empty result is
/// claimed per item; every other result by content (#14149).
pub type ItemDedupCache = Arc<ItemDedupCacheState>;

/// Backing state behind [`ItemDedupCache`]. Opaque outside this crate: every
/// field is private, and the only way to obtain or share one is
/// [`crate::GeometryRouter::new_dedup_cache`] /
/// [`crate::GeometryRouter::enable_content_dedup_shared`], so widening this
/// struct is not a public-API break for callers that follow that contract
/// (the only ones the type alias itself does not already lock into a
/// concrete map/lock shape).
#[derive(Default)]
pub struct ItemDedupCacheState {
    pub(super) meshes: Mutex<FxHashMap<u128, Arc<(Mesh, Option<u128>)>>>,
    /// Same immutable model lifetime, separate from structural hash hits and
    /// from the merged source registry used for instance recovery (#13915).
    pub(super) mapped: mapped::MappedLeaves,
    /// `(key, owner)` claims for which some router sharing this
    /// cache has already recorded a CSG diagnostic this pass. See
    /// [`Self::claim_diagnostic`].
    diagnostic_claimed: Mutex<FxHashSet<(u128, Option<u32>)>>,
}

impl ItemDedupCacheState {
    /// First caller for a given `key` and `owner` wins (returns `true`,
    /// meaning: keep the diagnostic you just recorded); every later caller for
    /// the SAME pair loses (returns `false`, meaning: discard it — another
    /// racing router already owns this logical operation's diagnostic). Never
    /// unclaims, so this is a per-pass latch, not a ref count.
    ///
    /// The winner must keep its record until its product's final drain: a
    /// strategy retry of the same product loses here too (#14192).
    ///
    /// `key` is the item's dedup key, or for an owned claim the mesh settings
    /// alone (`GeometryRouter::item_claim_key`).
    ///
    /// `owner` is the item's express id for an empty result that no
    /// budget-governed boolean or budget check touched (its
    /// `budget::op_sequence` unchanged since admission), and `None`
    /// otherwise (#14149). Such a result is the same in every trip state and
    /// never cached, so every identical item misses and records; a
    /// content-only claim retracted all but the first, and two walls that
    /// each dropped a boolean reported one. Every other result keeps the
    /// content claim, and so exactly its previous counting: whether a
    /// budget-dependent result is empty, and whether its element trips at
    /// all, can depend on scheduling, and racers with one content must agree
    /// on the claim.
    pub(super) fn claim_diagnostic(&self, key: u128, owner: Option<u32>) -> bool {
        self.diagnostic_claimed
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert((key, owner))
    }
}
