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
        let (id, ifc_type, tokens) = self.parse_at(start, end, "decode_at")?;
        if self.check_record_spans
            && self.entity_index.as_ref().and_then(|index| index.lookup(id)) != Some((start, end))
        {
            // Source-bundle decoders cannot publish noncanonical records.
            if self.source_bundle.is_some() {
                return self.admit(id, ifc_type, &tokens).map(|(entity, _)| entity);
            }
            // A direct worker read can still cache a duplicate locally.
            // Discard the shared context answers before that can happen.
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
