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

use ifc_lite_core::{parse_entity, EntityDecoder, ReadFailures};
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError};

/// Refused and unreadable records the warning names; the rest are only counted.
const NAMED: usize = 10;

/// What the data model still has of a refused spatial container.
const KEPT: &str = ", but it keeps its place in the hierarchy, with at most its GlobalId and Name";

/// The distinct records one extraction left out, shared by its decoders.
#[derive(Default)]
pub(super) struct RefusedRecords {
    /// Every refusal by number, which is all a decoder says about a malformed
    /// point. A record too wide to build is among `failures` by position too.
    refused: Mutex<BTreeSet<u32>>,
    /// Where the refused spatial containers start that kept a row (#14718).
    kept: Mutex<BTreeSet<usize>>,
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

    /// The refused record at `start` has a row all the same: the warning says so.
    pub(super) fn keeps_row(&self, start: usize) {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner).insert(start);
    }

    /// Warn once for the whole extraction; silent when nothing was left out.
    /// Two records with one number count as two, as in the TypeScript parser (#14738).
    pub(super) fn warn(self, content: &[u8]) {
        let (too_wide, unreadable) = (self.failures.too_wide(), self.failures.unreadable());
        let missing = self.failures.missing();
        let mut by_number = self.refused.into_inner().unwrap_or_else(PoisonError::into_inner);
        for &(start, end) in &too_wide {
            if let Ok(id) = number(&content[start..end]).parse() {
                by_number.remove(&id);
            }
        }
        let refused = too_wide.len() + by_number.len();
        if refused + unreadable.len() + missing == 0 {
            return;
        }
        let kept = self.kept.into_inner().unwrap_or_else(PoisonError::into_inner);
        let wide = too_wide.iter().map(|&(start, end)| {
            let error = too_wide_error(&content[start..end]);
            if kept.contains(&start) { error + KEPT } else { error }
        });
        let other = by_number.iter().map(|id| format!("Entity #{id} holds input the decoder refused"));
        let broken = unreadable.iter().map(|&(start, end)| syntax_error(content, start, end));
        let mut parts: Vec<String> = wide.chain(other).chain(broken).take(NAMED).collect();
        if refused + unreadable.len() > NAMED {
            parts.push("...".to_string());
        }
        // Real files hold many of these, so they are counted and not named.
        if missing > 0 {
            parts.push(format!("referenced records not in the file: {missing}"));
        }
        tracing::warn!(
            refused_records = refused,
            unreadable_records = unreadable.len(),
            missing_records = missing,
            "STEP records left out of the data model: {}",
            parts.join("; ")
        );
    }
}

/// The digits of the record's number, after its `#`.
fn number(record: &[u8]) -> &str {
    let digits = record.iter().skip(1).take_while(|byte| byte.is_ascii_digit()).count();
    record.get(1..1 + digits).and_then(|digits| std::str::from_utf8(digits).ok()).unwrap_or_default()
}

/// Why `record` was refused, in the decoder's own words.
fn too_wide_error(record: &[u8]) -> String {
    match parse_entity(record) {
        Err(error) if error.refused_record().is_some() => error.to_string(),
        _ => format!("Entity #{} holds input the decoder refused", number(record)),
    }
}

/// Why the record at `start..end` cannot be read. The parser counts its position
/// from the record's first byte, so the message says where that is in the file.
/// It quotes a few bytes only.
fn syntax_error(content: &[u8], start: usize, end: usize) -> String {
    let record = &content[start..end];
    let id = number(record);
    match parse_entity(record) {
        Err(error) => format!("Entity #{id} at byte {start} cannot be read: {error}"),
        Ok(_) => format!("Entity #{id} at byte {start} cannot be read"),
    }
}
