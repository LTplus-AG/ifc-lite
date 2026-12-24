// SPDX-License-Identifier: MPL-2.0
//! Decoding on several threads for one decoder's cache.
//!
//! A serial walk over many small records spends its time parsing them. Threads
//! that share the decoder read the records it is about to ask for, and the
//! owner then stores them, so the walk itself, with its order, its first hits
//! and its refusals, stays the serial one.

use super::EntityDecoder;
use crate::schema_gen::DecodedEntity;
use std::sync::Arc;

/// A record read by [`EntityDecoder::read_ahead`], for the cache of the same
/// decoder ([`EntityDecoder::keep_read_ahead`]).
pub struct ReadAhead(Arc<DecodedEntity>);

impl std::ops::Deref for ReadAhead {
    type Target = DecodedEntity;
    fn deref(&self) -> &DecodedEntity {
        &self.0
    }
}

impl EntityDecoder<'_> {
    /// Decode record `id` as [`Self::decode_by_id`] would, without storing it
    /// and without counting a refusal. `None` for every record that method
    /// would refuse, not find, or leave out of the cache: the ordinary read
    /// that follows decides and reports it. `None` too without an index.
    pub fn read_ahead(&self, id: u32) -> Option<ReadAhead> {
        let (start, end) = self.entity_index.as_ref()?.lookup(id)?;
        if let Some(entity) = super::plain_record::read(self.content, start, end) {
            return (entity.id == id).then(|| ReadAhead(Arc::new(entity)));
        }
        let uncounted = std::sync::Mutex::default();
        let (parsed, ifc_type, tokens) =
            Self::parse_at_bytes(self.content, &uncounted, start, end, "read_ahead").ok()?;
        if parsed != id {
            return None;
        }
        let (entity, unrepresentable) =
            Self::admit_tokens(self.strict_reals, &uncounted, id, ifc_type, &tokens).ok()?;
        (!unrepresentable).then(|| ReadAhead(Arc::new(entity)))
    }

    /// Store records this decoder read ahead. A record it holds already stays.
    pub fn keep_read_ahead(&mut self, records: impl IntoIterator<Item = ReadAhead>) {
        for ReadAhead(entity) in records {
            self.cache.entry(entity.id).or_insert(entity);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_entity_index;

    const RECORDS: &str = "#1=IFCCARTESIANPOINT((0.,1.,2.));#2=IFCCARTESIANPOINT((1.E999,0.,0.));\
        #3=IFCDIRECTION((0.,0.,1.));#3=IFCDIRECTION((1.,0.,0.));";

    fn indexed() -> EntityDecoder<'static> {
        EntityDecoder::with_index(RECORDS, build_entity_index(RECORDS)).with_strict_reals()
    }

    #[test]
    fn a_record_read_ahead_is_the_one_the_decoder_reads() {
        let mut decoder = indexed();
        let read: Vec<ReadAhead> = [1, 3].iter().filter_map(|&id| decoder.read_ahead(id)).collect();
        assert!(decoder.get_cached(1).is_none(), "reading ahead stores nothing");
        decoder.keep_read_ahead(read);
        for id in [1, 3] {
            let expected = format!("{:?}", indexed().decode_by_id(id).unwrap());
            assert_eq!(format!("{:?}", decoder.get_cached(id).unwrap()), expected);
        }
    }

    #[test]
    fn a_refused_or_missing_record_is_left_to_the_ordinary_read() {
        let mut decoder = indexed();
        assert!(decoder.read_ahead(2).is_none() && decoder.read_ahead(9).is_none());
        assert_eq!(decoder.refused_records(), 0);
        assert!(decoder.decode_by_id(2).is_err());
        assert_eq!(decoder.refused_records(), 1);
        // Without the strict mode it is read, but never cached.
        let lenient = EntityDecoder::with_index(RECORDS, build_entity_index(RECORDS));
        assert!(lenient.read_ahead(2).is_none());
        assert!(EntityDecoder::new(RECORDS).read_ahead(1).is_none(), "no index yet");
    }

    #[test]
    fn a_stored_record_is_not_replaced() {
        let mut decoder = indexed();
        let edited = DecodedEntity::new(1, crate::IfcType::IfcCartesianPoint, Vec::new());
        let read = decoder.read_ahead(1).unwrap();
        decoder.inject_shared_cache(&[(1, Arc::new(edited))].into_iter().collect());
        decoder.keep_read_ahead([read]);
        assert!(decoder.get_cached(1).unwrap().attributes.is_empty());
    }
}
