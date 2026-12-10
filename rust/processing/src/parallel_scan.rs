// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parallel entity-index construction.
//!
//! [`build_entity_index_parallel`] returns a **byte-identical**
//! [`EntityIndex`](ifc_lite_core::EntityIndex) to the serial
//! [`ifc_lite_core::build_entity_index`], but scans the STEP DATA section on all
//! cores. The STEP scan (entity offsets) is otherwise 100% single-threaded and
//! is a large fraction of load on big models.
//!
//! ## Why byte-identical is achievable despite splitting mid-record
//!
//! The serial builder walks `EntityScanner::next_entity()` from the header-skip
//! to EOF and does `index.insert(id, (start, end))` per entity, so the contract
//! we must reproduce is: **the same key set, the same spans, and last-wins on a
//! duplicate id in file order.**
//!
//! We split the file into N byte ranges and scan them concurrently. Only chunk 0
//! starts at a known-good boundary (`EntityScanner::new`, header-aware); every
//! other chunk starts at an arbitrary byte via `EntityScanner::new_at`, which may
//! land inside a quoted string or a `/* … */` comment. A speculative scan from
//! there can emit garbage "records" until it re-synchronises to the real STEP
//! record grid (STEP is self-synchronising: after the next real `;` terminator
//! the misaligned scanner produces exactly the records an aligned scanner would).
//!
//! The **handoff-stitch** makes this exact, not heuristic:
//!   * Each chunk `i` scans until the first entity whose `start >= range_end_i`,
//!     recording that offset as its `handoff` (the first real entity the *next*
//!     chunk owns), and keeps every earlier record.
//!   * A serial O(N) stitch replays the chunks in order. Chunk 0 is authoritative.
//!     For chunk `i>0` the previous chunk's validated handoff is a **real** entity
//!     start; we binary-search chunk `i`'s records for it. Records before it are
//!     speculative false-starts and are dropped; from it onward the scan is
//!     provably aligned (a record can only begin exactly at that offset if the
//!     `#`-hunt landed on the real `#`, and `find_entity_end` re-parses the record
//!     from its `#`, so the span is computed identically).
//!   * If the handoff is **not** present (the speculative scan overshot it, or a
//!     single record spans the whole chunk), we fall back to a serial rescan of
//!     that one range from the known-real handoff — identical output to the serial
//!     builder for those bytes. This never triggers on real files; it is the
//!     correctness net that keeps the merge byte-identical on adversarial input.
//!
//! Concatenating the validated slices in chunk order reproduces the serial
//! file-order entity stream with no gap and no overlap, so inserting them in that
//! order preserves last-wins exactly.
//!
//! ## Targets
//!
//! Native only. On wasm32 rayon runs inline (no worker threads are wired), so a
//! parallel driver buys nothing and only adds merge overhead — the wasm build
//! delegates straight to the serial scanner and is unchanged.

use ifc_lite_core::{EntityIndex, EntityScanner};

/// One shard's records: `(id, start, end)` per entity, strictly increasing in `start`.
pub type ShardRecords = Vec<(u32, usize, usize)>;

/// One shard's refusals: the `start` byte of each record the scan dropped for
/// an instance name above `u32::MAX` (#3395), strictly increasing.
///
/// Offsets, not a count, because a shard cannot tell on its own which of its
/// refusals are real — see [`scan_shard_with_diagnostics`], which is where
/// that "cannot report from inside a shard" reasoning actually lives.
pub type ShardRefusals = Vec<usize>;

/// [`scan_shard_with_refusals`] without the refusal offsets.
///
/// A shard's refusal list is only meaningful next to the stitch that decides
/// which of the shard's bytes were kept, so this convenience wrapper is for
/// callers that build no index from the result (the parity tests) — a caller
/// that DOES must take the offsets and attribute them, or it reports refusals
/// that no retained record produced.
#[deprecated(note = "use scan_shard_result and its named fields")]
pub fn scan_shard(content: &[u8], range_start: usize, range_end: usize) -> (ShardRecords, Option<usize>) {
    let scan = scan_shard_result(content, range_start, range_end, false);
    (scan.records, scan.handoff)
}

/// [`scan_shard_with_diagnostics`] without the malformed-record offset.
///
/// Kept as its own 3-tuple-returning function — not folded into
/// [`scan_shard_with_diagnostics`] in place — because it is public on a
/// published crate and adding a return value in place would be a breaking
/// change (the same reasoning [`crate::scan_shard_classified`] documents for
/// staying a 3-tuple after #3395 added refusal offsets).
#[deprecated(note = "use scan_shard_result and its named fields")]
pub fn scan_shard_with_refusals(
    content: &[u8],
    range_start: usize,
    range_end: usize,
) -> (ShardRecords, Option<usize>, ShardRefusals) {
    let scan = scan_shard_result(content, range_start, range_end, false);
    (scan.records, scan.handoff, scan.refusals)
}

