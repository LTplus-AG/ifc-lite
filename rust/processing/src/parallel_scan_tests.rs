// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for the native parallel scan + handoff stitch (`parallel_scan.rs`).
//!
//! A sibling file rather than an inline `mod tests`, per the house pattern for
//! a module whose bulk is tests (see `stream_meta.rs`), so the production
//! module stays under the ~400-line rule the `module_size_ratchet` enforces.

use super::native::{range_end, with_chunks_counted};
use ifc_lite_core::{build_entity_index, EntityScanner};

/// How many records a SERIAL whole-file scan refuses over `content`.
/// This is the number the sharded path must reproduce: the target is
/// parity with the serial scanner, not immunity to mis-parsing.
fn serial_refusals(content: &[u8]) -> usize {
    serial_diagnostics(content).0
}

/// Whether a SERIAL whole-file scan stops early on a malformed record.
/// The sharded path must reproduce this too — for the same reason as
/// `serial_refusals`, and for both directions: a fixture the serial scan
/// clears must not acquire a stop from how the boundaries fell, and one it
/// refuses must not lose it to a discarded speculative prefix.
fn serial_malformed(content: &[u8]) -> bool {
    serial_diagnostics(content).1
}

/// One serial drain, both diagnostics: `assert_parallel_matches_serial` wants
/// each fixture's refusal count AND its malformed flag, and scanning twice for
/// them made every fixture in this file cost two whole-file walks.
fn serial_diagnostics(content: &[u8]) -> (usize, bool) {
    let mut scanner = EntityScanner::new(content);
    while scanner.next_entity().is_some() {}
    (
        scanner.skipped_oversized_ids(),
        scanner.malformed_record_start().is_some(),
    )
}

/// Assert `with_chunks_counted(content, n)` equals the serial index —
/// AND attributes the same number of refusals — for a range of chunk
/// counts. Many `n` means many boundary positions, so a boundary lands
/// inside strings/comments/records across the sweep.
fn assert_parallel_matches_serial(content: &[u8], label: &str) {
    let serial = build_entity_index(content);
    let (serial_refused, serial_stopped) = serial_diagnostics(content);
    for n in [1usize, 2, 3, 4, 5, 7, 8, 11, 16, 32, 64] {
        let stitched = with_chunks_counted(content, n);
        let (par, refused, malformed) = (stitched.index, stitched.refused, stitched.malformed);
        assert_eq!(
            par, serial,
            "parallel index (n_chunks={n}) != serial for {label}"
        );
        assert_eq!(
            refused, serial_refused,
            "attributed refusals (n_chunks={n}) != serial ({serial_refused}) for {label}"
        );
        assert_eq!(
            malformed, serial_stopped,
            "attributed malformed-record stop (n_chunks={n}) != serial \
             ({serial_stopped}) for {label}"
        );
    }
}

#[test]
fn empty_and_tiny_and_malformed() {
    assert_parallel_matches_serial(b"", "empty");
    assert_parallel_matches_serial(b"\n", "single-newline");
    assert_parallel_matches_serial(
        b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\n",
        "header-only",
    );
    assert_parallel_matches_serial(
        b"#1=IFCWALL('g',$,$,$,$,$,$,$);\n",
        "no-header",
    );
    // Truncated / malformed: unterminated record, stray '#', bad digits.
    assert_parallel_matches_serial(
        b"DATA;\n#1=IFCWALL('g',$,$\n#2=IFCDOOR( #notanid #=x ; ;",
        "malformed",
    );
}

#[test]
fn simple_data_section() {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for id in 1..=200u32 {
        content.push_str(&format!(
            "#{id}=IFCCARTESIANPOINT(({}.,{}.,{}.));\n",
            id, id, id
        ));
    }
    content.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    assert_parallel_matches_serial(content.as_bytes(), "simple-200");
}

/// Duplicate ids must resolve last-wins in file order, exactly as the
/// serial `insert` loop does.
#[test]
fn duplicate_ids_last_wins() {
    let mut content = String::from("DATA;\n");
    for _ in 0..3 {
        for id in 1..=50u32 {
            content.push_str(&format!("#{id}=IFCWALL('g{id}',$,$,$,$,$,$,$);\n"));
        }
    }
    assert_parallel_matches_serial(content.as_bytes(), "duplicate-ids");
}

