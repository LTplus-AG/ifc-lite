// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::plan_check::MAX_TESTS;

/// Thin faces that all slant across the same ground, side by side.
fn fan(count: usize) -> Vec<[P2; 3]> {
    (0..count).map(|i| {
        let at = |i: usize| i as f64 * 0.01;
        [[at(i), 0.0], [40.0 + at(i), 30.0], [at(i + 1), 0.0]]
    }).collect()
}

fn holds(face: &[P2; 3], p: P2) -> bool {
    let side = cross_2d(face[0], face[1], face[2]).signum();
    (0..3).all(|k| side * cross_2d(face[k], face[(k + 1) % 3], p) >= 0.0)
}

/// Sections may leave ground out, but none that belongs to the face.
#[test]
fn a_face_is_found_from_every_place_on_it() {
    let faces = fan(400);
    let index = PlaceIndex::new(faces.len(), |i| faces[i].to_vec()).unwrap();
    assert!(index.face.len() > 4 * faces.len(), "{} boxes", index.face.len());
    let mut budget = ClipBudget::of(MAX_TESTS);
    for (i, face) in faces.iter().enumerate().step_by(7) {
        let over = index.over(face, &mut budget).unwrap();
        for step in 0..=50 {
            let p = mix(mix(face[0], face[2], 0.3), face[1], f64::from(step) / 50.0);
            assert!(holds(face, p) || step == 0 || step == 50);
            let found = index.near([p[0], p[1], p[0], p[1]], &mut budget).unwrap();
            assert!(found.binary_search(&i).is_ok(), "face {i} at {p:?}");
            // And the other way round, for every face that touches this one.
            for (j, other) in faces.iter().enumerate().filter(|(_, other)| holds(other, p)) {
                assert!(over.binary_search(&j).is_ok(), "{other:?} from {face:?}");
            }
        }
    }
}

/// #14219: a thousand large faces in the cells of one small area cost nothing, so
/// a request could look them up as often as it liked.
#[test]
fn every_entry_that_a_lookup_walks_is_paid_for() {
    let square = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
    let index = PlaceIndex::new(1000, |_| square.to_vec()).unwrap();
    let place = [5.0, 5.0, 5.0, 5.0];
    let mut budget = ClipBudget::of(10_000);
    assert_eq!(index.near(place, &mut budget).unwrap().len(), 1000);
    assert!(budget.left() <= 10_000 - 1000 / 4, "{} left", budget.left());
    let refused = |found: Result<Vec<usize>, String>| found.unwrap_err().contains("work budget exceeded");
    assert!(refused(index.near(place, &mut ClipBudget::of(100))));
    assert!(refused(index.over(&square, &mut ClipBudget::of(100))));
    assert!(refused(index.along([5.0, 5.0], [5.1, 5.1], 1e-6, &mut ClipBudget::of(100))));
}

/// #14219: the list of cells was written for nothing, and only their entries were
/// paid for, at four for one.
#[test]
fn a_lookup_along_a_line_pays_for_its_list_of_cells() {
    let index = PlaceIndex::new(10_000, |i| {
        let (x, y) = ((i % 100) as f64, (i / 100) as f64);
        vec![[x, y], [x + 1.0, y], [x, y + 1.0]]
    }).unwrap();
    let (a, b, aside) = ([0.5, 0.5], [99.5, 99.5], 0.25);
    let mut budget = ClipBudget::of(MAX_TESTS);
    index.along(a, b, aside, &mut budget).unwrap();
    // The cells beside the line, once each.
    let mut cells: Vec<usize> = (0..10_000)
        .map(|i| mix(a, b, f64::from(i) / 9_999.0))
        .flat_map(|p| index.bins.cells(wider([p[0], p[1], p[0], p[1]], aside)))
        .collect();
    cells.sort_unstable();
    cells.dedup();
    let walked: usize = cells.iter().map(|&cell| 1 + index.bins.at(cell).len()).sum();
    let used = MAX_TESTS - budget.left();
    assert!(used > walked.div_ceil(4) + cells.len() / 4, "{used} for {walked} entries in {} cells", cells.len());
}

/// Where cells are far narrower than the strip beside a line, every step of the line
/// has the same cells beside it. They cost one walk, not one for each step.
#[test]
fn a_strip_wider_than_the_cells_costs_one_walk() {
    let count = 10_000;
    let size = 1e-3;
    let index = PlaceIndex::new(count, |i| {
        let (x, y) = ((i % 100) as f64 * size / 100.0, (i / 100) as f64 * size / 100.0);
        vec![[x, y], [x + size / 100.0, y], [x, y + size / 100.0]]
    }).unwrap();
    let mut budget = ClipBudget::of(MAX_TESTS);
    let found = index.along([0.0, 0.0], [size, size], size / 4.0, &mut budget).unwrap();
    assert!(found.len() > count / 3);
    // Every cell and every entry once, four of them for one.
    let entries: usize = (0..index.bins.size * index.bins.size).map(|cell| 1 + index.bins.at(cell).len()).sum();
    assert!(MAX_TESTS - budget.left() <= entries / 2, "{} for {entries}", MAX_TESTS - budget.left());
}