/// One shard's speculative scan over `[range_start, range_end)`, plus the byte
/// offset of every record this shard refused and, if any, the byte offset of
/// the record that made the scan stop early (#3695's malformed-record stop).
///
/// This is the exact per-chunk primitive [`build_entity_index_parallel`] fans
/// across cores, and the sibling of the wasm **sharded pre-pass**'s
/// `scan_shard_classified_with_refusals`: each browser geometry worker calls
/// that one on a byte range and the main thread stitches the columns
/// (binary-searching each shard for the previous shard's handoff — see the
/// [`native::stitch`] doc). Compiled on all targets (the `native` merge is
/// wasm-gated, but the shard primitive itself is target-independent).
///
/// Chunk 0 (`range_start == 0`) uses the header-aware [`EntityScanner::new`];
/// every other shard starts *speculatively* at `range_start` via
/// [`EntityScanner::new_at`] (which may land mid-record — the handoff stitch
/// makes that exact, not heuristic). Returns every record with
/// `start < range_end` (strictly increasing in `start`), the `handoff` (the
/// `start` of the first record at/after `range_end`, i.e. the next shard's
/// first real entity, or `None` at EOF), the refusal offsets, and the
/// malformed-record stop offset (see below).
///
/// **It does not report either diagnostic, and it must not.** A shard with
/// `range_start > 0` starts at an arbitrary byte, so it can begin inside a
/// quoted value; a string literal containing `#4294967297=IFCWALL(` satisfies
/// the scanner's `#<digits>[ws]*=` shape check (which has no quote context),
/// so the speculative prefix can refuse arbitrarily many records that the file
/// never declared. Reporting from inside the shard therefore turns a file with
/// NOTHING oversized in it into a "skipped N records" warning — a false alarm
/// on valid input, which is worse than the inflated count the first version of
/// this was thought to produce (#3395, retracted reasoning on #3430).
///
/// Bounding by ownership alone (`start < range_end`) does not fix it either:
/// a false refusal parsed out of a quoted value INSIDE the owned range still
/// counts. Only the stitch knows which bytes of a shard were kept, so only the
/// stitch can attribute a refusal — see [`native::stitch`].
///
/// The malformed-record offsets are the `line_start` of every record
/// [`ifc_lite_core::EntityScanner::find_entity_end`] refused. Most are
/// RECOVERABLE: a record missing its `;` is dropped and the scan carries on
/// (#4179), so `records`/`handoff` above continue past it. Only a record with
/// nothing to resume from stops the scan, and that shows in `handoff` being
/// `None` before `range_end`. All of them, not just the first: a shard can
/// hold a speculative drop inside a quoted value AND a real one after it, and
/// [`native::stitch`] must be able to find the real one. Same
/// speculative-prefix caveat as a refusal, so it is not reported here either.
#[deprecated(note = "use scan_shard_result and its named fields")]
pub fn scan_shard_with_diagnostics(
    content: &[u8],
    range_start: usize,
    range_end: usize,
) -> (ShardRecords, Option<usize>, ShardRefusals, Vec<usize>) {
    let scan = scan_shard_result(content, range_start, range_end, false);
    (scan.records, scan.handoff, scan.refusals, scan.malformed_starts)
}

/// A speculative shard; diagnostics are attributed only after the handoff stitch.
#[non_exhaustive]
#[derive(Debug)]
pub struct ShardScan {
    pub records: ShardRecords,
    /// Present only when classification was requested.
    pub classes: Option<Vec<u8>>,
    /// Present when type interning was requested and distinct keywords fit `u16`.
    pub type_indices: Option<Vec<u16>>,
    /// Interned STEP keywords addressed by `type_indices` (exact file spelling).
    pub type_strings: Option<Vec<String>>,
    pub handoff: Option<usize>,
    pub refusals: ShardRefusals,
    pub malformed_starts: Vec<usize>,
}

/// Scan one shard, optionally classifying it without making index-only callers
/// pay for keyword classification. Preserve file order and speculative diagnostics.
pub fn scan_shard_result(content: &[u8], range_start: usize, range_end: usize, classified: bool) -> ShardScan {
    scan_shard_inner::<false>(content, range_start, range_end, classified)
}

/// [`scan_shard_result`] with classification and per-record interned type columns.
/// If a shard contains more than 65,536 distinct type keywords, `type_indices`
/// and `type_strings` are returned as `None` so callers fall back to lexing.
pub fn scan_shard_with_types(content: &[u8], range_start: usize, range_end: usize) -> ShardScan {
    scan_shard_inner::<true>(content, range_start, range_end, true)
}

