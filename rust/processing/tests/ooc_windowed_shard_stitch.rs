// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Multi-shard stitch of WINDOWED shard scans, the out-of-core pre-pass
//! protocol (`packages/geometry/src/shard-window-scan.ts` + `shard-stitch.ts`).
//!
//! An out-of-core worker never sees the whole file: it hands
//! `scan_shard_with_types` a window from one byte before its range through the
//! range end plus a margin, accepts the scan only when the window provably
//! ended the way a whole-file scan would (`isWindowScanComplete`), grows the
//! margin 8x otherwise, and gives up (serial pre-pass) at the cap. The main
//! thread then stitches the rebased shards by binary-searching each shard for
//! the previous shard's handoff (`stitchShards`).
//!
//! The native stitch (`parallel_scan_tests.rs`) always scans the whole file, so
//! nothing exercised this composition in Rust: shards >= 3, windows cutting
//! records, strings holding `#n=X(...);` text. This ports the two TS rules onto
//! plain vectors and asserts, for every shard count and starting margin, that
//! the stitched columns (ids, starts, ends, type names in file spelling) equal
//! the serial scanner's. Ported but not covered here: the >32 MiB sub-window
//! merge and the stitch's refusal / malformed-stop attribution (TS tests own
//! those). The port must follow the TS if either rule changes.
//!
//! It also pins why the malformed-record guard exists: without it, a window
//! that cuts a large record whose strings hold record-shaped text is accepted
//! with fake records in it; and what the gap check alone still catches.

use ifc_lite_core::EntityScanner;
use ifc_lite_processing::{scan_shard_with_types, ShardScan};

/// (id, start, end, type name) per record, in file order.
type Columns = Vec<(u32, usize, usize, String)>;

fn serial(content: &[u8]) -> Columns {
    let mut scanner = EntityScanner::new(content);
    let mut out = Vec::new();
    while let Some((id, ty, start, end)) = scanner.next_entity() {
        out.push((id, start, end, ty.to_string()));
    }
    out
}

/// A clean file whose records vary in length, with comments between records,
/// strings holding record-shaped text (`#n=X(...);`), and a few records far
/// larger than the smallest windows' margins.
fn fixture() -> String {
    let mut s = String::from("ISO-10303-21;\nHEADER;\nFILE_NAME('a;b',$);\nENDSEC;\nDATA;\n");
    for id in 1..=120u32 {
        match id % 7 {
            0 => {
                // A large record: one string of space-separated record text a
                // re-hunting scanner reads as records, then a long numeric tail
                // outside any string. A window ending in that tail drops the
                // record as unbalanced and re-hunts into the string.
                let fakes: Vec<String> = (0..12).map(|k| format!("#{}=IFCWALL($,$);", 900 + id * 20 + k)).collect();
                let tail: Vec<String> = (0..60).map(|k| format!("{k}.5")).collect();
                s.push_str(&format!("#{id}=IFCLABELLIST('{}',({}));\n", fakes.join(" "), tail.join(",")));
            }
            1 => s.push_str(&format!("/* comment before #{id} #77=IFCDOOR($); */\n#{id}=IFCDOOR('d{id}',$);\n")),
            2 => s.push_str(&format!("#{id}=IfcWall('it''s #5=IFCWALL($); quoted',$,$);\n")),
            _ => s.push_str(&format!("#{id}=IFCCARTESIANPOINT((0.,{id}.,1.));\n")),
        }
    }
    s.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    s
}

fn is_step_space(b: u8) -> bool {
    matches!(b, b' ' | b'\n' | b'\r' | b'\t')
}

