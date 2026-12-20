// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native parallel entity scan + handoff-stitch for large IFC files (>= 8 MB).
//!
//! Splits the raw byte slice into equal-sized shards, scans each shard on a
//! rayon worker (recording every `(id, start, len)` span plus only non-leaf
//! entities), and stitches chunks in exact file order using the validated
//! byte-offset handoff protocol from `parallel_scan::native`.

use super::super::entity_index::{IndexBuilder, ProcessingIndex};
use super::{is_boring_leaf, is_texture_map_keyword};
use ifc_lite_core::EntityScanner;
use rayon::prelude::*;
use std::sync::atomic::{AtomicBool, Ordering};

const PARALLEL_MIN_BYTES: usize = 8 * 1024 * 1024;
const MIN_CHUNK_BYTES: usize = 2 * 1024 * 1024;

type Row = (u32, u32, u32);

struct ShardResult<'a> {
    records: Vec<Row>,
    events: Vec<(u32, &'a str, usize, usize)>,
    handoff: Option<usize>,
    refusals: Vec<usize>,
    malformed_starts: Vec<usize>,
    budget_exceeded: bool,
}

pub(super) struct ParallelScanBatch<'a> {
    pub(super) events: Vec<(u32, &'a str, usize, usize)>,
    pub(super) skipped_entities: usize,
    pub(super) index: Option<ProcessingIndex>,
    pub(super) has_texture_maps: bool,
    /// The stitched refusal count and malformed-stop flag, for the caller
    /// to report once per load (#3395, #3695).
    pub(super) refused: usize,
    pub(super) malformed: bool,
}

pub(super) fn eligible(content: &[u8], quick: bool) -> bool {
    !quick
        && content.len() >= PARALLEL_MIN_BYTES
        && u32::try_from(content.len()).is_ok()
        && rayon::current_num_threads() > 1
}

#[inline]
fn shard_offset(i: usize, n_chunks: usize, len: usize) -> usize {
    if i >= n_chunks {
        len
    } else {
        ((i as u64 * len as u64) / n_chunks as u64) as usize
    }
}

fn cancelled(cancel: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|flag| flag.load(Ordering::Acquire))
}

fn scan_shard<'a>(
    content: &'a [u8],
    i: usize,
    n_chunks: usize,
    need_index: bool,
    cancel: Option<&AtomicBool>,
) -> ShardResult<'a> {
    let range_start = shard_offset(i, n_chunks, content.len());
    let end = shard_offset(i + 1, n_chunks, content.len());
    let mut scanner = if range_start == 0 {
        EntityScanner::new(content)
    } else {
        EntityScanner::new_at(content, range_start)
    };
    let est = (end - range_start) / 50;
    let max_shard_rows = if need_index { ((end - range_start) / 25).max(1024) } else { usize::MAX };
    let mut records = Vec::with_capacity(est);
    let mut events = Vec::new();
    let mut handoff = None;
    let mut budget_exceeded = false;
    while !cancelled(cancel) {
        let Some((id, type_name, start, entity_end)) = scanner.next_entity() else {
            break;
        };
        if start >= end {
            handoff = Some(start);
            break;
        }
        if records.len() == max_shard_rows {
            budget_exceeded = true;
            break;
        }
        records.push((id, start as u32, (entity_end - start) as u32));
        if !is_boring_leaf(type_name) {
            events.push((id, type_name, start, entity_end));
        }
    }
    ShardResult {
        records,
        events,
        handoff,
        refusals: scanner.skipped_oversized_id_starts().to_vec(),
        malformed_starts: scanner.malformed_record_starts().to_vec(),
        budget_exceeded,
    }
}

