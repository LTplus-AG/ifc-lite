// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native parallel entity scan + handoff-stitch for large IFC files (>= 8 MB).
//!
//! Splits the raw byte slice into equal-sized shards, scans each shard on a
//! rayon worker (recording every `(id, start, len)` span plus only the ~2-5%
//! classification-relevant entities), and stitches chunks in exact file order
//! using the validated byte-offset handoff protocol from `parallel_scan::native`.

use super::super::entity_index::{IndexBuilder, ProcessingIndex};
use super::super::ProcessingRequest;
use super::{finish_scan, is_texture_map_keyword, Scan, ScanOutput};
use crate::scan::ScanClass;
use ifc_lite_core::{EntityDecoder, EntityScanner};
use rayon::prelude::*;

const PARALLEL_MIN_BYTES: usize = 8 * 1024 * 1024;
const MIN_CHUNK_BYTES: usize = 2 * 1024 * 1024;

type Row = (u32, u32, u32);

struct ShardResult<'a> {
    records: Vec<Row>,
    events: Vec<(u32, &'a str, usize, usize)>,
    handoff: Option<usize>,
    refusals: Vec<usize>,
    malformed_starts: Vec<usize>,
}

pub(super) fn eligible(content: &[u8], quick: bool, layers: bool) -> bool {
    !quick
        && !layers
        && content.len() >= PARALLEL_MIN_BYTES
        && u32::try_from(content.len()).is_ok()
        && rayon::current_num_threads() > 1
}

#[inline]
fn is_interesting_record(
    content: &[u8],
    type_name: &str,
    start: usize,
    end: usize,
    want_properties: bool,
) -> bool {
    if crate::georeferencing::georeferencing_candidate_type(type_name).is_some()
        || is_texture_map_keyword(type_name)
    {
        return true;
    }
    let class = ScanClass::classify(type_name);
    match class {
        ScanClass::PresentationLayerAssignment
        | ScanClass::PropertySet
        | ScanClass::Property => false,
        ScanClass::RelDefinesByProperties => want_properties,
        ScanClass::Other | ScanClass::MaterialLayerSet => {
            ifc_lite_core::is_geometry_job(type_name, &content[start..end])
                || ifc_lite_core::type_product_ifc_type(type_name).is_some()
        }
        _ => true,
    }
}

#[inline]
fn range_end(i: usize, n_chunks: usize, len: usize) -> usize {
    if i + 1 == n_chunks {
        len
    } else {
        (i + 1) * len / n_chunks
    }
}

fn scan_shard<'a>(
    content: &'a [u8],
    i: usize,
    n_chunks: usize,
    want_properties: bool,
) -> ShardResult<'a> {
    let range_start = i * content.len() / n_chunks;
    let end = range_end(i, n_chunks, content.len());
    let mut scanner = if range_start == 0 {
        EntityScanner::new(content)
    } else {
        EntityScanner::new_at(content, range_start)
    };
    let est = (end - range_start) / 50;
    let mut records = Vec::with_capacity(est);
    let mut events = Vec::new();
    let mut handoff = None;
    while let Some((id, type_name, start, entity_end)) = scanner.next_entity() {
        if start >= end {
            handoff = Some(start);
            break;
        }
        records.push((id, start as u32, (entity_end - start) as u32));
        if is_interesting_record(content, type_name, start, entity_end, want_properties) {
            events.push((id, type_name, start, entity_end));
        }
    }
    ShardResult {
        records,
        events,
        handoff,
        refusals: scanner.skipped_oversized_id_starts().to_vec(),
        malformed_starts: scanner.malformed_record_starts().to_vec(),
    }
}

