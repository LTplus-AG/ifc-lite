// SPDX-License-Identifier: MPL-2.0
//! Representation-item cache admission and publication, split around the
//! selected item work that [`crate::program`] drives between them.
use super::diagnostics::ItemFailures;
use super::item_dedup_cache::{CachedItem, ItemDedupCache, MappedKey};
use super::transforms::instancing_enabled;
use super::GeometryRouter;
use crate::{Error, InstanceMeta, Mesh};
use crate::representation::source_facts::{SourceFacts, SourceFactsStore};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use std::sync::Arc;

/// High tag bit distinguishing direct-solid rep_identity (a 128-bit local-mesh
/// content hash) from mapped-item rep_identity (a RepresentationMap entity id,
/// always < 2^32), so the two id spaces can never collide in `collate_instances`.
/// Bit 127 is set on direct-solid ids and clear on mapped ids; it costs one hash
/// bit (127 effective), still content-addressing grade.
const DIRECT_SOLID_TAG: u128 = 1u128 << 127;

/// Publication capability retained by the cache controller while the item runs.
pub(crate) enum CacheContext {
    Structural {
        key: u128,
        failure_mark: Option<usize>,
    },
    Mapped { key: MappedKey, source: Option<Arc<Mesh>> },
    Uncached,
}

pub(crate) enum CacheAdmission {
    /// The cached mesh, and the failures recorded while it was built.
    Hit(Mesh, Option<ItemFailures>),
    Miss(CacheContext),
}

impl GeometryRouter {
    /// The failure count before a plain mapped walk meshes one boolean. That walk
    /// bypasses the item cache, but the styled walk of the same product may
    /// already have reported the item (#14192). `None` when the item's failures
    /// are not reported per item.
    pub(crate) fn mapped_boolean_mark(&self, item: &DecodedEntity) -> Option<usize> {
        use ifc_lite_core::IfcType;
        if !matches!(
            item.ifc_type,
            IfcType::IfcBooleanResult | IfcType::IfcBooleanClippingResult
        ) {
            return None;
        }
        self.item_dedup_cache.as_ref()?;
        let processor = self.processor_for(&item.ifc_type)?;
        processor.boolean_recorder()?;
        Some(processor.bool_failure_count())
    }

    /// Report what a plain mapped walk's boolean recorded since `mark`.
    pub(crate) fn finish_mapped_boolean(&self, item: &DecodedEntity, mark: Option<usize>) {
        if let Some(reports) = mark.and_then(|before| self.take_item_reports(item, before)) {
            self.report_item(item.id, reports);
        }
    }

    /// Report what `item` recorded since `mark` before it failed with `error`:
    /// the next strategy meets the item again and fails alike. A program stop
    /// ends the product instead, and its records stay with the stopped ones.
    #[cold]
    #[inline(never)]
    pub(crate) fn finish_failed_item(&self, item: &DecodedEntity, mark: Option<usize>, error: &Error) {
        if !matches!(error, Error::ProgramStopped(_)) && !crate::resource::is_stopped() {
            self.finish_mapped_boolean(item, mark);
        }
    }

    /// Take the failures `item` recorded since `before`, usually none. The outer
    /// `None` is for a processor that counts failures but exposes no recorder to
    /// take them from; they then stay in its own log.
    fn take_item_reports(&self, item: &DecodedEntity, before: usize) -> Option<Option<ItemFailures>> {
        let processor = self.processor_for(&item.ifc_type)?;
        if processor.bool_failure_count() <= before {
            return Some(None);
        }
        let recorder = processor.boolean_recorder()?;
        Some(ItemFailures::new(recorder.take_failures_since(before)))
    }

