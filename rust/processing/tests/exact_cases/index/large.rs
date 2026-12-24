// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Files above 8 MiB are scanned in chunks, one per thread. Here almost every
//! byte lies in a comment or a string that holds what looks like records, so
//! that wherever a chunk begins, it begins in the middle of a trap.

use super::{
    check, far_apart, records, renumbered, with_a_name, with_a_refused_record, with_a_stale_body,
    COMMENT, MEANT, WRITTEN,
};
use crate::openings::wall_with_window;
use crate::support::{on_threads, NEAR};
use ifc_lite_processing::ProcessingResult;
use ifc_lite_testkit::step_file;

const LARGE: usize = 9 * 1024 * 1024;

/// `records` with traps between them, `shift` bytes further back than with 0.
/// Also returns how many records the file has, those in the traps not counted.
pub fn padded(records: &[String], shift: usize) -> (String, usize) {
    let share = LARGE / records.len();
    let mut lines = vec![" ".repeat(shift)];
    let (mut next, mut count) = (900_000_000, records.len());
    for record in records {
        lines.push(record.clone());
        let mut size = 0;
        while size < share {
            // The string opens a comment that never ends, as seen from inside.
            let person =
                format!("#{next}=IFCPERSON('it''s; #7=IFCWALL(''a'',$); /* #8=',$,$,$,$,$,$,$);");
            let comment = "/* it's #7=IFCWALL('fake',$); #8=IFCSLAB( ; 'open */";
            size += person.len() + comment.len() + 2;
            lines.push(person);
            lines.push(comment.to_string());
            next += 1;
            count += 1;
        }
    }
    let text = step_file("IFC4", &lines);
    assert!(text.len() >= LARGE);
    (text, count)
}

fn check_padded(records: &[String], wall: u32, shift: usize) {
    let drawn = |result: &ProcessingResult| -> Vec<u32> {
        let mut ids: Vec<_> = result.meshes.iter().map(|m| m.express_id).collect();
        ids.sort();
        ids
    };
    // The wall, and its opening as a product of its own.
    let plain = drawn(&on_threads(1, step_file("IFC4", records).as_bytes()));
    assert!(plain.contains(&wall));
    let (text, count) = padded(records, shift);
    for threads in [1, 4, 0] {
        let result = on_threads(threads, text.as_bytes());
        let run = format!("{threads} threads, shifted by {shift}");
        let wrong = wall_with_window().compare(&run, &result, wall, &NEAR);
        assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
        assert_eq!(result.metadata.entity_count, count, "{run}: records");
        assert_eq!(drawn(&result), plain, "{run}: other products");
    }
}

/// A pair of traps is some 130 bytes long; eight shifts of 17 move the chunk
/// borders all the way through one.
#[test]
fn traps_on_every_chunk_border() {
    let (records, wall) = records();
    for step in 0..8 {
        check_padded(&records, wall, 17 * step);
    }
}

#[test]
fn ids_far_apart_in_reverse_order() {
    let (records, wall) = records();
    let new = far_apart(&records);
    let mut renamed: Vec<_> = records
        .iter()
        .map(|record| renumbered(record, &new))
        .collect();
    renamed.reverse();
    // The traps' own ids lie between the others and must stay different.
    let clash = (1..=records.len() as u32).any(|id| (900_000_000..901_000_000).contains(&new(id)));
    assert!(!clash, "an id falls among the traps' ids");
    check_padded(&renamed, new(wall), 0);
}

/// Few records in many bytes, their ids up to 4,294,967,295.
#[test]
fn few_records_with_ids_far_apart() {
    let (records, wall) = records();
    let new = far_apart(&records);
    let filler = COMMENT.repeat(LARGE / records.len() / COMMENT.len() + 1);
    let lines: Vec<_> = records
        .iter()
        .flat_map(|record| [renumbered(record, &new), filler.clone()])
        .collect();
    let text = step_file("IFC4", &lines);
    assert!(text.len() >= LARGE);
    for threads in [1, 4, 0] {
        check(&wall_with_window(), &text, new(wall), threads);
        let count = on_threads(threads, text.as_bytes()).metadata.entity_count;
        assert_eq!(count, records.len(), "{threads} threads");
    }
}

#[test]
fn a_refused_record_in_the_middle() {
    let (records, wall) = with_a_refused_record();
    let text = padded(&records, 0).0;
    for threads in [1, 4, 0] {
        check(&wall_with_window(), &text, wall, threads);
    }
}

/// The wall's name alone is 3 MiB long, longer than a chunk.
#[test]
fn a_record_longer_than_a_chunk() {
    let (records, wall) = with_a_name();
    let times = 3 * 1024 * 1024 / WRITTEN.len();
    let long: Vec<_> = records
        .iter()
        .map(|record| record.replace(WRITTEN, &WRITTEN.repeat(times)))
        .collect();
    let text = padded(&long, 0).0;
    let name = MEANT.repeat(times);
    for threads in [1, 4, 0] {
        check(&wall_with_window(), &text, wall, threads);
        let result = on_threads(threads, text.as_bytes());
        let mesh = result
            .meshes
            .iter()
            .find(|m| m.express_id == wall)
            .expect("the wall's mesh");
        // Not `assert_eq`, which would print both.
        let same = mesh.name.as_deref() == Some(name.as_str());
        assert!(same, "{threads} threads: another name");
    }
}

#[test]
fn windows_line_ends() {
    let (records, wall) = records();
    let text = padded(&records, 0).0.replace('\n', "\r\n");
    for threads in [1, 4, 0] {
        check(&wall_with_window(), &text, wall, threads);
    }
}

/// The stale record is in the first chunk and the one that counts in the last.
#[test]
fn the_last_of_two_records_with_one_id_counts() {
    let (records, wall) = with_a_stale_body();
    let text = padded(&records, 0).0;
    for threads in [1, 4, 0] {
        check(&wall_with_window(), &text, wall, threads);
    }
}

#[test]
fn a_name_with_semicolons_quotes_and_a_comment_mark() {
    let (records, wall) = with_a_name();
    let text = padded(&records, 0).0;
    for threads in [1, 4, 0] {
        let result = on_threads(threads, text.as_bytes());
        let mesh = result
            .meshes
            .iter()
            .find(|m| m.express_id == wall)
            .expect("the wall's mesh");
        assert_eq!(mesh.name.as_deref(), Some(MEANT), "{threads} threads");
    }
}

/// Cut off inside the last trap, a string: only that one record is lost.
#[test]
fn a_file_cut_off_in_a_string() {
    let (records, wall) = records();
    let (text, count) = padded(&records, 0);
    let end = text.rfind("IFCPERSON('it''s").expect("a trap") + 30;
    for threads in [1, 4, 0] {
        check(&wall_with_window(), &text[..end], wall, threads);
        let result = on_threads(threads, &text.as_bytes()[..end]);
        assert_eq!(result.metadata.entity_count, count - 1, "{threads} threads");
    }
}