/// Parallel shard scan + exact file-order stitch, returning the compact index
/// and the filtered non-boring event slice for `Scan::visit_non_boring`.
/// Returns `None` when the `#3921` row budget (`content.len() / 50`) is exceeded
/// so the caller falls back to the serial `IndexBuilder` hash path.
#[inline(never)]
pub(super) fn scan_shards<'a>(
    content: &'a [u8],
    need_index: bool,
    cancel: Option<&AtomicBool>,
) -> Option<ParallelScanBatch<'a>> {
    let n_chunks = rayon::current_num_threads()
        .min((content.len() / MIN_CHUNK_BYTES).max(1))
        .max(1);
    let len = content.len();
    let max_rows = len / 50;
    let shards: Vec<ShardResult<'_>> = (0..n_chunks)
        .into_par_iter()
        .map(|i| scan_shard(content, i, n_chunks, need_index, cancel))
        .collect();

    let total_cap: usize = shards.iter().map(|s| s.records.len()).sum();
    if need_index && (shards.iter().any(|s| s.budget_exceeded) || total_cap > max_rows) {
        return None;
    }
    let mut compact_rows: Vec<Row> = if need_index {
        Vec::with_capacity(total_cap)
    } else {
        Vec::new()
    };
    let total_event_cap: usize = shards.iter().map(|s| s.events.len()).sum();
    let mut events = Vec::with_capacity(total_event_cap);
    let mut total_records = 0usize;
    let mut has_texture_maps = false;

    let mut iter = shards.into_iter().enumerate();
    let (_, first) = iter.next().expect("n_chunks >= 1");

    // Chunk 0 starts at the real header-skip boundary (no speculative prefix).
    total_records += first.records.len();
    if need_index {
        compact_rows.extend_from_slice(&first.records);
    }
    for &ev in &first.events {
        if is_texture_map_keyword(ev.1) {
            has_texture_maps = true;
        }
        events.push(ev);
    }
    let mut expected_start = first.handoff;
    let mut refused = first.refusals.len();
    let mut malformed = !first.malformed_starts.is_empty();
    drop(first);

    for (i, shard) in iter {
        if cancelled(cancel) {
            break;
        }
        let Some(target) = expected_start else { break };
        let end = shard_offset(i + 1, n_chunks, len);
        match shard.records.binary_search_by_key(&target, |r| r.1 as usize) {
            Ok(p) => {
                let retained = &shard.records[p..];
                total_records += retained.len();
                if need_index {
                    compact_rows.extend_from_slice(retained);
                }
                let ev_from = shard.events.partition_point(|e| e.2 < target);
                for &ev in &shard.events[ev_from..] {
                    if is_texture_map_keyword(ev.1) {
                        has_texture_maps = true;
                    }
                    events.push(ev);
                }
                let ref_from = shard.refusals.partition_point(|&o| o < target);
                refused += shard.refusals.len() - ref_from;
                malformed |= shard.malformed_starts.iter().any(|&m| m >= target);
                expected_start = shard.handoff;
            }
            Err(_) => {
                let mut scanner = EntityScanner::new_at(content, target);
                let mut next_handoff = None;
                while !cancelled(cancel) {
                    let Some((id, type_name, start, entity_end)) = scanner.next_entity() else {
                        break;
                    };
                    if start >= end {
                        next_handoff = Some(start);
                        break;
                    }
                    total_records += 1;
                    if need_index {
                        compact_rows.push((id, start as u32, (entity_end - start) as u32));
                    }
                    if !is_boring_leaf(type_name) {
                        if is_texture_map_keyword(type_name) {
                            has_texture_maps = true;
                        }
                        events.push((id, type_name, start, entity_end));
                    }
                }
                refused += scanner.skipped_oversized_ids();
                malformed |= !scanner.malformed_record_starts().is_empty();
                expected_start = next_handoff;
            }
        }
    }

    if need_index && compact_rows.len() > max_rows {
        return None;
    }

    let index = need_index.then(|| IndexBuilder::finish_rows(compact_rows));
    let skipped_entities = total_records.saturating_sub(events.len());
    Some(ParallelScanBatch {
        events,
        skipped_entities,
        index,
        has_texture_maps,
        refused,
        malformed,
    })
}
