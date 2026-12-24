// SPDX-License-Identifier: MPL-2.0
//! Decoding on several threads for one decoder's cache.
//!
//! A serial walk over many small records spends its time parsing them. Threads
//! that share the decoder read the records it is about to ask for, and the
//! owner then stores or borrows them, so the walk itself, with its order, its
//! first hits and its refusals, stays the serial one.

use super::EntityDecoder;
use crate::schema_gen::DecodedEntity;
use std::sync::Arc;

/// A record read by [`EntityDecoder::read_ahead`], for the cache of the same
/// decoder ([`EntityDecoder::keep_read_ahead`]) or for decoders of the same
/// source ([`EntityDecoder::lend_records`]).
#[derive(Clone)]
pub struct ReadAhead(DecodedEntity);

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
            return (entity.id == id).then_some(ReadAhead(entity));
        }
        let uncounted = std::sync::Mutex::default();
        let (parsed, ifc_type, tokens) =
            Self::parse_at_bytes(self.content, &uncounted, start, end, "read_ahead").ok()?;
        if parsed != id {
            return None;
        }
        let (entity, unrepresentable) =
            Self::admit_tokens(self.strict_reals, &uncounted, id, ifc_type, &tokens).ok()?;
        (!unrepresentable).then_some(ReadAhead(entity))
    }

    /// Store records this decoder read ahead. A record it holds already stays.
    pub fn keep_read_ahead(&mut self, records: impl IntoIterator<Item = ReadAhead>) {
        for ReadAhead(entity) in records {
            self.cache.entry(entity.id).or_insert_with(|| Arc::new(entity));
        }
    }

    /// Let [`Self::decode_by_id`] take these records, read ahead from the same
    /// source and index, instead of parsing them. A record this decoder holds
    /// itself comes first, and none of these enters its cache: they go with the
    /// next list. The list is searched in order, so keep it short.
    pub fn lend_records(&mut self, records: Option<Arc<Vec<ReadAhead>>>) {
        self.lent = records;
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
    fn a_lent_record_is_used_until_the_next_list_and_never_stored() {
        // The lender reads another text, so its record can be told apart.
        let other = RECORDS.replace("(0.,1.,2.)", "(7.,1.,2.)");
        let lender = EntityDecoder::with_index(&other, build_entity_index(&other)).with_strict_reals();
        let list = Arc::new(vec![lender.read_ahead(3).unwrap(), lender.read_ahead(1).unwrap()]);
        let x = |decoder: &mut EntityDecoder| decoder.decode_by_id(1).unwrap().get_list(0).unwrap()[0].as_float();
        let mut decoder = indexed();
        decoder.lend_records(Some(list.clone()));
        assert_eq!(x(&mut decoder), Some(7.));
        assert!(decoder.get_cached(1).is_none(), "not stored");
        assert!(decoder.decode_by_id(2).is_err(), "a record not in the list is read and refused as ever");
        assert_eq!(decoder.refused_records(), 1);
        decoder.lend_records(None);
        assert_eq!(x(&mut decoder), Some(0.));
        decoder.lend_records(Some(list));
        assert_eq!(x(&mut decoder), Some(0.), "its own record comes first");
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
