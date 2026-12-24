// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Scanning a file in pieces must find the same records, in the same order,
//! and refuse the same ones, wherever one piece ends and the next begins.
//!
//! The truth is not another scanner: the file is put together here, so the
//! place of every record is known. An engine with its own way to scan in
//! pieces is tested by calling it in [`in_pieces`].

use ifc_lite_core::{build_entity_index, EntityScanner};
use ifc_lite_processing::{build_entity_index_parallel, scan_shard_result};
use ifc_lite_testkit::step_file;
use std::collections::BTreeMap;

/// The size of a piece in the engine under test.
const PIECE: usize = 512 * 1024;

enum Line {
    Record(u32, String),
    /// Its id does not fit 32 bits.
    Refused(String),
    /// It has no `;`; this project drops only that one record (#4179).
    Unfinished(String),
    /// Text between records.
    Noise(String),
}

/// The records as `(id, start, end)` in file order, and where the
/// refused and the unfinished ones start.
#[derive(Debug, Default, PartialEq)]
struct Found {
    records: Vec<(u32, usize, usize)>,
    refused: Vec<usize>,
    unfinished: Vec<usize>,
}

fn assemble(lines: &[Line]) -> (String, Found) {
    let texts: Vec<&str> = lines
        .iter()
        .map(|line| match line {
            Line::Record(_, text)
            | Line::Refused(text)
            | Line::Unfinished(text)
            | Line::Noise(text) => text.as_str(),
        })
        .collect();
    let file = step_file("IFC4", &texts);
    let mut at = file.find("DATA;\n").expect("a data section") + "DATA;\n".len();
    let mut found = Found::default();
    for (line, text) in lines.iter().zip(&texts) {
        match line {
            Line::Record(id, _) => found.records.push((*id, at, at + text.len())),
            Line::Refused(_) => found.refused.push(at),
            Line::Unfinished(_) => found.unfinished.push(at),
            Line::Noise(_) => {}
        }
        at += text.len() + 1;
    }
    (file, found)
}

/// Every kind of record and of trap once, about 1 KiB.
fn mixed() -> Vec<Line> {
    let record = |id: u32, rest: &str| Line::Record(id, format!("#{id}={rest};"));
    vec![
        record(12, "IFCCARTESIANPOINT((0.,0.,0.))"),
        Line::Noise("/* it's #7=IFCWALL('fake',$); #8=IFCSLAB( ; 'open */".to_string()),
        record(
            900,
            "IFCPERSON('it''s; #7=IFCWALL(''a'',$); /* #8=',$,$,$,$,$,$,$)",
        ),
        record(3, "IFCDIRECTION((0.,0.,1.))"),
        Line::Refused("#4294967296=IFCWALL('a;b',$,$,$,$,$,$,$,$);".to_string()),
        record(
            u32::MAX,
            "IFCPERSON('*/ #4294967297=IFCWALL(',$,$,$,$,$,$,$)",
        ),
        Line::Noise("/* #4294967298=IFCWALL($); */\r\n\r\n   \t".to_string()),
        // The same id again: a later record, listed like any other.
        record(3, "IFCDIRECTION((1.,0.,0.))"),
        Line::Record(
            5,
            "#5 /* #6=;' */ =\r\n IFCPERSON /* ( */ ('''',\r\n$,$,$,$,$,$,$) ;".to_string(),
        ),
        Line::Unfinished("#6=IFCDIRECTION((0.,1.,0.))".to_string()),
        record(4_000_000_000, "IFCPERSON('',$,$,$,$,$,$,$)"),
        record(13, "IFCPERSON('#1','=','(',$,$,$,$,$)"),
        Line::Refused("#99999999999999999999=IFCPERSON('/*',$,$,$,$,$,$,$);".to_string()),
        record(14, "IFCPERSON('*/',$,$,$,$,$,$,$)"),
    ]
}

/// `text` scanned in pieces that end at `borders` and at its end.
fn in_pieces(text: &[u8], borders: &[usize]) -> Found {
    let mut found = Found::default();
    let mut from = 0;
    // The first record not yet found; only the piece before knows it.
    let mut next = None;
    for &end in borders.iter().chain([&text.len()]) {
        let mut piece = scan_shard_result(text, from, end, false);
        if let Some(target) = next.filter(|_| from > 0) {
            if target >= end {
                // One record covers this whole piece.
                from = end;
                continue;
            }
            if !piece.records.iter().any(|r| r.1 == target) {
                piece = scan_shard_result(text, target, end, false);
            }
            piece.records.retain(|r| r.1 >= target);
            piece.refusals.retain(|&at| at >= target);
            piece.malformed_starts.retain(|&at| at >= target);
        } else if from > 0 {
            break;
        }
        found.records.append(&mut piece.records);
        found.refused.append(&mut piece.refusals);
        found.unfinished.append(&mut piece.malformed_starts);
        next = piece.handoff;
        from = end;
    }
    found
}