/// Adversarial: a record whose quoted string contains fake `;` terminators
/// and fake `#N=IFCWALL(...)` records. A chunk boundary inside the string
/// makes the speculative scanner emit garbage until it re-syncs; the stitch
/// (incl. the fallback) must still reproduce the serial index exactly.
///
/// The fake records must be COMPLETE — `)` before the `;` — or they are not
/// garbage the scanner will emit at all: #4179's record-boundary rules refuse
/// a `;` that closes nothing, so the half-record `IFCWALL(fake ;` this fixture
/// used to spell produced zero in-string records and left the sentence above
/// describing something that no longer happened. `saw_in_string_garbage`
/// below is the guard that makes that failure loud instead of silent.
#[test]
fn chunk_boundary_inside_quoted_string() {
    let mut fake = String::new();
    for k in 0..400 {
        fake.push_str(&format!(";\\n#{}=IFCWALL(fake); still in string ", 90000 + k));
    }
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    content.push_str("#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);\n");
    content.push_str(&format!("#2=IFCWALL('{fake}',$,$,$,$,$,$,$);\n"));
    for id in 3..=120u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    content.push_str("ENDSEC;\n");
    let bytes = content.as_bytes();

    // The premise, asserted rather than assumed: a shard starting inside the
    // quoted value really does emit records the file never declared.
    let string_body = content.find("#2=IFCWALL('").unwrap() + 12;
    let string_end = content[string_body..].find("',$,").unwrap() + string_body;
    let saw_in_string_garbage = [2usize, 3, 4, 5, 7, 8, 11, 16, 32, 64].iter().any(|&n| {
        (0..n).any(|i| {
            let start = i * bytes.len() / n;
            super::scan_shard(bytes, start, range_end(i, n, bytes.len()))
                .0
                .iter()
                .any(|&(_, s, _)| s > string_body && s < string_end)
        })
    });
    assert!(
        saw_in_string_garbage,
        "no shard ever mis-parsed the quoted value — this fixture cannot \
         exercise the stitch's speculative-prefix drop"
    );
    assert_parallel_matches_serial(bytes, "in-string-boundary");
}

/// Build a file with NOTHING oversized in it whose one long quoted
/// value contains `#4294967297=IFCWALL(` many times over.
///
/// `#4294967297` is `u32::MAX + 2`, and `EntityScanner::next_entity`
/// has no quote context — its only guard is the SHAPE check
/// `#<digits>[ws]*=`, which that text satisfies. A serial scan never
/// looks inside the value (it jumps from the record's `#` straight to
/// the terminating `;` past the string), so the serial refusal count
/// here is ZERO. A shard that STARTS inside the value does look, and
/// refuses every occurrence until it resynchronises.
fn clean_file_with_oversized_shaped_text_in_a_string() -> String {
    let mut fake = String::new();
    for k in 0..400 {
        // A COMPLETE record shape, `)` and all: the scanner's record-boundary
        // guards (#4179) reject a `;` that closes nothing, so half a record no
        // longer fools a speculative shard into refusing anything at all.
        fake.push_str(&format!(
            "#4294967297=IFCWALL(fake {k}); still in string "
        ));
    }
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    content.push_str("#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);\n");
    content.push_str(&format!("#2=IFCWALL('{fake}',$,$,$,$,$,$,$);\n"));
    for id in 3..=120u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    content.push_str("ENDSEC;\n");
    content
}

/// THE false alarm (#3395/#3430). A file that declares no oversized
/// instance name must report ZERO refusals however the shard
/// boundaries fall — including when one lands inside a string literal
/// that reads like an oversized declaration.
///
/// This is the case the two previous rounds did not have. Summing the
/// per-shard counts (or bounding them by ownership, `start <
/// range_end`) both fail it: the false refusals are parsed out of
/// bytes the owning shard does own, and are dropped only because the
/// stitch discards the speculative prefix they sit in.
#[test]
fn clean_file_with_an_oversized_shaped_string_reports_no_refusal() {
    let content = clean_file_with_oversized_shaped_text_in_a_string();
    let bytes = content.as_bytes();

    // Guard against the assertion below being vacuous from the other
    // side: if the SERIAL scan refused something here, "parallel == 0"
    // would no longer be the claim being tested.
    assert_eq!(
        serial_refusals(bytes),
        0,
        "fixture must declare no oversized id — the serial scan refuses none"
    );

    // And guard against it being vacuous from THIS side: at least one
    // chunk count must actually make a shard start inside the string
    // and refuse something, or the filter is never exercised.
    let mut saw_a_speculative_refusal = false;
    for n in [2usize, 3, 4, 5, 7, 8, 11, 16, 32, 64] {
        let raw: usize = (0..n)
            .map(|i| {
                let start = i * bytes.len() / n;
                let end = range_end(i, n, bytes.len());
                super::scan_shard_with_refusals(bytes, start, end).2.len()
            })
            .sum();
        if raw > 0 {
            saw_a_speculative_refusal = true;
        }
        assert_eq!(
            with_chunks_counted(bytes, n).refused,
            0,
            "n_chunks={n}: a file with no oversized id must report no refusal \
             (raw per-shard sum was {raw})"
        );
    }
    assert!(
        saw_a_speculative_refusal,
        "fixture never made a shard refuse a false record — it cannot \
         discriminate the fix from the bug"
    );

    // The index itself is unchanged by any of this.
    assert_parallel_matches_serial(bytes, "clean-file-oversized-shaped-string");
}