struct KeywordInterner {
    strings: Vec<String>,
    /// Open-addressed table storing `index + 1` (0 = empty); length is a power of 2.
    slots: Vec<u32>,
}

impl KeywordInterner {
    #[inline]
    fn hash_str(s: &str) -> usize {
        let mut h = 0x811c_9dc5u32;
        for &b in s.as_bytes() {
            h ^= b as u32;
            h = h.wrapping_mul(0x0100_0193);
        }
        h as usize
    }

    fn new() -> Self {
        Self { strings: Vec::new(), slots: vec![0; 64] }
    }

    #[inline(never)]
    fn grow(&mut self) {
        let new_len = (self.slots.len() * 2).max(64);
        let mask = new_len - 1;
        let mut slots = vec![0u32; new_len];
        for (idx, s) in self.strings.iter().enumerate() {
            let mut pos = Self::hash_str(s) & mask;
            while slots[pos] != 0 {
                pos = (pos + 1) & mask;
            }
            slots[pos] = idx as u32 + 1;
        }
        self.slots = slots;
    }

    #[inline(never)]
    fn intern(&mut self, s: &str) -> Option<u16> {
        let mask = self.slots.len() - 1;
        let mut pos = Self::hash_str(s) & mask;
        loop {
            let entry = self.slots[pos];
            if entry == 0 {
                break;
            }
            if self.strings[(entry - 1) as usize] == s {
                return Some((entry - 1) as u16);
            }
            pos = (pos + 1) & mask;
        }
        let next = u16::try_from(self.strings.len()).ok()?;
        if (self.strings.len() + 1) * 2 > self.slots.len() {
            self.grow();
            let mask = self.slots.len() - 1;
            pos = Self::hash_str(s) & mask;
            while self.slots[pos] != 0 {
                pos = (pos + 1) & mask;
            }
        }
        self.strings.push(s.to_string());
        self.slots[pos] = next as u32 + 1;
        Some(next)
    }
}

fn scan_shard_inner<const INTERN_TYPES: bool>(
    content: &[u8],
    range_start: usize,
    range_end: usize,
    classified: bool,
) -> ShardScan {
    let mut scanner = if range_start == 0 {
        EntityScanner::new(content)
    } else {
        EntityScanner::new_at(content, range_start)
    };
    let mut records = Vec::new();
    let mut classes = classified.then(Vec::new);
    let mut type_indices = INTERN_TYPES.then(Vec::new);
    let mut interner = INTERN_TYPES.then(KeywordInterner::new);
    let mut handoff = None;
    while let Some((id, type_name, start, entity_end)) = scanner.next_entity() {
        if start >= range_end {
            handoff = Some(start);
            break;
        }
        records.push((id, start, entity_end));
        if let Some(classes) = classes.as_mut() {
            classes.push(crate::shard_classes::classify_type_name_with_content(
                type_name,
                &content[start..entity_end],
            ));
        }
        if INTERN_TYPES {
            if let (Some(indices), Some(table)) = (type_indices.as_mut(), interner.as_mut()) {
                if let Some(idx) = table.intern(type_name) {
                    indices.push(idx);
                } else {
                    type_indices = None;
                    interner = None;
                }
            }
        }
    }
    ShardScan {
        records,
        classes,
        type_indices: if INTERN_TYPES { type_indices } else { None },
        type_strings: if INTERN_TYPES { interner.map(|t| t.strings) } else { None },
        handoff,
        refusals: scanner.skipped_oversized_id_starts().to_vec(),
        malformed_starts: scanner.malformed_record_starts().to_vec(),
    }
}
/// Build the entity index (expressId -> byte span) across all available cores.
///
/// Byte-identical to [`ifc_lite_core::build_entity_index`] over the same
/// `content`; a drop-in replacement wherever the index is built as a standalone
/// scan on native. On wasm32 it *is* the serial builder.
///
/// Safe to nest under an outer rayon task (it is a pure map-reduce with no locks
/// or channels); rayon work-steals rather than deadlocking. In practice every
/// caller invokes it at the top level, before the per-element geometry
/// `par_iter`, so no nesting occurs.
pub fn build_entity_index_parallel<T>(content: &T) -> EntityIndex
where
    T: AsRef<[u8]> + ?Sized,
{
    let content = content.as_ref();
    #[cfg(target_arch = "wasm32")]
    {
        ifc_lite_core::build_entity_index(content)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        native::build(content)
    }
}

// Split into its own file (module-size ratchet: this is the bulk of the
// merge logic, not test code) — see `native.rs`'s own doc comment.
#[cfg(not(target_arch = "wasm32"))]
#[path = "parallel_scan/native.rs"]
mod native;

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "parallel_scan_tests.rs"]
#[allow(deprecated)] // Keep exercising tuple compatibility until C10.
mod tests;
