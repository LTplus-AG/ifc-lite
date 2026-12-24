// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The records a data model leaves out: refused by input admission (#14546),
//! unreadable, or referenced and not in the file (#14600).
//!
//! Every extractor leaves out a record it cannot decode. That is right for the
//! tables, but a row that is missing without a word looks like a file that
//! never had it. This collects what the decoders of one extraction could not
//! read and warns once.

use ifc_lite_core::{parse_entity, EntityDecoder, EntityIndex, EntityScanner, ReadFailures};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, PoisonError};

/// Refused and unreadable records the warning names; the rest are only counted.
const NAMED: usize = 10;

/// The distinct records one extraction left out, shared by its decoders.
#[derive(Default)]
pub(super) struct RefusedRecords {
    refused: Mutex<BTreeSet<u32>>,
    failures: Arc<ReadFailures>,
}

impl RefusedRecords {
    /// Have `decoder` note what it cannot read. Call before it reads anything.
    pub(super) fn watch(&self, decoder: &mut EntityDecoder) {
        decoder.note_read_failures(self.failures.clone());
    }

    /// Take over what `decoder` refused so far.
    pub(super) fn collect(&self, decoder: &EntityDecoder) {
        if decoder.refused_records() > 0 {
            self.refused.lock().unwrap_or_else(PoisonError::into_inner).extend(decoder.take_refused_record_ids());
        }
    }

    /// Warn once for the whole extraction; silent when nothing was left out.
    pub(super) fn warn(self, content: &[u8], index: &Arc<EntityIndex>) {
        let ids = self.refused.into_inner().unwrap_or_else(PoisonError::into_inner);
        let (unreadable, missing) = (self.failures.unreadable(), self.failures.missing());
        if ids.is_empty() && unreadable.is_empty() && missing == 0 {
            return;
        }
        let mut parts = Vec::new();
        if !ids.is_empty() {
            parts = reasons(content, index, ids.iter().copied().take(NAMED));
        }
        let room = NAMED - parts.len();
        parts.extend(unreadable.iter().take(room).map(|&(start, end)| syntax_error(content, start, end)));
        if ids.len() + unreadable.len() > NAMED {
            parts.push("...".to_string());
        }
        // Real files hold many of these, so they are counted and not named.
        if missing > 0 {
            parts.push(format!("referenced records not in the file: {missing}"));
        }
        tracing::warn!(
            refused_records = ids.len(),
            unreadable_records = unreadable.len(),
            missing_records = missing,
            "STEP records left out of the data model: {}",
            parts.join("; ")
        );
    }
}

/// Why each record of `ids` was refused, in order. The decoders keep only ids,
/// and the index only the last of several records with one id (#7682). So this
/// walks the file once and asks the decoder again about each of these records.
fn reasons(content: &[u8], index: &Arc<EntityIndex>, ids: impl Iterator<Item = u32>) -> Vec<String> {
    let mut found: BTreeMap<u32, Option<String>> = ids.map(|id| (id, None)).collect();
    let decoder = EntityDecoder::with_arc_index(content, index.clone());
    let mut scanner = EntityScanner::new(content);
    while let Some((id, _, start, end)) = scanner.next_entity() {
        let Some(reason @ None) = found.get_mut(&id) else { continue };
        let read = decoder.decode_at_uncached(start, end);
        // Unreadable for another reason is not a refusal.
        let refused = !decoder.take_refused_record_ids().is_empty();
        *reason = read.err().filter(|_| refused).map(|error| error.to_string());
    }
    found
        .into_iter()
        .map(|(id, reason)| reason.unwrap_or_else(|| format!("Entity #{id} holds input the decoder refused")))
        .collect()
}

/// Why the record at `start..end` cannot be read. The parser counts its position
/// from the record's first byte, so the message says where that is in the file.
/// It quotes a few bytes only.
fn syntax_error(content: &[u8], start: usize, end: usize) -> String {
    let record = &content[start..end];
    let digits = record.iter().skip(1).take_while(|byte| byte.is_ascii_digit()).count();
    let id = String::from_utf8_lossy(&record[..(1 + digits).min(record.len())]);
    match parse_entity(record) {
        Err(error) => format!("Entity {id} at byte {start} cannot be read: {error}"),
        Ok(_) => format!("Entity {id} at byte {start} cannot be read"),
    }
}
