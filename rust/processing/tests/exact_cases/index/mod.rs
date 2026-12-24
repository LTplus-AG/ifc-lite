// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The same wall with a window, written down in every way ISO 10303-21
//! allows, and in two ways it does not. How a file is written must not change
//! what is in it, so the expected values are those of the plain wall.

mod borders;
mod large;

pub use large::padded;

use crate::openings::{wall_with_window, whole_wall};
use crate::support::{on_threads, Case, NEAR};
use ifc_lite_testkit::step_file;

/// The records of the plain file, and the wall's id.
fn records() -> (Vec<String>, u32) {
    let (model, wall) = wall_with_window().model(&NEAR);
    (model.records(), wall)
}

/// `text` with every `#id` replaced. The plain file has no `#` in a string.
fn renumbered(text: &str, new: impl Fn(u32) -> u32) -> String {
    let mut parts = text.split('#');
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let digits = part.bytes().take_while(u8::is_ascii_digit).count();
        let id = part[..digits].parse().expect("an id after #");
        out += &format!("#{}{}", new(id), &part[digits..]);
    }
    out
}

/// Fails unless product `id` of `text` is what `case` expects.
fn check(case: &Case, text: &str, id: u32, threads: usize) {
    let result = on_threads(threads, text.as_bytes());
    let wrong = case.compare(&format!("{threads} threads"), &result, id, &NEAR);
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

fn check_window(records: &[String], wall: u32) {
    check(&wall_with_window(), &step_file("IFC4", records), wall, 4);
}

#[test]
fn records_in_reverse_order() {
    let (mut records, wall) = records();
    records.reverse();
    check_window(&records, wall);
}

/// New ids spread evenly over all that fit 32 bits: the first record gets the
/// highest, 4,294,967,295, and the last a low one.
fn far_apart(records: &[String]) -> impl Fn(u32) -> u32 {
    let step = u32::MAX / records.len() as u32;
    move |id| u32::MAX - (id - 1) * step
}

#[test]
fn ids_far_apart() {
    let (records, wall) = records();
    let new = far_apart(&records);
    let renamed: Vec<_> = records
        .iter()
        .map(|record| renumbered(record, &new))
        .collect();
    check_window(&renamed, new(wall));
}

#[test]
fn ids_far_apart_and_records_out_of_order() {
    let (records, wall) = records();
    let new = far_apart(&records);
    let mut renamed: Vec<_> = records
        .iter()
        .map(|record| renumbered(record, &new))
        .collect();
    // Every third record first, then the ones between.
    renamed.sort_by_key(|record| record.len() % 3);
    check_window(&renamed, new(wall));
}

/// The position of the wall's body, the first extrusion of the file.
fn body_at(records: &[String]) -> usize {
    records
        .iter()
        .position(|r| r.contains("IFCEXTRUDEDAREASOLID"))
        .expect("a body")
}

/// `body` made 99 m high instead of 3.
fn stale(body: &str) -> String {
    let stale = body.replace(",3.0);", ",99.0);");
    assert_ne!(stale, body, "the wall is not 3 m high");
    stale
}

/// The plain file, but a second record with the id of the wall's body stands
/// at its start, 99 m high. Not allowed by the standard; this project takes
/// the last one (#7682). The real one moves to the end of the file.
fn with_a_stale_body() -> (Vec<String>, u32) {
    let (mut records, wall) = records();
    let body = records.remove(body_at(&records));
    records.insert(0, stale(&body));
    records.push(body);
    (records, wall)
}

#[test]
fn the_last_of_two_records_with_one_id_counts() {
    let (records, wall) = with_a_stale_body();
    check_window(&records, wall);
}

/// The plain file with a refused record in its middle. Its id is 2^32 above
/// that of the wall's body, so cut down to 32 bits it would replace the body.
fn with_a_refused_record() -> (Vec<String>, u32) {
    let (mut records, wall) = records();
    let at = body_at(&records);
    let id = at as u64 + 1;
    let body = stale(&records[at]);
    let refused = body.replacen(&format!("#{id}="), &format!("#{}=", (1u64 << 32) + id), 1);
    assert_ne!(refused, body, "the body's id is not {id}");
    records.insert(at + 1, refused);
    (records, wall)
}

#[test]
fn a_refused_record_in_the_middle() {
    let (records, wall) = with_a_refused_record();
    check_window(&records, wall);
}

#[test]
fn windows_line_ends() {
    let (records, wall) = records();
    let text = step_file("IFC4", &records).replace('\n', "\r\n");
    check(&wall_with_window(), &text, wall, 4);
}

#[test]
fn no_line_ends() {
    let (records, wall) = records();
    let text = step_file("IFC4", &records).replace('\n', "");
    check(&wall_with_window(), &text, wall, 4);
}

#[test]
fn records_spread_over_many_lines() {
    let (records, wall) = records();
    let spread: Vec<_> = records
        .iter()
        .map(|r| {
            r.replacen('=', " =\r\n\t", 1)
                .replace('(', " (\r\n ")
                .replace(',', " ,\r\n\t")
        })
        .collect();
    check_window(&spread, wall);
}

/// A comment that looks like a record, a string and an end all at once.
const COMMENT: &str = "/* it's not #7=IFCWALL('x'); */";

#[test]
fn comments_around_the_equals_sign() {
    let (records, wall) = records();
    let commented: Vec<_> = records
        .iter()
        .map(|r| r.replacen('=', &format!("{COMMENT}={COMMENT}"), 1))
        .collect();
    check_window(&commented, wall);
}

#[test]
fn comments_between_the_attributes() {
    let (records, wall) = records();
    let commented: Vec<_> = records
        .iter()
        .map(|r| r.replace(',', &format!("{COMMENT},{COMMENT}")))
        .collect();
    check_window(&commented, wall);
}

/// The name of the wall, as written and as meant.
const WRITTEN: &str = "a;b ''c'' /* #1=IFCWALL( ); #2=";
const MEANT: &str = "a;b 'c' /* #1=IFCWALL( ); #2=";

/// The plain file, its wall named [`WRITTEN`].
fn with_a_name() -> (Vec<String>, u32) {
    let (mut records, wall) = records();
    let record = records
        .iter_mut()
        .find(|r| r.contains("=IFCWALL("))
        .expect("a wall");
    *record = record.replacen("',$,$,", &format!("',$,'{WRITTEN}',"), 1);
    (records, wall)
}

#[test]
fn a_name_with_semicolons_quotes_and_a_comment_mark() {
    let (records, wall) = with_a_name();
    let text = step_file("IFC4", &records);
    check(&wall_with_window(), &text, wall, 4);
    let result = on_threads(4, text.as_bytes());
    let mesh = result
        .meshes
        .iter()
        .find(|m| m.express_id == wall)
        .expect("the wall's mesh");
    assert_eq!(mesh.name.as_deref(), Some(MEANT));
}

/// A file cut off anywhere in its last record, which is the relation that
/// cuts the window: the wall is complete and has no window. Only with the
/// final `;` it has one.
#[test]
fn a_file_cut_off_in_its_last_record() {
    let (records, wall) = records();
    let last = records.last().expect("records").clone();
    assert!(
        last.contains("IFCRELVOIDSELEMENT"),
        "the plain file ends with {last}"
    );
    let text = step_file("IFC4", &records);
    let start = text.rfind(&last).expect("the last record");
    for end in start..start + last.len() {
        check(&whole_wall(), &text[..end], wall, 4);
    }
    check(&wall_with_window(), &text[..start + last.len()], wall, 4);
}