/// The other direction: a REAL oversized declaration sitting where the
/// sweep drives boundaries across it is counted exactly once, never
/// twice by two shards and never zero times by a dropped prefix.
#[test]
fn a_real_oversized_id_near_a_boundary_counts_exactly_once() {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for id in 1..=60u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    content.push_str("#4294967297=IFCWALL('over',$,$,$,$,$,$,$);\n");
    for id in 61..=120u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    content.push_str("ENDSEC;\n");
    let bytes = content.as_bytes();

    assert_eq!(serial_refusals(bytes), 1, "one real oversized declaration");
    for n in [1usize, 2, 3, 4, 5, 7, 8, 11, 16, 32, 64] {
        assert_eq!(
            with_chunks_counted(bytes, n).refused,
            1,
            "n_chunks={n}: the one real refusal must be counted once"
        );
    }
    // u32::MAX + 2 must not have aliased onto #1 either.
    assert_parallel_matches_serial(bytes, "real-oversized-near-boundary");
}

/// Build a file whose only oversized declaration sits behind a quoted value
/// that a mis-started scan cannot get out of.
///
/// The value carries `#4294967297=IFCWALL(` with neither `'` nor `;` after it
/// until the value closes, so a scan starting in the leading `A` run reads it
/// as a record and then hunts its terminator one quote out of phase for the
/// rest of the file — it emits nothing at all, never reaches the handoff, and
/// forces the stitch onto its serial-rescan arm. Returns the content plus the
/// offsets of the value's record, the handoff record after it, and the real
/// oversized record after that.
fn fixture_behind_an_inescapable_quoted_value(
    pad_to: usize,
    tail_to: usize,
) -> (String, usize, usize, usize) {
    let a = "A".repeat(200);
    let b = "B".repeat(200);
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    while content.len() < pad_to {
        content.push_str("#1=IFCDOOR('gg',$,$,$,$,$,$,$);\n");
    }
    let record_at = content.len();
    content.push_str(&format!("#5=IFCWALL('{a}#4294967297=IFCWALL({b}',$,$,$,$,$,$,$);\n"));
    let handoff_at = content.len();
    content.push_str("#6=IFCDOOR('g6',$,$,$,$,$,$,$);\n");
    let oversized_at = content.len();
    content.push_str("#4294967297=IFCWALL('over',$,$,$,$,$,$,$);\n");
    while content.len() < tail_to {
        content.push_str("#7=IFCDOOR('gg',$,$,$,$,$,$,$);\n");
    }
    (content, record_at, handoff_at, oversized_at)
}

/// Assert chunk `i` of `n` is one the stitch CANNOT slice: it starts inside
/// the quoted value, reaches past the oversized record, and never emits the
/// handoff. Without this the `Err`-arm tests below would pass on the ordinary
/// `Ok` path and prove nothing about the serial rescan.
fn assert_chunk_cannot_resynchronise(
    bytes: &[u8],
    i: usize,
    n: usize,
    record_at: usize,
    handoff_at: usize,
    oversized_at: usize,
) {
    let chunk_start = i * bytes.len() / n;
    let chunk_end = range_end(i, n, bytes.len());
    assert!(
        chunk_start > record_at && chunk_start < handoff_at,
        "chunk {i}/{n} must start inside the quoted value (got {chunk_start})"
    );
    assert!(
        chunk_end > oversized_at,
        "chunk {i}/{n} must reach past the refusal (end {chunk_end})"
    );
    let (recs, _, _) = super::scan_shard_with_refusals(bytes, chunk_start, chunk_end);
    assert!(
        !recs.iter().any(|&(_, s, _)| s == handoff_at),
        "chunk {i}/{n} must FAIL to resynchronise at the handoff, or the \
         serial-rescan arm is never taken and this test proves nothing"
    );
}

