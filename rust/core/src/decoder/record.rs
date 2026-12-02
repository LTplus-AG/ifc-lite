// SPDX-License-Identifier: MPL-2.0
use super::{DecodedEntity, EntityDecoder, Result};
use std::sync::Arc;

impl EntityDecoder<'_> {
    /// Decode entity at byte offset
    /// Returns cached entity if already decoded
    ///
    /// Validates the `(start, end)` span against `self.content.len()` before
    /// slicing. Out-of-range or inverted spans return `Error::parse` instead
    /// of panicking — callers (e.g. `decode_and_cache`, `decode_at_with_id`,
    /// the streaming pre-pass shard mergers) hand us spans derived from
    /// untrusted/streamed entity-index data, and a malformed span must not
    /// take down the whole worker.
    #[inline]
    pub fn decode_at(&mut self, start: usize, end: usize) -> Result<DecodedEntity> {
        self.decode_at_impl(start, end, None)
    }

    #[inline]
    pub(super) fn decode_at_impl(
        &mut self,
        start: usize,
        end: usize,
        indexed_id: Option<u32>,
    ) -> Result<DecodedEntity> {
        let (id, ifc_type, tokens) = self.parse_at(start, end, "decode_at")?;
        // Direct reads may name an earlier duplicate. They remain readable,
        // but cannot populate the canonical last-occurrence ID cache.
        if self.source_bundle.is_some()
            && self.entity_index.as_ref().and_then(|index| index.lookup(id)) != Some((start, end))
        {
            return self.admit(id, ifc_type, &tokens).map(|(entity, _)| entity);
        }

        // A direct read may cache an earlier duplicate under the same ID.
        // Keep the direct-read semantics, but stop sharing context answers.
        if self.sharing_representation_contexts
            && indexed_id != Some(id)
            && self.entity_index.as_ref().and_then(|index| index.lookup(id)) != Some((start, end))
        {
            self.clear_derived_state();
        }

        // Check cache first - return clone of inner DecodedEntity
        if let Some(entity_arc) = self.cache.get(&id) {
            return Ok(entity_arc.as_ref().clone());
        }

        let (entity, unrepresentable) = self.admit(id, ifc_type, &tokens)?;
        // A record holding an unrepresentable real is never cached, so a
        // strict read of the same id still refuses it.
        if !unrepresentable {
            self.cache.insert(id, Arc::new(entity.clone()));
        }
        Ok(entity)
    }
}
