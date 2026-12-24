// SPDX-License-Identifier: MPL-2.0
//! Opaque cache moves carry the provenance of their producing decoder. Raw
//! compatibility imports are trusted inputs, never proof of source identity.
use super::EntityDecoder;
use crate::{DecodedEntity, SourceBundle};
use rustc_hash::FxHashMap;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};

enum CacheEntryOrigin {
    Span(usize, usize, Box<[u8]>),
    Override,
}

/// A cache produced by a decoder. Entries and authority cannot be supplied
/// independently. Moving a worker cache moves only a map header and Arc.
pub struct SourceCache<T> {
    source: Option<Arc<SourceBundle>>,
    revision: u64,
    derived_revision: u64,
    index_owner: Option<super::schema_layout::SitePlacementOwner>,
    entries: FxHashMap<u32, T>,
    /// Per-entry provenance for `SourceCache<Arc<DecodedEntity>>` (empty for
    /// point/placement caches and unrevoked `SourceBundle` transfers whose
    /// entries are authenticated canonical by the shared bundle).
    /// Span-backed entries store `(start, end, exact_source_bytes)` so unbound
    /// receivers verify both span match and source-byte identity before import.
    origins: FxHashMap<u32, CacheEntryOrigin>,
}
impl<T> Default for SourceCache<T> {
    fn default() -> Self {
        Self {
            source: None,
            revision: 0,
            derived_revision: 0,
            index_owner: None,
            entries: Default::default(),
            origins: Default::default(),
        }
    }
}

/// Explicit acceptance of a decoder's current externally authored inputs.
/// This is a trusted configuration revision, NOT source authentication. Later
/// raw imports invalidate it. It cannot be manufactured from an index/token.
#[derive(Clone)]
pub struct TrustedDecoderInputs {
    source: Arc<SourceBundle>,
    revision: u64,
}
impl TrustedDecoderInputs {
    pub fn source(&self) -> &Arc<SourceBundle> {
        &self.source
    }
    pub fn matches(&self, decoder: &EntityDecoder<'_>) -> bool {
        decoder.cache_revision == self.revision
            && decoder
                .source_bundle
                .as_ref()
                .is_some_and(|source| Arc::ptr_eq(source, &self.source))
    }
}