/// The `Err` arm's rescan, stopping at a handoff: `target < end`, so the
/// serial rescan really walks bytes — and one of them is a real oversized
/// declaration.
///
/// The chunk-spanning-record test below only reaches `target >= end`, where
/// `rescan_range` returns at its first entity and can never meet a refusal, so
/// nothing there exercises the count the rescan hands back.
#[test]
fn an_oversized_id_in_a_serially_rescanned_range_counts_once() {
    let (content, record_at, handoff_at, oversized_at) =
        fixture_behind_an_inescapable_quoted_value(2_900, 20_000);
    let bytes = content.as_bytes();

    assert_eq!(serial_refusals(bytes), 1, "one real oversized declaration");
    assert_chunk_cannot_resynchronise(bytes, 2, 13, record_at, handoff_at, oversized_at);

    for n in 2..=40usize {
        assert_eq!(
            with_chunks_counted(bytes, n).refused,
            1,
            "n_chunks={n}: the refusal inside the rescanned range, counted once"
        );
    }
    assert_parallel_matches_serial(bytes, "oversized-in-rescanned-range");
}

/// The same rescan, but running off the END of the file: `rescan_range`
/// returns through its EOF arm rather than at a handoff, and that arm reports
/// its refusals separately. A refusal in the file's last chunk would otherwise
/// go unsaid — silence at the tail is still silence.
#[test]
fn an_oversized_id_in_a_rescanned_range_that_hits_eof_counts_once() {
    let (content, record_at, handoff_at, oversized_at) =
        fixture_behind_an_inescapable_quoted_value(17_000, 18_400);
    let bytes = content.as_bytes();

    assert_eq!(serial_refusals(bytes), 1, "one real oversized declaration");
    // The LAST chunk, so its rescan runs to EOF.
    assert_chunk_cannot_resynchronise(bytes, 13, 14, record_at, handoff_at, oversized_at);

    for n in 2..=40usize {
        assert_eq!(
            with_chunks_counted(bytes, n).refused,
            1,
            "n_chunks={n}: the refusal in the file's tail, counted once"
        );
    }
    assert_parallel_matches_serial(bytes, "oversized-in-rescanned-tail");
}

/// A real oversized declaration sitting just past a quoted value that
/// swallows chunk boundaries: whichever chunk ends up owning those bytes —
/// via the `Ok` slice or via the serial rescan the `Err` arm falls back to —
/// must count it exactly once, and the false refusals the mis-started chunks
/// made inside the quoted value must not be counted at all.
#[test]
fn a_real_oversized_id_behind_an_adversarial_string_counts_once() {
    let mut fake = String::new();
    for k in 0..400 {
        // COMPLETE record shape, `)` and all: #4179's record-boundary rules
        // refuse a `;` that closes nothing, so the half-record this used to
        // spell made the speculative scan refuse NOTHING — leaving the
        // assertion below with no false refusals to exclude. Measured: 0 with
        // the old shape, 22975 across the sweep with this one.
        fake.push_str(&format!("#4294967297=IFCWALL(fake {k}); still in string "));
    }
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    content.push_str("#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);\n");
    content.push_str(&format!("#2=IFCWALL('{fake}',$,$,$,$,$,$,$);\n"));
    content.push_str("#3=IFCDOOR('g3',$,$,$,$,$,$,$);\n");
    content.push_str("#4294967297=IFCWALL('over',$,$,$,$,$,$,$);\n");
    for id in 4..=120u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    content.push_str("ENDSEC;\n");
    let bytes = content.as_bytes();

    assert_eq!(serial_refusals(bytes), 1, "one real oversized declaration");
    // Guard against the loop below being vacuous: "none of the in-string ones"
    // says nothing unless the shards actually made some. The sibling
    // `clean_file_with_an_oversized_shaped_string_reports_no_refusal` has had
    // this guard from the start and failed loudly when #4179 killed its
    // fixture; this test had none and went quietly vacuous instead.
    let n = 8usize;
    let speculative: usize = (0..n)
        .map(|i| {
            let start = i * bytes.len() / n;
            super::scan_shard_with_refusals(bytes, start, range_end(i, n, bytes.len()))
                .2
                .len()
        })
        .sum();
    assert!(
        speculative > 1,
        "the quoted value made the shards refuse {speculative} record(s); with \
         nothing false to exclude, the assertion below cannot discriminate the \
         fix from the bug"
    );
    for n in [1usize, 2, 3, 4, 5, 7, 8, 11, 16, 32, 64] {
        assert_eq!(
            with_chunks_counted(bytes, n).refused,
            1,
            "n_chunks={n}: exactly the one real refusal, none of the in-string ones"
        );
    }
    assert_parallel_matches_serial(bytes, "real-oversized-behind-adversarial-string");
}