/// Parallel shard scan + exact file-order stitch into a fresh `Scan`. Returns
/// the finalized `(ScanOutput, Option<ProcessingIndex>)`.
#[inline(never)]
pub(super) fn scan_entities_parallel<'a>(
    content: &'a [u8],
    req: &'a ProcessingRequest,
    decoder: &mut EntityDecoder<'_>,
    inline_index: Option<IndexBuilder>,
) -> (ScanOutput, Option<ProcessingIndex>) {
    let mut scan = Scan::new(content, req, decoder, None, Some(false));
    let len = content.len();
    let n_chunks = rayon::current_num_threads()
        .min((len / MIN_CHUNK_BYTES).max(1))
        .max(1);
    let want_properties = scan.want_properties();
    let shards: Vec<ShardResult<'a>> = (0..n_chunks)
        .into_par_iter()
        .map(|i| scan_shard(content, i, n_chunks, want_properties))
        .collect();

    let use_compact = matches!(inline_index, Some(IndexBuilder::Compact { .. }));
    let mut compact_rows: Vec<Row> = if use_compact {
        let total_cap: usize = shards.iter().map(|s| s.records.len()).sum();
        Vec::with_capacity(total_cap)
    } else {
        Vec::new()
    };
    let mut hash_builder = if use_compact { None } else { inline_index };
    let compact_max_rows = len / 50;

    let mut push_rows = |rows: &[Row]| {
        if let Some(builder) = &mut hash_builder {
            for &(id, s, l) in rows {
                let s = s as usize;
                builder.insert(id, (s, s + l as usize));
            }
        } else if use_compact {
            compact_rows.extend_from_slice(rows);
        }
    };

    // Chunk 0 starts at the real header-skip boundary (no speculative prefix).
    scan.note_entity_count(shards[0].records.len());
    push_rows(&shards[0].records);
    for &(id, type_name, start, end) in &shards[0].events {
        scan.visit_without_index(id, type_name, start, end);
    }
    let mut expected_start = shards[0].handoff;
    let mut refused = shards[0].refusals.len();
    let mut malformed = !shards[0].malformed_starts.is_empty();

    for (i, shard) in shards.iter().enumerate().skip(1) {
        let Some(target) = expected_start else { break };
        let end = range_end(i, n_chunks, len);
        match shard.records.binary_search_by_key(&target, |r| r.1 as usize) {
            Ok(p) => {
                let retained = &shard.records[p..];
                scan.note_entity_count(retained.len());
                push_rows(retained);
                let ev_from = shard.events.partition_point(|e| e.2 < target);
                for &(id, type_name, start, end) in &shard.events[ev_from..] {
                    scan.visit_without_index(id, type_name, start, end);
                }
                let ref_from = shard.refusals.partition_point(|&o| o < target);
                refused += shard.refusals.len() - ref_from;
                malformed |= shard.malformed_starts.iter().any(|&m| m >= target);
                expected_start = shard.handoff;
            }
            Err(_) => {
                let mut scanner = EntityScanner::new_at(content, target);
                let mut next_handoff = None;
                while let Some((id, type_name, start, entity_end)) = scanner.next_entity() {
                    if start >= end {
                        next_handoff = Some(start);
                        break;
                    }
                    scan.note_entity_count(1);
                    let row = (id, start as u32, (entity_end - start) as u32);
                    push_rows(std::slice::from_ref(&row));
                    scan.visit_without_index(id, type_name, start, entity_end);
                }
                refused += scanner.skipped_oversized_ids();
                malformed |= !scanner.malformed_record_starts().is_empty();
                expected_start = next_handoff;
            }
        }
    }

    ifc_lite_core::report_scan_diagnostics(refused, malformed);

    let index = if let Some(builder) = hash_builder {
        Some(builder.finish())
    } else if use_compact {
        if compact_rows.len() > compact_max_rows {
            // Preserve the #3921 duplicate-heavy compact staging budget.
            let mut map = rustc_hash::FxHashMap::default();
            for (id, s, l) in compact_rows {
                let s = s as usize;
                map.insert(id, (s, s + l as usize));
            }
            Some(ProcessingIndex::hash(std::sync::Arc::new(map)))
        } else {
            Some(IndexBuilder::finish_rows(compact_rows))
        }
    } else {
        None
    };
    finish_scan(scan, index)
}
