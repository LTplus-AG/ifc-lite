// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The one raw read that knows about edits.
//!
//! An edit is a decoded replacement installed over an entity of the source
//! (`EntityDecoder::inject_shared_cache`). `decode_by_id` answers with it, but
//! the record's bytes still say what the file said, so a reader that goes to
//! the bytes first uses the values from before the edit.

use super::EntityDecoder;
use crate::parser::StepRecord;
use crate::{ifc_type_from_keyword, DecodedEntity, Error, Result};
use std::sync::Arc;

/// What [`EntityDecoder::read_entity`] found for an entity.
#[derive(Debug, Clone)]
pub enum EntityRead<'a> {
    /// Not edited: the record's bytes, `#id=TYPE(...)`.
    Source(&'a [u8]),
    /// Edited: the replacement. The source's record, if any, is out of date.
    Edited(Arc<DecodedEntity>),
}

impl<'a> EntityRead<'a> {
    /// The bytes of an entity that is not edited. For a fast path in front of
    /// `decode_by_id`: `None` sends an edited entity down the decoded path.
    #[inline]
    pub fn source(self) -> Option<&'a [u8]> {
        match self {
            Self::Source(bytes) => Some(bytes),
            Self::Edited(_) => None,
        }
    }
}

impl<'a> EntityDecoder<'a> {
    /// Entity `id` as it stands now: its bytes in the source, or its
    /// replacement when it was edited. `None` when it is in neither.
    ///
    /// Every read of an entity's values from raw bytes starts here.
    /// [`Self::get_raw_bytes`] stays for questions about the file itself, such
    /// as where a record is.
    ///
    /// Without edits this is [`Self::get_raw_bytes`] and one null check; the
    /// set of edited ids is only looked at in a model that has some.
    ///
    /// Limits, since an edit lives in this decoder's cache and nowhere else:
    ///
    /// * [`Self::clear_cache`], [`Self::clear_entity_cache`] and
    ///   [`Self::drain_cache`] drop the edits, and the source's old record is
    ///   read again. Whoever clears a decoder with edits installs them anew.
    /// * Another decoder over the same source, such as a worker's, knows none
    ///   of them. It needs the same edits, by [`Self::inject_shared_cache`] or
    ///   by [`Self::drain_source_cache`] and [`Self::inject_source_cache`],
    ///   which carry them along.
    /// * There is no mark for a deleted entity: it still reads as the source
    ///   has it. A caller that deletes checks its deleted ids before it reads.
    #[inline]
    pub fn read_entity(&mut self, id: u32) -> Option<EntityRead<'a>> {
        if self.is_injected_override(id) {
            return self.cache.get(&id).cloned().map(EntityRead::Edited);
        }
        self.get_raw_bytes(id).map(EntityRead::Source)
    }

    /// Decode the record that a scan of the file found at `(start, end)`, as
    /// the entity stands now: [`Self::decode_at_with_id`], but the replacement
    /// of an edited entity.
    ///
    /// * Where the file has the id more than once, the edit replaces the last
    ///   record, the one [`Self::decode_by_id`] would read. The others keep
    ///   their own text.
    /// * An edit into another type is an error: the scan found the record by a
    ///   type that the entity no longer has.
    /// * The scan does not find an entity that only an edit has. A caller that
    ///   has one lists it with the empty span `(0, 0)`.
    #[inline]
    pub fn decode_scanned(&mut self, id: u32, start: usize, end: usize) -> Result<DecodedEntity> {
        if self.is_injected_override(id) {
            return self.decode_scanned_edited(id, start, end);
        }
        self.decode_at_with_id(id, start, end)
    }

    /// [`Self::decode_scanned`] for a list that keeps only spans, each made by
    /// [`Self::span_without_id`].
    #[inline]
    pub fn decode_scanned_at(&mut self, start: usize, end: usize) -> Result<DecodedEntity> {
        if !self.has_injected_overrides() {
            return self.decode_at(start, end);
        }
        if start == end {
            return match u32::try_from(start) {
                Ok(id) => self.decode_scanned(id, 0, 0),
                Err(_) => self.decode_at(start, end),
            };
        }
        // The head only: an edit can repair a record whose values do not parse.
        match self.content.get(start..end).and_then(StepRecord::parse).and_then(|record| record.id()) {
            Some(id) => self.decode_scanned(id, start, end),
            None => self.decode_at(start, end),
        }
    }

    /// The span to keep in a list without ids. A record in the file says its id
    /// itself; the empty span of an entity that only an edit has becomes
    /// `(id, id)`, which is just as empty.
    #[inline]
    pub fn span_without_id(id: u32, start: usize, end: usize) -> (usize, usize) {
        if start == end { (id as usize, id as usize) } else { (start, end) }
    }

    #[cold]
    #[inline(never)]
    fn decode_scanned_edited(&mut self, id: u32, start: usize, end: usize) -> Result<DecodedEntity> {
        let Some(replacement) = self.edited_record(id, start, end) else {
            return self.decode_at_with_id(id, start, end);
        };
        let scanned = self.content.get(start..end).and_then(StepRecord::parse).and_then(|record| record.keyword());
        if scanned.is_some_and(|keyword| ifc_type_from_keyword(keyword) != replacement.ifc_type) {
            return Err(Error::parse(0, format!("Entity #{id} was edited into another type")));
        }
        Ok(replacement.as_ref().clone())
    }

    /// Whether anything was edited. A scan that must also see records that
    /// became another type, and entities only an edit has, asks this first and
    /// then uses [`Self::edited_record`] and [`Self::added_entities`].
    #[inline]
    pub fn has_edits(&self) -> bool {
        self.has_injected_overrides()
    }

    /// What stands in the place of the record that a scan of the file found at
    /// `(start, end)`: the replacement, of whatever type, or `None` when the
    /// record still says it itself. Of several records with one id only the
    /// last is replaced.
    #[inline]
    pub fn edited_record(&mut self, id: u32, start: usize, end: usize) -> Option<Arc<DecodedEntity>> {
        if !self.is_injected_override(id) {
            return None;
        }
        self.build_index();
        self.indexed_edited_record(id, start, end).cloned()
    }

    /// The entities only an edit has, by ascending id: a file that said the
    /// same would have them after its own records.
    pub fn added_entities(&mut self) -> Vec<(u32, Arc<DecodedEntity>)> {
        if !self.has_edits() {
            return Vec::new();
        }
        self.build_index();
        self.indexed_added_entities().into_iter().map(|(id, entity)| (id, Arc::clone(entity))).collect()
    }

    /// [`Self::edited_record`] in a decoder that has its index.
    #[inline]
    pub(crate) fn indexed_edited_record(&self, id: u32, start: usize, end: usize) -> Option<&Arc<DecodedEntity>> {
        if !self.is_injected_override(id) || self.entity_index.as_ref()?.lookup(id) != Some((start, end)) {
            return None;
        }
        self.cache.get(&id)
    }

    /// [`Self::added_entities`] in a decoder that has its index.
    pub(crate) fn indexed_added_entities(&self) -> Vec<(u32, &Arc<DecodedEntity>)> {
        let mut ids: Vec<u32> = self
            .cache_provenance
            .iter()
            .flat_map(|provenance| provenance.injected_ids.iter().copied())
            .filter(|&id| self.entity_index.as_ref().is_some_and(|index| index.lookup(id).is_none()))
            .collect();
        ids.sort_unstable();
        ids.into_iter().filter_map(|id| Some((id, self.cache.get(&id)?))).collect()
    }
}

#[cfg(test)]
#[path = "entity_read_tests.rs"]
mod tests;