/// The refusal accounting on the FALLBACK path, which the `Ok`-path tests
/// never reach.
///
/// When a chunk's records do not contain the previous chunk's handoff (here:
/// a single record spans several whole chunks), the stitch throws that chunk
/// away and rescans its bytes serially. The chunk's own refusals go with it —
/// they were parsed from a mid-string start — and the rescan's are what count.
/// A real oversized declaration sitting in the rescanned bytes must therefore
/// still be reported, exactly once.
#[test]
fn an_oversized_id_after_a_chunk_spanning_record_counts_once() {
    let big_name = "X".repeat(20_000);
    let mut content = String::from("DATA;\n");
    content.push_str("#1=IFCPROJECT('g',$,$,$,$,$,$,$,$);\n");
    content.push_str(&format!("#2=IFCWALL('{big_name}',$,$,$,$,$,$,$);\n"));
    content.push_str("#4294967297=IFCWALL('over',$,$,$,$,$,$,$);\n");
    for id in 3..=40u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    let bytes = content.as_bytes();

    assert_eq!(serial_refusals(bytes), 1, "one real oversized declaration");
    for n in [1usize, 2, 3, 4, 5, 7, 8, 11, 16, 32, 64] {
        assert_eq!(
            with_chunks_counted(bytes, n).refused,
            1,
            "n_chunks={n}: the refusal in the rescanned range must be counted once"
        );
    }
    assert_parallel_matches_serial(bytes, "oversized-after-chunk-spanning-record");
}

/// One record larger than a chunk (forces the "record spans chunk" /
/// fallback path where the handoff sits beyond a chunk's whole range).
#[test]
fn record_larger_than_chunk() {
    let big_name = "X".repeat(20_000);
    let mut content = String::from("DATA;\n");
    content.push_str("#1=IFCPROJECT('g',$,$,$,$,$,$,$,$);\n");
    content.push_str(&format!("#2=IFCWALL('{big_name}',$,$,$,$,$,$,$);\n"));
    for id in 3..=40u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    assert_parallel_matches_serial(content.as_bytes(), "record-larger-than-chunk");
}

// ---------------------------------------------------------------------------
// #3695's Rust twin: a record with an unterminated `'` string (or `/* … */`
// comment) has no terminator for `find_entity_end` to find, so the SERIAL
// scanner stops the whole scan there — nothing past that byte is ever in the
// serial index, unlike an oversized-id refusal, which skips one record and
// keeps going. Byte-identity with serial (this module's whole contract)
// means the parallel path must reproduce that same truncation point AND
// report that it happened, at every chunk count and wherever the malformed
// record lands relative to a shard boundary.
// ---------------------------------------------------------------------------

fn malformed_record_fixture() -> (String, u32, u32) {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for id in 1..=200u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    // #201's string never closes.
    content.push_str("#201=IFCWALL('never closes,$,$,$,$,$,$,$);\n");
    for id in 202..=400u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    (content, 200, 201)
}

#[test]
fn malformed_record_truncates_and_is_reported_at_every_chunk_count() {
    let (content, last_good_id, malformed_id) = malformed_record_fixture();
    let bytes = content.as_bytes();

    let serial = build_entity_index(bytes);
    // Guard the fixture: the serial scanner really does stop AT the
    // malformed record, not before or after it, or nothing below is testing
    // the shape this test is named for.
    assert!(serial.contains_key(&last_good_id), "the record before the malformed one must survive");
    assert!(!serial.contains_key(&malformed_id), "the malformed record itself must not appear");
    assert!(!serial.contains_key(&(malformed_id + 1)), "every record after the malformed one must be gone");

    for n in [1usize, 2, 3, 4, 5, 7, 8, 11, 16, 32, 64] {
        let stitched = with_chunks_counted(bytes, n);
        let (par, refused, malformed) = (stitched.index, stitched.refused, stitched.malformed);
        assert_eq!(
            par, serial,
            "n_chunks={n}: parallel index must match the serial truncation exactly"
        );
        assert_eq!(refused, 0, "n_chunks={n}: this fixture has no oversized ids");
        assert!(
            malformed,
            "n_chunks={n}: the malformed record must be attributed, not silently dropped \
             the way the pre-#3695 scanner dropped it"
        );
    }

    // The public, thread-count-driven entry point must agree too.
    assert_eq!(
        super::build_entity_index_parallel(bytes),
        serial,
        "build_entity_index_parallel must match the serial truncation exactly"
    );
}

