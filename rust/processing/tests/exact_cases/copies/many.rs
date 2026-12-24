// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Many copies of one shape in one file, where what is done once for all of
//! them can be wrong for some.

use super::{draw, expected, scaled, source, Operator, MIRRORED, PLAIN, TURNED, TURNED_IN_SPACE};
use crate::support::{compare, on_threads, Site, StepModel, NEAR};

/// One file with one L and a copy of it for each of `copies`, all checked.
fn check(copies: &[(Operator, Site)]) {
    let mut model = StepModel::metres();
    let map = source(&mut model, 1.0);
    let ids: Vec<u32> = copies
        .iter()
        .map(|(operator, site)| {
            let frame = model.axis(site.at, site.z, site.x);
            let placement = model.placement(None, frame);
            draw(&mut model, map, placement, operator)
        })
        .collect();
    let result = on_threads(4, model.finish().as_bytes());
    let mut wrong = Vec::new();
    for (i, ((operator, site), id)) in copies.iter().zip(ids).enumerate() {
        let expected = expected(1.0, &[*operator]);
        let run = format!("copy {i}");
        wrong.extend(compare(&run, Some(&expected), &result, id, site));
    }
    let shown = wrong.len().min(20);
    assert!(
        wrong.is_empty(),
        "{} findings, the first {shown}:\n{}",
        wrong.len(),
        wrong[..shown].join("\n")
    );
}

/// Place `i` of a grid with 5 m between two places, 25 in a row.
fn place(i: usize) -> Site {
    let (column, row) = (i % 25, i / 25);
    Site {
        at: [5.0 * column as f64, 5.0 * row as f64, 0.5],
        ..NEAR
    }
}

#[test]
fn one_mirrored_among_nine_plain() {
    let copies: Vec<_> = (0..10)
        .map(|i| (if i == 6 { MIRRORED } else { PLAIN }, place(i)))
        .collect();
    check(&copies);
}

/// The first one, which others may be made from, is the mirrored one.
#[test]
fn a_mirrored_one_before_nine_plain() {
    let copies: Vec<_> = (0..10)
        .map(|i| (if i == 0 { MIRRORED } else { PLAIN }, place(i)))
        .collect();
    check(&copies);
}

/// 500 products, four ways to turn them and five sizes, 20 kinds in all.
#[test]
fn five_hundred() {
    let turns = [PLAIN, TURNED, MIRRORED, TURNED_IN_SPACE];
    let sizes = [
        [1.0; 3],
        [2.0; 3],
        [0.5; 3],
        [1.0, 1.0, 4.0],
        [0.01, 3.0, 0.2],
    ];
    let copies: Vec<_> = (0..500)
        .map(|i| (scaled(turns[i % 4], sizes[i % 5]), place(i)))
        .collect();
    check(&copies);
}

/// The first copy lies 40 km from the others: the rounding at its place must
/// not be taken over by them, nor theirs by it.
#[test]
fn near_and_far_in_one_file() {
    let far = Site {
        at: [32_000.0, 24_000.0, 400.0],
        ..NEAR
    };
    let mut copies = vec![(TURNED, far), (MIRRORED, far)];
    copies.extend((0..8).map(|i| (if i == 3 { MIRRORED } else { TURNED }, place(i))));
    check(&copies);
}
