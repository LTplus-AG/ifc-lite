// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The records input admission refused while a data model was read (#14546).
//!
//! Every extractor leaves out a record it cannot decode. That is right for the
//! tables, but a row that is missing without a word looks like a file that
//! never had it. Each decoder already counts its refusals; this collects them
//! over all decoders of one extraction and warns once.

use ifc_lite_core::{EntityDecoder, EntityIndex, EntityScanner};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, PoisonError};

/// Refused records the warning names; the rest are only counted.
const NAMED: usize = 10;

/// The distinct refused records of one extraction, shared by its decoders.
#[derive(Default)]
pub(super) struct RefusedRecords(Mutex<BTreeSet<u32>>);

impl RefusedRecords {
    /// Take over what `decoder` refused so far.
    pub(super) fn collect(&self, decoder: &EntityDecoder) {
        if decoder.refused_records() > 0 {
            self.0.lock().unwrap_or_else(PoisonError::into_inner).extend(decoder.take_refused_record_ids());
        }
    }

    /// Warn once for the whole extraction; silent when nothing was refused.
    pub(super) fn warn(self, content: &[u8], index: &Arc<EntityIndex>) {
        let ids = self.0.into_inner().unwrap_or_else(PoisonError::into_inner);
        if ids.is_empty() {
            return;
        }
        let reasons = reasons(content, index, ids.iter().copied().take(NAMED));
        let more = if ids.len() > NAMED { "; ..." } else { "" };
        tracing::warn!(
            refused_records = ids.len(),
            "STEP records left out of the data model: {}{more}",
            reasons.join("; ")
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
