// SPDX-License-Identifier: MPL-2.0
//! Representation-item cache admission and publication, split around the
//! selected item work that [`crate::program`] drives between them.
use super::item_dedup_cache::MappedKey;
use super::transforms::instancing_enabled;
use super::GeometryRouter;
use crate::{InstanceMeta, Mesh};
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use std::sync::Arc;

/// High tag bit distinguishing direct-solid rep_identity (a 128-bit local-mesh
/// content hash) from mapped-item rep_identity (a RepresentationMap entity id,
/// always < 2^32), so the two id spaces can never collide in `collate_instances`.
/// Bit 127 is set on direct-solid ids and clear on mapped ids; it costs one hash
/// bit (127 effective), still content-addressing grade.
const DIRECT_SOLID_TAG: u128 = 1u128 << 127;

/// Publication capability retained by the cache controller while the item runs.
pub(crate) enum CacheContext {
    Structural { key: u128, failure_mark: Option<usize>, op_mark: u64 },
    Mapped { key: MappedKey, source: Option<Arc<Mesh>> },
    Uncached,
}

pub(crate) enum CacheAdmission {
    Hit(Mesh),
    Miss(CacheContext),
}

impl GeometryRouter {
    /// The router's execution owner identity: instance plus configuration
    /// generation, bumped by every setter that changes item geometry. Scoped
    /// triangle order and ordinary cache population leave it unchanged.
    pub fn execution_identity(&self) -> ifc_lite_core::execution_owner::ExecutionIdentity {
        self.execution_owner.identity()
    }

    /// Reserve this router for one product until the owned lease drops. Nested
    /// geometry calls within that product stay legal; the lease holds no
    /// `RefCell` borrow, processor or cache lock.
    pub fn try_execution_lease(
        &self,
    ) -> Result<ifc_lite_core::execution_owner::ExecutionLease, ifc_lite_core::execution_owner::ExecutionLeaseError>
    {
        self.execution_owner.try_lease()
    }

    /// Look the item up in the content-dedup cache. A hit clones the cached
    /// item mesh and stamps its STORED rep_identity (no per-occurrence re-hash);
    /// meshing is skipped entirely. For a mapped leaf outside structural
    /// dedup (e.g. swept disks), try the bounded model-local cache instead.
    pub(crate) fn admit_item_cache(
        &self,
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
        offset_meters: (f64, f64, f64),
        mapped_leaf: bool,
    ) -> crate::Result<CacheAdmission> {
        // The shared content-dedup cache has no admission owner: bounded
        // execution refuses it before any lookup.
        self.check_item_dedup_coverage()?;
        let dedup_key = self.item_dedup_key_in_frame(item, decoder, offset_meters);
        if let (Some(key), Some(cache)) = (dedup_key, self.item_dedup_cache.as_ref()) {
            let hit = cache
                .meshes
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&key)
                .cloned();
            if let Some(entry) = hit {
                let (mesh, rep) = (entry.0.clone(), entry.1);
                return Ok(CacheAdmission::Hit(stamp_direct_instance(mesh, rep)));
            }
            // #4083: snapshot this processor's failure log before building.
            // If a racing router already claimed the same diagnostic, only
            // records added by this item can be retracted at publication.
            let failure_mark = self.processors.get(&item.ifc_type, self.schema)
                .map(|p| p.bool_failure_count());
            // #14149: and the budget consultation count, so publication can
            // tell whether the item's result could depend on the budget.
            let op_mark = crate::kernel::budget::op_sequence();
            return Ok(CacheAdmission::Miss(CacheContext::Structural { key, failure_mark, op_mark }));
        }

        if let (true, Some(cache)) = (mapped_leaf, &self.item_dedup_cache) {
            if let Some(key) = MappedKey::new(self, item, decoder, offset_meters) {
                let hit = cache.mapped.get(&key);
                if let Some((mesh, rep)) = hit {
                    return Ok(CacheAdmission::Hit(stamp_direct_instance((*mesh).clone(), rep)));
                }
                return Ok(CacheAdmission::Miss(CacheContext::Mapped { key, source: None }));
            }
        }