    /// Give the current product the failures of `item`, meshed or cached. A
    /// product reports an item once, however often its walks and strategies
    /// reach it. A repeat is only counted, because a cut that lost an operand
    /// must not enter the cut cache.
    pub(crate) fn report_item(&self, item: u32, reports: Option<ItemFailures>) {
        let Some(reports) = reports else { return };
        let total = reports.total();
        if !self.csg_scope.item_reports.borrow_mut().add(item, reports) {
            let repeated = &self.csg_scope.repeated;
            repeated.set(repeated.get() + total);
        }
    }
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
                let mesh = stamp_direct_instance(entry.mesh.clone(), entry.rep);
                return Ok(CacheAdmission::Hit(mesh, entry.reports.clone()));
            }
            // Snapshot this processor's failure log before building, so
            // publication can tell which records this item added (#4083).
            let failure_mark = self.processors.get(&item.ifc_type, self.schema)
                .map(|p| p.bool_failure_count());
            return Ok(CacheAdmission::Miss(CacheContext::Structural {
                key,
                failure_mark,
            }));
        }

        if let (true, Some(cache)) = (mapped_leaf, &self.item_dedup_cache) {
            if let Some(key) = MappedKey::new(self, item, decoder, offset_meters) {
                return Ok(mapped_leaf_hit(cache, &key)
                    .unwrap_or(CacheAdmission::Miss(CacheContext::Mapped { key, source: None })));
            }
        }

        Ok(CacheAdmission::Miss(CacheContext::Uncached))
    }

    /// [`Self::admit_item_cache`] of a mapped leaf known by its id and type
    /// alone (`source_facts::is_unread`): a hit there without reading it, or
    /// `None` when the answer needs its record.
    pub(crate) fn admit_unread_leaf(
        &self,
        item: &DecodedEntity,
        decoder: &EntityDecoder,
        offset_meters: (f64, f64, f64),
    ) -> Option<CacheAdmission> {
        self.check_item_dedup_coverage().ok()?;
        let cache = self.item_dedup_cache.as_ref().filter(|_| !Self::has_structural_key(&item.ifc_type))?;
        mapped_leaf_hit(cache, &MappedKey::new(self, item, decoder, offset_meters)?)
    }

    /// The records known of this model's shared sources, when `decoder` may use
    /// them. A sparse source can still gain records, a lenient decoder reads
    /// what a strict one refuses, and an accounted request pays for its own.
    pub(crate) fn source_facts(&self, decoder: &EntityDecoder) -> Option<&Arc<SourceFactsStore>> {
        self.item_dedup_cache
            .as_ref()
            .filter(|_| decoder.strict_reals() && !decoder.is_sparse() && !crate::resource::is_active())
            .map(|cache| &cache.sources)
    }

    /// The known facts of the source `item` maps.
    pub(crate) fn mapped_source_facts(&self, item: &DecodedEntity, decoder: &EntityDecoder) -> Option<Arc<SourceFacts>> {
        self.source_facts(decoder)?.facts(item.get_ref(slot::IfcMappedItem::MAPPING_SOURCE.index())?)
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
        let (key, failure_mark) = match context {
            CacheContext::Structural { key, failure_mark } => (key, failure_mark),
            CacheContext::Mapped { key, source: Some(source) } => {
                if !source.is_empty() && !crate::kernel::budget::tripped() {
                    cache.mapped.insert(key, source, rep);
                }
                return stamp_direct_instance(mesh, rep);
            }
            _ => return stamp_direct_instance(mesh, rep),
        };
        // The item's failures belong to this product, whatever another product
        // sharing the content does: each one records them on its own miss, or
        // gets them from the entry on a hit (#4083, #14149). They must outlive a
        // strategy retry, which may not mesh the item again, and reach the final
        // drain even if the product meshes nothing (#14192, #14193).
        let reports = match failure_mark {
            Some(before) => self
                .take_item_reports(item, before)
                .inspect(|reports| self.report_item(item.id, reports.clone())),
            None => Some(None),
        };

        // Cache the freshly-meshed item under its structural hash. Exclusions:
        //  - an item whose failures a later hit could not report;
        //  - empty meshes (unsupported/degenerate geometry);
        //  - results produced once the per-element CSG budget has tripped. On a
        //    trip the boolean bails and `subtract_mesh` returns the UNCUT host
        //    (records `OperandTooLarge`); since the dedup key is budget-independent
        //    (structure/quality/scale/RTC), caching that fallback would serve the
        //    wrong (uncut) mesh to later identical booleans in a fresh-budget
        //    element (`budget::begin_element()` resets per element). Correctness of
        //    the cut wins over deduping a degraded result. (#1257 review P1.)
        let cacheable = !mesh.positions.is_empty() && !crate::kernel::budget::tripped();
        if let Some(reports) = reports.filter(|_| cacheable) {
            // Clone into the Arc BEFORE locking: a mesh deep-copy inside the
            // single-Mutex critical section serializes the pool on every miss.
            let cached = Arc::new(CachedItem {
                mesh: mesh.clone(),
                rep,
                reports,
            });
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

fn mapped_leaf_hit(cache: &ItemDedupCache, key: &MappedKey) -> Option<CacheAdmission> {
    let (mesh, rep) = cache.mapped.get(key)?;
    // A leaf that recorded a failure is never published here.
    Some(CacheAdmission::Hit(stamp_direct_instance((*mesh).clone(), rep), None))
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