/// Port of `isWindowScanComplete`. `guard_malformed` toggles the risk (a)
/// guard (reject a window whose scan dropped any record as malformed).
fn window_complete(window: &[u8], shard: &ShardScan, range_start: usize, guard_malformed: bool) -> bool {
    let Some(handoff) = shard.handoff else { return false };
    if guard_malformed && !shard.malformed_starts.is_empty() {
        return false;
    }
    let check_from = shard.records.last().map_or(range_start, |&(_, _, end)| end);
    if shard.records.is_empty() && handoff < check_from {
        return false;
    }
    let mut i = check_from;
    while i < handoff {
        if window[i] == b'/' && window.get(i + 1) == Some(&b'*') {
            let mut close = i + 2;
            while close + 1 < handoff && !(window[close] == b'*' && window[close + 1] == b'/') {
                close += 1;
            }
            if close + 1 >= handoff {
                return false;
            }
            i = close + 2;
            continue;
        }
        if !is_step_space(window[i]) {
            return false;
        }
        i += 1;
    }
    true
}

/// One rebased shard: file-offset records with type names, and its handoff.
struct Shard {
    records: Columns,
    handoff: Option<usize>,
}

/// Port of `scanSingleWindow`: grow the margin 8x until the window is
/// confirmed or reaches the cap. `None` = the load takes the serial pre-pass.
fn scan_windowed(bytes: &[u8], start: usize, end: usize, margin: usize, cap: usize, guard: bool) -> Option<Shard> {
    let from = start.saturating_sub(1);
    let mut m = margin.min(cap);
    loop {
        let to = (end + m).min(bytes.len());
        let window = &bytes[from..to];
        let scan = scan_shard_with_types(window, start - from, end - from);
        if to == bytes.len() || window_complete(window, &scan, start - from, guard) {
            let names = scan.type_strings.as_ref().expect("type strings");
            let idx = scan.type_indices.as_ref().expect("type indices");
            let records = scan
                .records
                .iter()
                .zip(idx)
                .map(|(&(id, s, e), &t)| (id, s + from, e + from, names[t as usize].clone()))
                .collect();
            return Some(Shard { records, handoff: scan.handoff.map(|h| h + from) });
        }
        if m == cap {
            return None;
        }
        m = (m * 8).min(cap);
    }
}

/// Port of `stitchShards`: shard 0 is authoritative; each later shard keeps
/// its records from the previous shard's handoff on, and a shard that hit the
/// end (no handoff) ends the stitch. `None` = a handoff no record of the next
/// shard starts at (the load takes the serial pre-pass).
fn stitch(shards: &[Shard]) -> Option<Columns> {
    let mut out = shards[0].records.clone();
    let mut expected = shards[0].handoff;
    for shard in &shards[1..] {
        let Some(at) = expected else { break };
        let p = shard.records.binary_search_by_key(&at, |r| r.1).ok()?;
        out.extend_from_slice(&shard.records[p..]);
        expected = shard.handoff;
    }
    Some(out)
}

/// One windowed load over `ranges`; `None` = it took the serial pre-pass
/// (correct, only slower).
fn windowed_load(bytes: &[u8], ranges: &[(usize, usize)], margin: usize, cap: usize, guard: bool) -> Option<Columns> {
    let shards: Option<Vec<Shard>> =
        ranges.iter().map(|&(s, e)| scan_windowed(bytes, s, e, margin, cap, guard)).collect();
    stitch(&shards?)
}

fn even_ranges(len: usize, n: usize) -> Vec<(usize, usize)> {
    (0..n).map(|i| (len * i / n, len * (i + 1) / n)).collect()
}

#[test]
fn windowed_multi_shard_stitch_matches_the_serial_scan() {
    let content = fixture();
    let bytes = content.as_bytes();
    let expected = serial(bytes);
    assert!(expected.len() >= 120, "fixture must scan all its records, got {}", expected.len());

    let mut stitched_multi = 0;
    for n in [1usize, 2, 3, 4, 5, 7, 8, 11, 16, 23] {
        for margin in [1usize, 8, 64, 512, 4096] {
            for cap in [margin, margin * 64, 1 << 20] {
                if let Some(columns) = windowed_load(bytes, &even_ranges(bytes.len(), n), margin, cap, true) {
                    assert_eq!(columns, expected, "n={n} margin={margin} cap={cap}");
                    stitched_multi += usize::from(n >= 3);
                }
            }
        }
    }
    assert!(stitched_multi > 20, "too few multi-shard loads stitched to mean anything: {stitched_multi}");
}

