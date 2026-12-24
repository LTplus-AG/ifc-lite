// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a file may make the reader read (#14579). Which curves are drawn, and
//! how, is tested in `rust/processing/tests/issue_14579_curved_grid_axes.rs`.

use super::*;

const ROWS: usize = 1000;

/// #1 lists [`ROWS`] points and runs through them, #4 as well with `last` as its
/// final index, #3 is a straight axis and #7 shares the point list of #1.
fn file(last: usize) -> String {
    let rows: Vec<String> = (0..ROWS).map(|i| format!("({i}.,0.)")).collect();
    let run = |last: usize| {
        let mut run: Vec<String> = (1..ROWS).map(|i| i.to_string()).collect();
        run.push(last.to_string());
        run.join(",")
    };
    format!(
        "#1=IFCINDEXEDPOLYCURVE(#2,(IFCLINEINDEX(({}))),.F.);\n#2=IFCCARTESIANPOINTLIST2D(({}));\n\
         #3=IFCPOLYLINE((#5,#6));\n#4=IFCINDEXEDPOLYCURVE(#2,(IFCLINEINDEX(({}))),.F.);\n\
         #5=IFCCARTESIANPOINT((0.,0.));\n#6=IFCCARTESIANPOINT((1.,0.));\n\
         #7=IFCINDEXEDPOLYCURVE(#2,$,.F.);\n",
        run(ROWS),
        rows.join(","),
        run(last)
    )
}

#[test]
fn a_curve_refused_at_its_last_index_was_paid_for_and_is_not_read_again_14579() {
    let content = file(ROWS + 1);
    let mut decoder = EntityDecoder::new(&content);
    let mut reader = GridAxisReader::default();
    assert!(reader.points(4, &mut decoder).is_none());
    assert_eq!(reader.points_left, MAX_GRID_POINTS - ROWS);
    // Every further axis on the same curve costs a lookup.
    for _ in 0..3 {
        assert!(reader.points(4, &mut decoder).is_none());
    }
    assert_eq!(reader.points_left, MAX_GRID_POINTS - ROWS);
    assert_eq!(reader.points(7, &mut decoder).map(|p| p.len()), Some(ROWS));
}

#[test]
fn an_index_run_no_longer_than_its_point_list_costs_nothing_more_14579() {
    let content = file(ROWS);
    let mut decoder = EntityDecoder::new(&content);
    let mut reader = GridAxisReader::default();
    assert_eq!(reader.points(1, &mut decoder).map(|p| p.len()), Some(ROWS));
    // Read once, drawn once.
    assert_eq!(reader.points_left, MAX_GRID_POINTS - 2 * ROWS);
}

#[test]
fn a_reader_without_budget_decodes_nothing_14579() {
    let content = file(ROWS);
    let mut decoder = EntityDecoder::new(&content);
    let mut reader = GridAxisReader {
        points_left: ROWS / 2,
        ..Default::default()
    };
    assert!(reader.points(1, &mut decoder).is_none());
    assert_eq!(reader.points_left, 0);
    // #3 would fit any budget. It is not even looked at, so not remembered.
    assert!(reader.points(3, &mut decoder).is_none());
    assert!(!reader.refused.contains(&3));
    reader.points_left = MAX_GRID_POINTS;
    assert_eq!(reader.points(3, &mut decoder).map(|p| p.len()), Some(2));
}

#[test]
fn a_record_that_does_not_decode_is_tried_once_14579() {
    let content = "#1=IFCINDEXEDPOLYCURVE(#9,$,.F.);\n#2=IFCINDEXEDPOLYCURVE(#9,$,.T.);\n";
    let mut decoder = EntityDecoder::new(content);
    let mut reader = GridAxisReader::default();
    for curve in [1, 2, 1, 2] {
        assert!(reader.points(curve, &mut decoder).is_none());
    }
    assert_eq!(reader.points_left, MAX_GRID_POINTS - 2);
    assert!(reader.refused.contains(&9));
}