// The stitched malformed flag reaching the installed report sink THROUGH
// `native::build`'s own call site (not a test calling `report_malformed_records`
// on `with_chunks_counted`'s return value, which proves only that the flag is
// computed, not that anything wires it to the sink in production) is pinned
// in the integration test `rust/processing/tests/issue_3395_oversized_id_report.rs`
// — it owns the report sink for its process, and needs a fixture over
// `PARALLEL_MIN_BYTES` to reach `native::build`'s fork/join path at all.

/// Fixture leg: byte-identical over real models when present. Sweeps chunk
/// counts AND checks the public `build_entity_index_parallel` (thread-count
/// driven) path. Skips (never fails) when fixtures are absent.
///
/// `ara3d/AC-20-Smiley-West-10-Bldg.ifc` was the original third leg but is
/// not, and never was, in `tests/models/manifest.json` — `pnpm fixtures`
/// cannot fetch it, so this leg silently never ran. Swapped for
/// `ara3d/advanced_model.ifc` (35MB, in the manifest), which serves the
/// same role: a third large, structurally distinct real model. The test
/// is model-agnostic (byte-identical parallel-vs-serial STEP scan), so any
/// large real fixture exercises the same property.
#[test]
fn fixtures_byte_identical() {
    for rel in [
        "ara3d/schependomlaan.ifc",
        "ara3d/advanced_model.ifc",
        "various/01_BIMcollab_Example_ARC.ifc",
    ] {
        let Some(content) = ifc_lite_testkit::fixture_bytes(rel) else {
            continue;
        };
        assert_parallel_matches_serial(&content, rel);
        assert_eq!(
            super::build_entity_index_parallel(&content),
            build_entity_index(&content),
            "public build_entity_index_parallel != serial for {rel}"
        );
    }
}

/// #4179: one record missing its `;` must not cost a SHARDED scan the whole
/// tail of the file.
///
/// This is the measurement `close_step_record` (ifc_lite_core parser::lexical)
/// cites for why a refusal recovers instead of stopping: a stopped shard hands
/// back `handoff = None`, the stitch reads that as "no more real entities",
/// and every LATER shard is dropped. Asserted through the real stitch, not the
/// scanner alone, because the scanner alone cannot show the amplification.
#[test]
fn missing_terminator_does_not_cost_the_sharded_scan_its_tail_4179() {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for id in 1..=40u32 {
        // #20 loses its ';'; every other record is well-formed.
        let terminator = if id == 20 { "" } else { ";" };
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$){terminator}\n"));
    }
    content.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    let bytes = content.as_bytes();

    // Serial ground truth: exactly #20 is lost, and the stop is reported.
    let serial = build_entity_index(bytes);
    assert_eq!(serial.len(), 39, "serial scan must drop only the broken record");
    assert!(!serial.contains_key(&20));
    assert!(serial.contains_key(&40), "the tail must survive a serial scan");
    assert!(serial_malformed(bytes), "the broken record must still be reported");

    // And the sharded path must match it at every chunk count. Before the
    // recovery, n_chunks=4 came back with 19 of the 40.
    assert_parallel_matches_serial(bytes, "missing-terminator-mid-file");
}

/// #4179 review, finding 2: a shard can now hold BOTH a speculative malformed
/// record and a real one, and only the real one must be reported.
///
/// Before recovery this could not happen: a malformed record stopped the scan,
/// so a shard had at most one. Now the speculative prefix hits one, recovers,
/// and carries on into the record the file really declares. `mark_malformed`
/// kept only the FIRST, so the stitch's `>= target` filter tested the
/// speculative offset, rejected it, and reported nothing for a file the serial
/// scan flags.
#[test]
fn a_speculative_stop_does_not_mask_a_real_one_4179() {
    let mut fake = String::new();
    for k in 0..400 {
        // Unbalanced, so a shard starting mid-string marks it malformed and
        // then RECOVERS, which is what lets a second one follow.
        // Balanced, so a shard starting mid-string RECOVERS from each of
        // these and carries on: that is what lets it reach a second, real
        // drop. The trailing `x` before the `;` is what makes each one a drop
        // rather than an accepted record.
        fake.push_str(&format!("#9000{k}=IFCWALL(fake {k}) x; still in string "));
    }
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    content.push_str("#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);\n");
    content.push_str(&format!("#2=IFCWALL('{fake}',$,$,$,$,$,$,$);\n"));
    for id in 3..=60u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    // The real one: no terminator of its own, well after the quoted value.
    content.push_str("#900=IFCWALL('real',$,$,$,$,$,$,$)\n");
    for id in 61..=120u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    content.push_str("ENDSEC;\n");
    let bytes = content.as_bytes();

    assert!(serial_malformed(bytes), "the fixture must declare a real stop");
    for n in [1usize, 2, 3, 4, 5, 7, 8, 11, 16, 32, 64] {
        assert!(
            with_chunks_counted(bytes, n).malformed,
            "n_chunks={n}: the real malformed record went unreported"
        );
    }
}