        Ok(CacheAdmission::Miss(CacheContext::Uncached))
    }

    /// Router-local content-hash dedup of a freshly meshed item: buildings with
    /// repeated floors have identical geometry.
    ///
    /// Accounted execution admits the moved backing (spare Vec capacity
    /// included) before publication and keeps the publishing account alive with
    /// the router, so the residency outlives the request; every occurrence's
    /// returned copy is charged, hit or miss.
    pub(crate) fn accept_local_item_cache(&self, mesh: Mesh, context: &mut CacheContext) -> crate::Result<Mesh> {
        if mesh.positions.is_empty() {
            return Ok(mesh);
        }
        if crate::resource::is_active() {
            return self.accept_local_item_cache_accounted(mesh);
        }
        let cached = self.get_or_cache_by_hash(mesh);
        if let CacheContext::Mapped { source, .. } = context {
            *source = Some(Arc::clone(&cached));
        }
        Ok((*cached).clone())
    }

    /// The accounted publication of [`Self::accept_local_item_cache`], kept out
    /// of line so the default (unaccounted) item drain does not carry it.
    #[cold]
    #[inline(never)]
    fn accept_local_item_cache_accounted(&self, mesh: Mesh) -> crate::Result<Mesh> {
        let bytes = crate::resource::mesh::resident_bytes(&mesh)
            .map_err(|_| crate::resource::overflow())?;
        crate::resource::charge(crate::resource::Cost {
            live_bytes: bytes,
            ..Default::default()
        })?
        .retain();
        self.retain_local_resource_account()?;
        let cached = self.get_or_cache_by_hash(mesh);
        let (mesh, permit) = crate::resource::mesh::clone_mesh(&cached)?;
        permit.retain();
        Ok(mesh)
    }

    /// Publish a freshly meshed item under its structural hash and stamp the
    /// direct-solid rep identity computed by [`direct_rep_identity`].
    pub(crate) fn publish_item_cache(
        &self,
        item: &DecodedEntity,
        context: CacheContext,
        mesh: Mesh,
        rep: Option<u128>,
    ) -> Mesh {
        let Some(cache) = &self.item_dedup_cache else {
            return stamp_direct_instance(mesh, rep);
        };
        let (key, failure_mark, op_mark) = match context {
            CacheContext::Structural { key, failure_mark, op_mark } => (key, failure_mark, op_mark),
            CacheContext::Mapped { key, source: Some(source) } => {
                if !source.is_empty() && !crate::kernel::budget::tripped() {
                    cache.mapped.insert(key, source, rep);
                }
                return stamp_direct_instance(mesh, rep);
            }
            _ => return stamp_direct_instance(mesh, rep),
        };
        // If this item's processor recorded anything new, decide whether THIS
        // router keeps it: the item-dedup cache's `diagnostic_claimed` set
        // (shared with every router built from the same
        // `enable_content_dedup_shared` cache) lets exactly one racing router
        // keep the diagnostic for one claim; every other one retracts its own
        // copy of the same logical operation's record.
        //
        // The claim follows what later occurrences of the content see
        // (#14149). An item claims for itself only when its result is EMPTY
        // and BUDGET-INDEPENDENT: no budget-governed boolean ran for it and no
        // code path asked whether the budget had tripped (the budget's
        // `op_sequence` is unchanged since admission). Such a result is the
        // same in every trip state and never cached, so every identical item
        // misses and records, sequential or raced, and only re-runs of the
        // SAME item collapse. Every other result keeps the content claim it
        // had before #14149, so its counting is exactly as before: a
        // budget-dependent result can come back empty in one element and not
        // another (a tripped intersection), and whether a twin trips can
        // itself depend on scheduling (a cache hit spends no budget, a miss
        // does), so a per-item claim there would make totals depend on order
        // and thread count. Known limit (#14192): a claim can be won by an
        // attempt whose records are later discarded, so an item instance
        // shared with a product that meshes nothing still counts 0 or 1 by
        // schedule.
        //
        // Fixes ONLY the double-count half of #4083: two racing MISSES each
        // computing (and each initially recording) the same tear now collapse
        // to one record. Does NOT fix the omission half — a cache HIT never
        // reaches publication at all, so it still reports zero diagnostics
        // regardless of what the warm MISS recorded.
        if let Some(before) = failure_mark {
            if let Some(processor) = self.processor_for(&item.ifc_type) {
                if processor.bool_failure_count() > before {
                    let independent = crate::kernel::budget::op_sequence() == op_mark;
                    let owner = (mesh.positions.is_empty() && independent).then_some(item.id);
                    if !cache.claim_diagnostic(key, owner) {
                        processor.truncate_bool_failures_to(before);
                    }
                }
            }
        }

        // Cache the freshly-meshed item under its structural hash. Two exclusions:
        //  - empty meshes (unsupported/degenerate geometry);
        //  - results produced once the per-element CSG budget has tripped. On a
        //    trip the boolean bails and `subtract_mesh` returns the UNCUT host
        //    (records `OperandTooLarge`); since the dedup key is budget-independent
        //    (structure/quality/scale/RTC), caching that fallback would serve the
        //    wrong (uncut) mesh to later identical booleans in a fresh-budget
        //    element (`budget::begin_element()` resets per element). Correctness of
        //    the cut wins over deduping a degraded result. (#1257 review P1.)
        if !mesh.positions.is_empty() && !crate::kernel::budget::tripped() {
            // Clone into the Arc BEFORE locking: a mesh deep-copy inside the
            // single-Mutex critical section serializes the pool on every miss.
            let cached = Arc::new((mesh.clone(), rep));
            cache
                .meshes
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(key, cached);
        }
        stamp_direct_instance(mesh, rep)
    }
}

/// The direct-solid instancing `rep_identity` for a freshly-built,
/// pre-placement item mesh, or `None` when instancing is off / the mesh is
/// empty / it already carries metadata (mapped items). Source-free: FULL
/// 128-bit (non-sampling) hash, because rep_identity has no downstream
/// meshes_equal guard at the source and must be cross-worker consistent, so a
/// sampled-hash collision (#833 family) would silently group non-identical
/// geometry; 128-bit makes that ~2^-127. Computed ONCE per unique shape —
/// cache hits reuse the stored value instead of re-hashing.
pub(crate) fn direct_rep_identity(mesh: &Mesh) -> Option<u128> {
    if instancing_enabled() && mesh.instance_meta.is_none() && !mesh.positions.is_empty() {
        Some(GeometryRouter::compute_mesh_hash_full(mesh) | DIRECT_SOLID_TAG)
    } else {
        None
    }
}

/// Stamp a direct-solid item mesh with a KNOWN `rep_identity` (no re-hash) so
/// identical representations collate into a single template + per-occurrence
/// transforms. `None` is a no-op (instancing off / empty / already tagged).
fn stamp_direct_instance(mut mesh: Mesh, rep: Option<u128>) -> Mesh {
    if let Some(exact_rep) = rep {
        mesh.instance_meta = Some(InstanceMeta::instanceable(exact_rep, None));
    }
    mesh
}

#[cfg(test)]
#[path = "execution_owner_tests.rs"]
mod execution_owner_tests;