/// Every shard boundary at every byte (3 shards: one boundary sweeps, one
/// fixed), with a margin small enough to cut records and grow.
#[test]
fn three_shard_stitch_matches_at_every_boundary() {
    let content = fixture();
    let bytes = content.as_bytes();
    let expected = serial(bytes);
    let len = bytes.len();
    let fixed = len * 2 / 3;
    let mut stitched = 0;
    for split in 1..fixed {
        if let Some(columns) = windowed_load(bytes, &[(0, split), (split, fixed), (fixed, len)], 16, 1 << 20, true) {
            assert_eq!(columns, expected, "split={split}");
            stitched += 1;
        }
    }
    assert!(stitched * 2 > fixed, "most sweeps must stitch, got {stitched} of {fixed}");
}

const HEAD: &str = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n";

fn at(content: &str, needle: &str) -> usize {
    content.find(needle).unwrap_or_else(|| panic!("{needle} not in fixture"))
}

/// Risk (a), pinned on one window: it ends in the numeric tail of #2, outside
/// any string, so the scanner drops #2 as malformed and re-hunts into its
/// string. The range ends at the fake `#902`, so the fake `#901` is the last
/// record, `#902` is the handoff, and one space lies between them: the gap
/// check alone confirms a window holding a record the file does not have.
#[test]
fn a_cut_record_with_record_text_passes_the_gap_check_but_not_the_guard() {
    let content = format!(
        "{HEAD}#1=IFCWALL($);\n#2=IFCLABELLIST('#901=IFCWALL($); #902=IFCWALL($); #903=IFCWALL($);',({}));\n#3=IFCWALL($);\nENDSEC;\n",
        (0..40).map(|k| format!("{k}.5")).collect::<Vec<_>>().join(","),
    );
    let bytes = content.as_bytes();
    let window = &bytes[..at(&content, "(0.5") + 12];
    let scan = scan_shard_with_types(window, 0, at(&content, "#902="));

    let ids: Vec<u32> = scan.records.iter().map(|r| r.0).collect();
    assert_eq!(ids, [1, 901], "the cut #2 must re-hunt into its string");
    assert_eq!(scan.malformed_starts, [at(&content, "#2=")]);
    assert_eq!(scan.handoff, Some(at(&content, "#902=")));
    assert!(window_complete(window, &scan, 0, false), "without the guard the gap check accepts it");
    assert!(!window_complete(window, &scan, 0, true), "the guard must refuse it");
    assert_eq!(serial(bytes).iter().map(|r| r.0).collect::<Vec<_>>(), [1, 2, 3]);
}

/// What the gap check still decides on its own: bytes the scanner skipped
/// without dropping a record. A closed comment (even one holding record text)
/// is skipped the way the whole-file scan skips it, so the window is
/// confirmed; stray text there is something the window scan may have read
/// differently, so it is not.
#[test]
fn the_gap_check_accepts_only_space_and_closed_comments() {
    for (gap, confirmed) in [
        ("\n  \t\r\n", true),
        ("\n/* #5=IFCWALL($); */ \n", true),
        ("\n/* a */ /* b */\n", true),
        ("\nX\n", false),
        ("\n/* a */ junk\n", false),
    ] {
        let content = format!("{HEAD}#1=IFCWALL($);{gap}#2=IFCWALL($);\n#3=IFCWALL($);\nENDSEC;\n");
        let bytes = content.as_bytes();
        let range_end = at(&content, "#2=");
        let scan = scan_shard_with_types(bytes, 0, range_end);
        assert_eq!(scan.handoff, Some(range_end), "gap {gap:?}");
        assert!(scan.malformed_starts.is_empty(), "gap {gap:?}");
        assert_eq!(window_complete(bytes, &scan, 0, true), confirmed, "gap {gap:?}");
    }
}
