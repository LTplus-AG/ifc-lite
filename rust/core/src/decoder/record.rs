// SPDX-License-Identifier: MPL-2.0
use super::{CachedSpan, DecodedEntity, EntityDecoder, Result};
use std::sync::Arc;

impl EntityDecoder<'_> {
    /// Decode entity at byte offset
    /// Returns cached entity if already decoded from this exact byte span
    ///
    /// Validates the `(start, end)` span against `self.content.len()` before
    /// slicing. Out-of-range or inverted spans return `Error::parse` instead
    /// of panicking — callers (e.g. `decode_and_cache`, `decode_at_with_id`,
    /// the streaming pre-pass shard mergers) hand us spans derived from
    /// untrusted/streamed entity-index data, and a malformed span must not
    /// take down the whole worker.
    #[inline]
    pub fn decode_at(&mut self, start: usize, end: usize) -> Result<DecodedEntity> {
        self.decode_at_inner(start, end, None)
    }

    /// Shared span-decoding path. When `known_canonical_id` is `Some(req_id)`
    /// (from `decode_by_id`), `(start, end)` was just looked up from
    /// `self.entity_index.lookup(req_id)`, avoiding a redundant second lookup
    /// when the parsed id equals `req_id`.
    #[inline]
    pub(super) fn decode_at_inner(
        &mut self,
        start: usize,
        end: usize,
        known_canonical_id: Option<u32>,
    ) -> Result<DecodedEntity> {
        let (id, ifc_type, tokens) = self.parse_at(start, end, "decode_at")?;

        // Check cache first - return cached entity only if it came from this exact span
        if self
            .cache_spans
            .get(&id)
            .is_some_and(|span| span.matches(start, end))
        {
            if let Some(entity_arc) = self.cache.get(&id) {
                return Ok(entity_arc.as_ref().clone());
            }
        }

        let (entity, unrepresentable) = self.admit(id, ifc_type, &tokens)?;
        // A record holding an unrepresentable real is never cached, so a
        // strict read of the same id still refuses it.
        if !unrepresentable {
            // Preserve spanless overrides installed via `inject_shared_cache`
            // on both indexed and unindexed decoders.
            let is_injected =
                self.cache.contains_key(&id) && !self.cache_spans.contains_key(&id);
            if !is_injected {
                if let Some(index) = self.entity_index.as_ref() {
                    // Only the index's canonical (last-occurrence) span populates
                    // the cache; earlier duplicates and aliased spans decode fresh
                    // without overwriting or seeding `decode_by_id`.
                    let is_canonical = known_canonical_id == Some(id)
                        || index.lookup(id) == Some((start, end));
                    if is_canonical {
                        self.cache.insert(id, Arc::new(entity.clone()));
                        self.set_cache_span(id, CachedSpan::Canonical(start, end));
                    }
                } else {
                    // No index built yet: follow last-occurrence-wins in file order
                    // (later start offset wins). Marked `Unverified` so `decode_by_id`
                    // confirms against the index once built.
                    let should_cache = match self.cache_spans.get(&id) {
                        None => true,
                        Some(existing) => start > existing.start(),
                    };
                    if should_cache {
                        self.cache.insert(id, Arc::new(entity.clone()));
                        self.set_cache_span(id, CachedSpan::Unverified(start, end));
                    }
                }
            }
        }
        Ok(entity)
    }
}