/// Walks `text` from its start to its end.
fn in_one_go(text: &[u8]) -> Found {
    let mut scanner = EntityScanner::new(text);
    let mut records = Vec::new();
    while let Some((id, _, start, end)) = scanner.next_entity() {
        records.push((id, start, end));
    }
    Found {
        records,
        refused: scanner.skipped_oversized_id_starts().to_vec(),
        unfinished: scanner.malformed_record_starts().to_vec(),
    }
}

/// Both index builders must know exactly the last record of every id.
fn check_index(text: &str, truth: &Found) {
    let last: BTreeMap<u32, (usize, usize)> = truth
        .records
        .iter()
        .map(|&(id, start, end)| (id, (start, end)))
        .collect();
    let serial: BTreeMap<_, _> = build_entity_index(text).into_iter().collect();
    assert_eq!(serial, last, "the index of a serial scan");
    let parallel: BTreeMap<_, _> = build_entity_index_parallel(text).into_iter().collect();
    assert_eq!(parallel, last, "the index of a parallel scan");
}

#[test]
fn a_scan_in_one_go() {
    let (text, truth) = assemble(&mixed());
    assert_eq!(in_one_go(text.as_bytes()), truth);
    check_index(&text, &truth);
}

#[test]
fn every_border_between_two_pieces() {
    let (text, truth) = assemble(&mixed());
    for border in 1..text.len() {
        assert_eq!(
            in_pieces(text.as_bytes(), &[border]),
            truth,
            "border at byte {border}"
        );
    }
}

/// Down to pieces of one byte, far smaller than any record.
#[test]
fn every_size_of_piece() {
    let (text, truth) = assemble(&mixed());
    for size in 1..text.len() {
        let borders: Vec<_> = (size..text.len()).step_by(size).collect();
        assert_eq!(
            in_pieces(text.as_bytes(), &borders),
            truth,
            "pieces of {size} bytes"
        );
    }
}

/// The same with pieces of the real size: the mixed records lie across the
/// first border, moved on by one byte at a time.
#[test]
fn every_border_with_pieces_of_the_real_size() {
    let (small, _) = assemble(&mixed());
    let head = small.find("DATA;\n").expect("a data section") + "DATA;\n".len();
    let length = small.len() - head;
    for shift in 0..length {
        let mut lines = vec![Line::Noise(" ".repeat(PIECE - head - 1 - shift))];
        lines.extend(mixed());
        let (text, truth) = assemble(&lines);
        let borders: Vec<_> = (PIECE..text.len()).step_by(PIECE).collect();
        assert_eq!(
            in_pieces(text.as_bytes(), &borders),
            truth,
            "{shift} bytes before the border"
        );
    }
}

/// Records of 64 KiB, one byte less and one more, and one that is longer than
/// five pieces, full of what looks like records.
#[test]
fn long_records() {
    let trap = "; ''#7=IFCWALL( */ /* ";
    for length in [65_535, 65_536, 65_537, 5 * PIECE + 1] {
        let (before, after) = ("#21=IFCPERSON('", "',$,$,$,$,$,$,$);");
        let inside = length - before.len() - after.len();
        let mut name = trap.repeat(inside / trap.len());
        name += &"x".repeat(inside - name.len());
        let mut lines = mixed();
        lines.push(Line::Record(21, format!("{before}{name}{after}")));
        lines.extend(mixed());
        let (text, truth) = assemble(&lines);
        assert!(truth
            .records
            .iter()
            .any(|&(id, start, end)| (id, end - start) == (21, length)));
        assert_eq!(
            in_one_go(text.as_bytes()),
            truth,
            "{length} bytes in one go"
        );
        let borders: Vec<_> = (PIECE..text.len()).step_by(PIECE).collect();
        assert_eq!(
            in_pieces(text.as_bytes(), &borders),
            truth,
            "{length} bytes in pieces"
        );
        // And with a border anywhere near its start and its end.
        let (_, start, end) = *truth
            .records
            .iter()
            .find(|r| r.0 == 21)
            .expect("the long record");
        for border in (start - 5..start + 30).chain(end - 30..end + 5) {
            assert_eq!(
                in_pieces(text.as_bytes(), &[border]),
                truth,
                "{length} bytes, border at {border}"
            );
        }
        check_index(&text, &truth);
    }
}