/// #4179 review finding 2: a shard must report EVERY record it dropped, not
/// just the first.
///
/// Recovery made a shard able to hold two: a speculative drop parsed out of a
/// quoted value it started inside, and a real one after it resynchronised.
/// While the scanner kept only the first, a shard whose retained region held
/// the real record reported the speculative offset instead, and the stitch's
/// "is it inside my region" filter then discarded the real record's report
/// with it. Measured before the fix at four chunks: the shard covering the
/// real malformed record at 19443 reported 16191.
#[test]
fn a_shard_reports_every_record_it_dropped_not_just_the_first_4179() {
    let mut fake = String::new();
    for k in 0..400 {
        // Balanced, so a shard starting mid-string RECOVERS from each of
        // these and carries on: that is what lets it reach a second, real
        // drop. The trailing `x` before the `;` is what makes each one a drop
        // rather than an accepted record.
        fake.push_str(&format!("#9000{k}=IFCWALL(fake {k}) x; still in string "));
    }
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    content.push_str("#1=IFCPROJECT('guid',$,$,$,$,$,$,$,$);\n");
    content.push_str(&format!("#2=IFCWALL('{fake}',$,$,$,$,$,$,$);\n"));
    for id in 3..=60u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    let real = content.len();
    content.push_str("#900=IFCWALL('real',$,$,$,$,$,$,$)\n");
    for id in 61..=120u32 {
        content.push_str(&format!("#{id}=IFCDOOR('g{id}',$,$,$,$,$,$,$);\n"));
    }
    content.push_str("ENDSEC;\n");
    let bytes = content.as_bytes();
    assert!(serial_malformed(bytes), "the fixture must declare a real drop");

    // Every shard whose range covers the real record must report THAT offset,
    // whatever its speculative prefix also found on the way in.
    let mut checked = 0usize;
    for n in [2usize, 4, 8, 16] {
        for i in 0..n {
            let start = i * bytes.len() / n;
            let end = range_end(i, n, bytes.len());
            if !(start <= real && real < end) {
                continue;
            }
            let (_records, _handoff, _refusals, malformed) =
                super::scan_shard_with_diagnostics(bytes, start, end);
            assert!(
                malformed.contains(&real),
                "n_chunks={n} shard {i} covers the real drop at {real} but reported {malformed:?}"
            );
            checked += 1;
        }
    }
    assert!(checked >= 4, "fixture never put the real drop inside a shard");
}

