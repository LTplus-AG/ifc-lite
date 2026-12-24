// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which `IfcRelDefinesByProperties` records relate a space or a zone.
//!
//! A property-rich model holds one such relation per product, and nearly all
//! of them relate walls and doors: very many relations for a few spaces.
//! Decoding each builds a string and two lists only to drop them, so
//! [`names_no_target`] first reads the references off the record's bytes.

use super::{collect_rel_defines_by_properties_link, RelDefinesByPropertiesLink};
use ifc_lite_core::express_id::parse_express_id;
use ifc_lite_core::limits::{MAX_STEP_RECORD_ATTRIBUTES, MAX_STEP_RECORD_TOKENS};
use ifc_lite_core::{step_encoding::step_string_literal_end, EntityDecoder};
use rustc_hash::FxHashSet;

/// Relations per parallel task: enough that a task outweighs its hand-over.
const MIN_TASK: usize = 1024;

/// The links that relate at least one of `targets`, in span order.
pub(super) fn links_to(
    targets: &FxHashSet<u32>,
    content: &[u8],
    decoder: &EntityDecoder,
    spans: &[(usize, usize)],
) -> Vec<RelDefinesByPropertiesLink> {
    let read = |&(start, end): &(usize, usize)| {
        if content.get(start..end).is_some_and(|record| names_no_target(record, targets)) {
            return None;
        }
        let relation = decoder.decode_at_uncached(start, end).ok()?;
        collect_rel_defines_by_properties_link(&relation)
            .filter(|link| link.related_object_ids.iter().any(|id| targets.contains(id)))
    };
    #[cfg(not(target_arch = "wasm32"))]
    if spans.len() >= 2 * MIN_TASK && rayon::current_num_threads() > 1 {
        use rayon::prelude::*;
        // An indexed iterator: `collect` keeps the span order.
        return spans.par_iter().with_min_len(MIN_TASK).filter_map(read).collect();
    }
    spans.iter().filter_map(read).collect()
}

/// Whether the relation `record` surely refers to none of `targets`, read off
/// its bytes. `false` means "decode it", and is the answer for every record
/// that is not plain: only the decoder knows what a comment, a number or a
/// damaged token means, and only it counts a refused record (#7678, #13610).
fn names_no_target(record: &[u8], targets: &FxHashSet<u32>) -> bool {
    // Too wide by either rule is a refusal the decoder has to count.
    if record.len() >= MAX_STEP_RECORD_TOKENS {
        return false;
    }
    let Some(assign) = record.iter().position(|&byte| byte == b'=') else {
        return false;
    };
    let mut at = assign + 1;
    let (mut depth, mut separators) = (0usize, 0usize);
    while let Some(&byte) = record.get(at) {
        match byte {
            b'#' => {
                let from = at + 1;
                let digits = record[from..].iter().take_while(|byte| byte.is_ascii_digit()).count();
                if digits == 0 {
                    return false;
                }
                match parse_express_id(&record[from..from + digits]) {
                    Some(id) if !targets.contains(&id) => at = from + digits,
                    _ => return false,
                }
                continue;
            }
            b'\'' => match step_string_literal_end(record, at) {
                Some(past) => {
                    at = past;
                    continue;
                }
                None => return false,
            },
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b',' if depth == 1 => {
                separators += 1;
                if separators >= MAX_STEP_RECORD_ATTRIBUTES {
                    return false;
                }
            }
            b'0'..=b'9' | b'.' | b'+' | b'-' | b'"' | b'/' => return false,
            _ => {}
        }
        at += 1;
    }
    true
}

#[cfg(test)]
#[path = "links_tests.rs"]
mod tests;
