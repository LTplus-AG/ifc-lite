// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which records a decoder could not read, for a reader that skips them and
//! wants to say so (#14600).

use super::EntityDecoder;
use crate::error::Error;
use rustc_hash::FxHashSet;
use std::sync::{Arc, Mutex, PoisonError};

/// The records that several decoders of one file failed to read. Records are
/// kept by position, as a file may use one number for several of them.
#[derive(Debug, Default)]
pub struct ReadFailures {
    too_wide: Mutex<FxHashSet<(usize, usize)>>,
    unreadable: Mutex<FxHashSet<(usize, usize)>>,
    missing: Mutex<FxHashSet<u32>>,
}

fn sorted(spans: &Mutex<FxHashSet<(usize, usize)>>) -> Vec<(usize, usize)> {
    let mut spans: Vec<_> = spans.lock().unwrap_or_else(PoisonError::into_inner).iter().copied().collect();
    spans.sort_unstable();
    spans
}

impl ReadFailures {
    #[cold]
    pub(super) fn note_too_wide(&self, start: usize, end: usize) {
        self.too_wide.lock().unwrap_or_else(PoisonError::into_inner).insert((start, end));
    }

    #[cold]
    pub(super) fn note_unreadable(&self, start: usize, end: usize) {
        self.unreadable.lock().unwrap_or_else(PoisonError::into_inner).insert((start, end));
    }

    #[cold]
    pub(super) fn note_missing(&self, id: u32) {
        self.missing.lock().unwrap_or_else(PoisonError::into_inner).insert(id);
    }

    /// Byte spans of the records refused as too wide to build, in file order.
    /// They are not in [`EntityDecoder::refused_records`] of the decoders that
    /// note them here: a number may stand for two records (#14738).
    pub fn too_wide(&self) -> Vec<(usize, usize)> {
        sorted(&self.too_wide)
    }

    /// Byte spans of the records with a syntax error, in file order.
    pub fn unreadable(&self) -> Vec<(usize, usize)> {
        sorted(&self.unreadable)
    }

    /// How many distinct ids were looked up that the file does not declare.
    pub fn missing(&self) -> usize {
        self.missing.lock().unwrap_or_else(PoisonError::into_inner).len()
    }
}

impl EntityDecoder<'_> {
    /// Note every record this decoder fails to read in `failures`. Decoders
    /// that read one file may share it.
    pub fn note_read_failures(&mut self, failures: Arc<ReadFailures>) {
        self.read_failures = Some(failures);
    }

    /// Note what this decoder fails to read where `other` does.
    pub(crate) fn share_read_failures(&mut self, other: &EntityDecoder) {
        self.read_failures = other.read_failures.clone();
    }

    #[cold]
    #[inline(never)]
    pub(super) fn missing_entity_error(
        sparse_misses: &Option<Arc<crate::SparseIndex>>,
        failures: &Option<Arc<ReadFailures>>,
        entity_id: u32,
    ) -> Error {
        if let Some(sink) = sparse_misses {
            sink.record_miss(entity_id);
        }
        if let Some(failures) = failures {
            failures.note_missing(entity_id);
        }
        Error::parse(0, format!("Entity #{} not found", entity_id))
    }
}
