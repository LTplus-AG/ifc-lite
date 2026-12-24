// SPDX-License-Identifier: MPL-2.0
use super::{DecodedEntity, EntityDecoder, Result};
use std::collections::hash_map::Entry;
use std::sync::Arc;

impl EntityDecoder<'_> {
    /// Decode the entity in `[start, end)` **without** touching the cache.
    ///
    /// [`decode_at`](Self::decode_at) memoizes every entity it parses, which is the
    /// right trade-off for geometry sub-tree walks (the same points/profiles are
    /// revisited many times). For a single linear pass over *every* entity in a
    /// large model — tens of millions of rows — that cache grows without bound and
    /// dominates memory. This variant parses and returns the entity but never
    /// inserts it, so a streaming walk stays O(1) in entity count. The caller owns
    /// the result; for identical bytes it yields an identical [`DecodedEntity`] to
    /// `decode_at`, only without the cache side effect.
    pub fn decode_at_uncached(&self, start: usize, end: usize) -> Result<DecodedEntity> {
        if let Some(entity) = super::plain_record::read(self.content, start, end) {
            return Ok(entity);
        }
        let (id, ifc_type, tokens) = self.parse_at(start, end, "decode_at_uncached")?;
        self.admit(id, ifc_type, &tokens).map(|(entity, _)| entity)
    }

    /// Decode entity at byte offset
    /// Returns cached entity if already decoded from this exact byte span
    ///
    /// Validates the `(start, end)` span against `self.content.len()` before
    /// slicing. Out-of-range or inverted spans return `Error::parse` instead
    /// of panicking — callers (e.g. `decode_and_cache`, `decode_at_with_id`,
    /// the streaming pre-pass shard mergers) hand us spans derived from
    /// untrusted/streamed entity-index data, and a malformed span must not
    /// take down the whole worker.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn decode_at(&mut self, start: usize, end: usize) -> Result<DecodedEntity> {
        let (id, ifc_type, tokens) = self.parse_at(start, end, "decode_at")?;
        self.decode_parsed_at(id, ifc_type, &tokens, start, end)
    }

    /// Decode entity at byte offset with known ID (faster - checks cache before parsing)
    /// Use this when the scanner provides the entity ID to avoid re-parsing cached entities
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn decode_at_with_id(
        &mut self,
        id: u32,
        start: usize,
        end: usize,
    ) -> Result<DecodedEntity> {
        let Some(index) = self.entity_index.as_ref() else {
            return self.decode_at_with_id_unindexed(id, start, end);
        };
        match self.cache.entry(id) {
            Entry::Occupied(entry) => {
                let is_injected = self.cache_provenance.is_some()
                    && Self::is_injected_override_in(&self.cache_provenance, id);
                let canonical = index.lookup(id);
                // Serve from cache only when `(start, end)` is an in-bounds
                // non-empty span matching a non-override canonical entry, or when
                // a cache-only authored override (absent from `entity_index`) is
                // queried with the synthetic empty span `(0, 0)`. Non-empty byte
                // spans never return spanless overrides, matching `decode_at`.
                if (!is_injected
                    && start < end
                    && end <= self.content.len()
                    && canonical == Some((start, end)))
                    || (is_injected && canonical.is_none() && start == 0 && end == 0)
                {
                    return Ok(entry.get().as_ref().clone());
                }
                // Cached entry is from another span or an injected override:
                // decode this explicit span fresh without overwriting `self.cache`.
                let (parsed_id, ifc_type, tokens) =
                    Self::parse_at_bytes(self.content, &self.refused_records, start, end, "decode_at")?;
                if parsed_id == id {
                    return Self::admit_tokens(
                        self.strict_reals,
                        &self.refused_records,
                        parsed_id,
                        ifc_type,
                        &tokens,
                    )
                    .map(|(entity, _)| entity);
                }
                self.decode_parsed_at(parsed_id, ifc_type, &tokens, start, end)
            }
            Entry::Vacant(slot) => {
                if let Some(entity) = super::plain_record::read(self.content, start, end).filter(|e| e.id == id) {
                    if index.lookup(id) == Some((start, end)) {
                        slot.insert(Arc::new(entity.clone()));
                    }
                    return Ok(entity);
                }
                let (parsed_id, ifc_type, tokens) =
                    Self::parse_at_bytes(self.content, &self.refused_records, start, end, "decode_at")?;
                if parsed_id == id {
                    let is_canonical = index.lookup(id) == Some((start, end));
                    let (entity, unrepresentable) = Self::admit_tokens(
                        self.strict_reals,
                        &self.refused_records,
                        id,
                        ifc_type,
                        &tokens,
                    )?;
                    if is_canonical && !unrepresentable {
                        slot.insert(Arc::new(entity.clone()));
                    }
                    return Ok(entity);
                }
                self.decode_parsed_at(parsed_id, ifc_type, &tokens, start, end)
            }
        }
    }

    #[cold]
    #[inline(never)]
    fn decode_at_with_id_unindexed(
        &mut self,
        id: u32,
        start: usize,
        end: usize,
    ) -> Result<DecodedEntity> {
        if let Some(entity_arc) = self.cache.get(&id) {
            let is_injected = self.is_injected_override(id);
            if !is_injected && self.unverified_span(id) == Some((start, end)) {
                return Ok(entity_arc.as_ref().clone());
            }
            if is_injected && start == 0 && end == 0 {
                // Establish source membership before granting the cache-only
                // synthetic `(0, 0)` exception so behavior matches an already-
                // indexed decoder (#13690).
                let entity_arc = Arc::clone(entity_arc);
                self.build_index();
                if self
                    .entity_index
                    .as_ref()
                    .and_then(|index| index.lookup(id))
                    .is_none()
                {
                    return Ok(entity_arc.as_ref().clone());
                }
            }
        }
        self.decode_at(start, end)
    }

    /// Shared span-checked admission and caching for already-parsed record tokens.
    #[cfg_attr(not(target_arch = "wasm32"), inline)]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn decode_parsed_at(
        &mut self,
        id: u32,
        ifc_type: crate::IfcType,
        tokens: &[crate::parser::Token<'_>],
        start: usize,
        end: usize,
    ) -> Result<DecodedEntity> {
        let Some(index) = self.entity_index.as_ref() else {
            return self.decode_parsed_unindexed(id, ifc_type, tokens, start, end);
        };
        // Only the index's canonical (last-occurrence) span populates or
        // serves `self.cache`; earlier duplicates, aliased spans, and
        // spanless injected overrides decode fresh without overwriting.
        let is_injected = self.cache_provenance.is_some()
            && Self::is_injected_override_in(&self.cache_provenance, id);
        if !is_injected && index.lookup(id) == Some((start, end)) {
            return match self.cache.entry(id) {
                Entry::Occupied(entry) => Ok(entry.get().as_ref().clone()),
                Entry::Vacant(slot) => {
                    let (entity, unrepresentable) = Self::admit_tokens(
                        self.strict_reals,
                        &self.refused_records,
                        id,
                        ifc_type,
                        tokens,
                    )?;
                    if !unrepresentable {
                        slot.insert(Arc::new(entity.clone()));
                    }
                    Ok(entity)
                }
            };
        }
        Self::admit_tokens(
            self.strict_reals,
            &self.refused_records,
            id,
            ifc_type,
            tokens,
        )
        .map(|(entity, _)| entity)
    }

    /// Unindexed decoder path: match cached span or apply last-occurrence-wins
    /// in file order (later start offset wins), while preserving any spanless
    /// overrides installed via `inject_shared_cache`.
    #[cold]
    #[inline(never)]
    fn decode_parsed_unindexed(
        &mut self,
        id: u32,
        ifc_type: crate::IfcType,
        tokens: &[crate::parser::Token<'_>],
        start: usize,
        end: usize,
    ) -> Result<DecodedEntity> {
        if self.unverified_span(id) == Some((start, end)) {
            if let Some(entity_arc) = self.cache.get(&id) {
                return Ok(entity_arc.as_ref().clone());
            }
        }
        let (entity, unrepresentable) = self.admit(id, ifc_type, tokens)?;
        if !unrepresentable && !self.is_injected_override(id) {
            let should_cache = match self.unverified_span(id) {
                None => true,
                Some((existing_start, _)) => start > existing_start,
            };
            if should_cache {
                self.cache.insert(id, Arc::new(entity.clone()));
                self.cache_provenance
                    .get_or_insert_with(Default::default)
                    .unverified_spans
                    .insert(id, (start, end));
            }
        }
        Ok(entity)
    }
}