/// #7541: an unescaped apostrophe pair (`'it's'` in #20, `'Bob's'` in #30)
/// must cost the sharded scan exactly what it costs the serial one, wherever
/// the shard boundary falls: on every record boundary between them, and on
/// every byte inside either Name string, where the second shard starts with
/// its quote state inverted. Every byte of the DATA section is a cut here, a
/// superset of both. The cut is placed exactly by padding the file so that
/// `with_chunks_counted(_, 2)`'s midpoint lands on it: blank lines before
/// `DATA;` move it earlier, trailing blank lines move it later.
#[test]
fn stray_apostrophe_pair_stitches_like_the_serial_scan_at_every_cut_7541() {
    let vectors: serde_json::Value = serde_json::from_str(include_str!(
        "../../../rust/core/tests/fixtures/step-stray-apostrophe.json"
    ))
    .unwrap();
    let pair = vectors
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["name"] == "pair")
        .expect("the shared fixture carries the `pair` vector");
    let records: Vec<&str> = pair["records"].as_array().unwrap().iter().map(|r| r.as_str().unwrap()).collect();
    let head = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('a','',(''),(''),'','','');\n\
                FILE_SCHEMA(('IFC4'));\nENDSEC;\n";
    let data = format!("DATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n", records.join("\n"));
    let base_len = head.len() + data.len();
    let first = head.len() + "DATA;\n".len();
    let last = first + records.join("\n").len();
    let at = |needle: &str| head.len() + data.find(needle).unwrap();
    let names = [(at("'it's'"), "'it's'".len()), (at("'Bob's'"), "'Bob's'".len())];
    let boundaries: Vec<usize> = ["#20=", "#21=", "#22=", "#30=", "#31="].iter().map(|d| at(d)).collect();

    let mut covered = 0usize;
    for cut in first..=last {
        // Pad so that (len / 2) == cut + pre, with `cut` measured in the
        // unpadded file.
        let (pre, post) = if 2 * cut >= base_len { (0, 2 * cut - base_len) } else { (base_len - 2 * cut, 0) };
        let content = format!("{head}{}{data}{}", "\n".repeat(pre), "\n".repeat(post));
        let bytes = content.as_bytes();
        assert_eq!(bytes.len() / 2, cut + pre, "the padding must put the shard cut at {cut}");

        let mut serial = ifc_lite_core::EntityIndex::default();
        let mut scanner = EntityScanner::new(bytes);
        while let Some((id, _, start, end)) = scanner.next_entity() {
            serial.insert(id, (start, end));
        }
        let mut ids: Vec<u32> = serial.keys().copied().collect();
        ids.sort_unstable();
        assert_eq!(ids, [1, 2, 3, 21, 22, 31], "serial ground truth at cut {cut}");
        assert_eq!(scanner.malformed_record_starts().len(), 2, "serial reports #20 and #30");

        let stitched = with_chunks_counted(bytes, 2);
        assert_eq!(stitched.index, serial, "stitched index != serial with the shard cut at byte {cut}");
        assert!(stitched.malformed, "cut {cut}: the dropped records must still be reported");

        let inside_name = names.iter().any(|&(s, len)| s < cut && cut < s + len);
        if inside_name || boundaries.contains(&cut) {
            covered += 1;
        }
    }
    assert!(covered >= 5 + 5 + 6, "the sweep must cover every boundary and Name byte, got {covered}");
}

#[test]
fn scan_shard_with_types_interns_every_record_type_matching_serial_scanner() {
    let content = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0001',$,'P',$,$,$,$,$,#2);\n\
#2=IFCCARTESIANPOINT((0.,0.,0.));\n\
#3=IFCCARTESIANPOINT((1.,0.,0.));\n\
#4=IFCWALL('0004',$,'W',$,$,$,$,$);\n\
#5=IFCWALL('0005',$,'W2',$,$,$,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let shard = super::scan_shard_with_types(content, 0, content.len());
    let indices = shard.type_indices.expect("type_indices populated");
    let strings = shard.type_strings.expect("type_strings populated");
    assert_eq!(indices.len(), shard.records.len());
    assert_eq!(strings.len(), 3, "only 3 distinct types interned");

    let mut scanner = EntityScanner::new(content);
    let mut expected = Vec::new();
    while let Some((id, ty, start, end)) = scanner.next_entity() {
        expected.push((id, ty.to_string(), start, end));
    }
    assert_eq!(shard.records.len(), expected.len());
    for (i, (id, ty, start, end)) in expected.iter().enumerate() {
        assert_eq!(shard.records[i], (*id, *start, *end));
        assert_eq!(&strings[indices[i] as usize], ty);
    }
}

#[test]
fn scan_shard_with_types_keeps_exactly_u16_max_plus_one_distinct_types() {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for i in 0..=u16::MAX as u32 {
        content.push_str(&format!("#{}=CUSTOMTYPE{i}($);\n", i + 1));
    }
    content.push_str("ENDSEC;\n");
    let shard = super::scan_shard_with_types(content.as_bytes(), 0, content.len());
    assert_eq!(shard.records.len(), 65_536);
    let indices = shard.type_indices.expect("65,536 distinct names fit in u16");
    let strings = shard.type_strings.expect("65,536 distinct names fit in u16");
    assert_eq!(indices.len(), 65_536);
    assert_eq!(strings.len(), 65_536);
    assert_eq!(indices[65_535], u16::MAX);
    assert_eq!(strings[u16::MAX as usize], "CUSTOMTYPE65535");
}

#[test]
fn scan_shard_with_types_drops_type_columns_cleanly_past_u16_capacity() {
    let mut content = String::from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n");
    for i in 0..=65_536u32 {
        content.push_str(&format!("#{}=CUSTOMTYPE{i}($);\n", i + 1));
    }
    content.push_str("ENDSEC;\n");
    let shard = super::scan_shard_with_types(content.as_bytes(), 0, content.len());
    assert_eq!(shard.records.len(), 65_537);
    assert!(shard.type_indices.is_none(), "must drop type_indices past 65,536 distinct names");
    assert!(shard.type_strings.is_none(), "must drop type_strings past 65,536 distinct names");
}