impl EntityDecoder<'_> {
    pub(crate) fn revoke_cache_authority(&mut self) {
        self.execution_owner.publish_cache_source(None);
        self.uniform_precision_cache = Default::default();
        // An unbound decoder has no source authority to protect: any nonzero
        // revision already blocks a later bind, and unbound caches never
        // compare revisions. Skip the process-wide counter on that path, which
        // the per-element cache hoisting in processing hits for every element.
        if self.source_bundle.is_none() {
            self.cache_revision = self.cache_revision.max(1);
            return;
        }
        static NEXT: AtomicU64 = AtomicU64::new(1);
        self.cache_revision = NEXT
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
            .expect("decoder cache revision exhausted");
    }
    pub(crate) fn can_bind_source(&self) -> bool {
        self.cache_revision == 0
            && self.derived_cache_revision == 0
            && self.cache.is_empty()
            && self.cache_provenance.is_none()
            && self.point_cache.is_empty()
            && self.placement_transform_cache.is_empty()
            && self.linear_basis_cache.is_empty()
            && self.project_id_cache.is_none()
            && self.length_unit_scale_cache.is_none()
            && self.plane_angle_to_radians_cache.is_none()
            && self.geometric_precision_cache.is_none()
            && self.uniform_precision_cache.local.is_none()
            && self.schema_version_cache.is_none()
            && self.styled_item_index.get().is_none()
    }
    /// Call only when the caller explicitly trusts all current external inputs.
    /// This does not restore `SourceBundle::owns_decoder` authentication.
    pub fn trusted_inputs(&self) -> Option<TrustedDecoderInputs> {
        self.source_bundle
            .as_ref()
            .map(|source| TrustedDecoderInputs {
                source: Arc::clone(source),
                revision: self.cache_revision,
            })
    }
    fn accepts_cache<T>(&self, cache: &SourceCache<T>) -> bool {
        if cache.entries.is_empty() && cache.source.is_none() && cache.revision == 0 {
            return true;
        }
        match (&self.source_bundle, &cache.source) {
            (Some(a), Some(b)) => self.cache_revision == cache.revision && Arc::ptr_eq(a, b),
            (None, None) => true, // explicit borrowed caller precondition remains
            _ => false,
        }
    }
    fn accepts_derived_cache<T>(&self, cache: &SourceCache<T>) -> bool {
        if cache.entries.is_empty()
            && cache.source.is_none()
            && cache.revision == 0
            && cache.derived_revision == 0
            && cache.index_owner.is_none()
        {
            return true;
        }
        if !self.accepts_cache(cache) || self.derived_cache_revision != cache.derived_revision {
            return false;
        }
        match (&cache.index_owner, self.entity_index.as_ref()) {
            (Some(owner), Some(index)) => owner.matches(index),
            (None, None) => true,
            _ => false,
        }
    }
    pub fn take_source_point_cache(&mut self) -> SourceCache<(f64, f64, f64)> {
        SourceCache {
            source: self.source_bundle.clone(),
            revision: self.cache_revision,
            derived_revision: self.derived_cache_revision,
            index_owner: self
                .entity_index
                .as_ref()
                .map(super::schema_layout::SitePlacementOwner::from_store),
            entries: self.take_point_cache(),
            origins: Default::default(),
        }
    }
    /// False leaves this decoder unchanged; the foreign cache is not installed.
    pub fn set_source_point_cache(&mut self, cache: SourceCache<(f64, f64, f64)>) -> bool {
        if !self.accepts_derived_cache(&cache) {
            return false;
        }
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        self.point_cache = cache.entries;
        true
    }
    pub fn take_source_placement_cache(&mut self) -> SourceCache<[f64; 16]> {
        SourceCache {
            source: self.source_bundle.clone(),
            revision: self.cache_revision,
            derived_revision: self.derived_cache_revision,
            index_owner: self
                .entity_index
                .as_ref()
                .map(super::schema_layout::SitePlacementOwner::from_store),
            entries: self.take_placement_transform_cache(),
            origins: Default::default(),
        }
    }
    /// The memo writer retains its documented canonical-transform precondition;
    /// this checks transfer provenance, not the correctness of extension code.
    pub fn set_source_placement_cache(&mut self, cache: SourceCache<[f64; 16]>) -> bool {
        if !self.accepts_derived_cache(&cache) {
            return false;
        }
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        self.placement_transform_cache = cache.entries;
        true
    }
    /// Out-of-line override set checks so hot `#[inline]` decode/fast-read paths
    /// pay only a single `cache_provenance.is_some()` null check on clean decoders.
    #[cold]
    #[inline(never)]
    pub(crate) fn is_injected_override_in(
        cache_provenance: &Option<Box<super::CacheProvenance>>,
        id: u32,
    ) -> bool {
        cache_provenance
            .as_deref()
            .is_some_and(|prov| prov.injected_ids.contains(&id))
    }

    #[cold]
    #[inline(never)]
    pub(crate) fn is_injected_override_slow(&self, id: u32) -> bool {
        Self::is_injected_override_in(&self.cache_provenance, id)
    }

    #[cold]
    #[inline(never)]
    pub(crate) fn has_injected_overrides_slow(&self) -> bool {
        self.cache_provenance
            .as_deref()
            .is_some_and(|prov| !prov.injected_ids.is_empty())
    }

    /// Advance the derived-memo epoch so previously detached point/placement
    /// `SourceCache`s cannot be reinstalled after overrides, index selection,
    /// or unit scales change (`#13690`).
    #[cold]
    #[inline(never)]
    pub(crate) fn bump_derived_cache_revision(&mut self) {
        static NEXT_DERIVED: AtomicU64 = AtomicU64::new(1);
        self.derived_cache_revision = NEXT_DERIVED
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
            .expect("decoder derived cache revision exhausted");
    }

    /// Clear derived memos that depend on entity values returned by
    /// `decode_by_id` whenever spanless overrides are installed or removed
    /// (`#13690`).
    #[cold]
    #[inline(never)]
    pub(crate) fn clear_override_invalidated_memos(&mut self) {
        self.bump_derived_cache_revision();
        self.point_cache.clear();
        self.placement_transform_cache.clear();
        self.linear_basis_cache.clear();
        if !self.unit_scales_seeded {
            self.length_unit_scale_cache = None;
            self.plane_angle_to_radians_cache = None;
        }
        self.project_id_cache = None;
        self.uniform_precision_cache = Default::default();
        self.geometric_precision_cache = None;
        self.styled_item_index = std::sync::OnceLock::new();
    }

    /// Drop cache provenance, clearing override-derived memos if any spanless
    /// overrides were active (`#13690`).
    #[inline]
    pub(crate) fn clear_provenance_and_override_memos(&mut self) {
        if self.has_injected_overrides() {
            self.clear_override_invalidated_memos();
        }
        self.cache_provenance = None;
    }

    pub fn drain_source_cache(&mut self) -> SourceCache<Arc<DecodedEntity>> {
        let source = self.source_bundle.clone();
        let revision = self.cache_revision;
        let origins = if (source.is_some() && revision == 0) || self.cache.is_empty() {
            FxHashMap::default()
        } else {
            let mut out = FxHashMap::with_capacity_and_hasher(self.cache.len(), Default::default());
            for &id in self.cache.keys() {
                if self.is_injected_override(id) {
                    out.insert(id, CacheEntryOrigin::Override);
                    continue;
                }
                let span = self
                    .entity_index
                    .as_ref()
                    .and_then(|index| index.lookup(id))
                    .or_else(|| self.unverified_span(id));
                if let Some((start, end)) = span {
                    if let Some(bytes) = self.content.get(start..end) {
                        out.insert(id, CacheEntryOrigin::Span(start, end, bytes.into()));
                    }
                }
            }
            out
        };
        SourceCache {
            source,
            revision,
            derived_revision: 0,
            index_owner: None,
            entries: self.drain_cache(),
            origins,
        }
    }
    /// Share canonically prewarmed records without a source/index scan. The
    /// entry cloning cost is the same as the existing raw injection API.
    pub fn inject_source_cache(&mut self, cache: &SourceCache<Arc<DecodedEntity>>) -> bool {
        if !self.accepts_cache(cache) {
            return false;
        }
        self.execution_owner.cache_changed();
        self.execution_owner.changed();
        // Every accepted entity-cache import invalidates derived representation-context
        // sharing (including unbound imports and revoked-authority bundle round-trips).
        self.clear_derived_state();
        if cache.entries.is_empty() {
            return true;
        }
        self.cache.reserve(cache.entries.len());
        // Unrevoked same-bundle transfer: both decoders share the immutable
        // SourceBundle index and neither holds injected overrides.
        if cache.source.is_some() && cache.revision == 0 {
            for (&id, entity) in &cache.entries {
                self.cache.insert(id, Arc::clone(entity));
            }
            return true;
        }
        let mut imported_override = false;
        for (&id, entity) in &cache.entries {
            match cache.origins.get(&id) {
                Some(CacheEntryOrigin::Span(start, end, bytes)) => {
                    // Never overwrite an already-installed spanless override, and
                    // verify both span and exact source bytes before admitting an
                    // unbound entry so foreign sources with matching offsets cannot
                    // poison the receiver (#13690).
                    if self.is_injected_override(id)
                        || self.content.get(*start..*end) != Some(bytes.as_ref())
                    {
                        continue;
                    }
                    if let Some(index) = self.entity_index.as_ref() {
                        if index.lookup(id) == Some((*start, *end)) {
                            self.cache.insert(id, Arc::clone(entity));
                        }
                    } else {
                        let should_cache = match self.unverified_span(id) {
                            None => true,
                            Some((existing_start, _)) => *start > existing_start,
                        };
                        if should_cache {
                            self.cache.insert(id, Arc::clone(entity));
                            self.cache_provenance
                                .get_or_insert_with(Default::default)
                                .unverified_spans
                                .insert(id, (*start, *end));
                        }
                    }
                }
                Some(CacheEntryOrigin::Override) => {
                    // Genuinely spanless override (installed via `inject_shared_cache`
                    // on the donor): preserve spanless authority on the receiver.
                    imported_override = true;
                    self.cache.insert(id, Arc::clone(entity));
                    let prov = self.cache_provenance.get_or_insert_with(Default::default);
                    prov.injected_ids.insert(id);
                    if !prov.unverified_spans.is_empty() {
                        prov.unverified_spans.remove(&id);
                    }
                }
                None => {}
            }
        }
        if imported_override {
            if self.source_bundle.is_none() {
                self.cache_revision = self.cache_revision.max(1);
            }
            self.clear_override_invalidated_memos();
        }
        true
    }
}

#[cfg(test)]
#[path = "source_caches_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "resource_retention_tests.rs"]
mod resource_retention_tests;
