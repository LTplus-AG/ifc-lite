// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: corners are joined only where the volume changes by less than 1 cm3.

use super::tests::{boxed, is_closed, Shape, SIZE};
use super::*;

#[test]
fn a_part_may_not_change_its_volume_14824() {
    let base = boxed(SIZE).part().origin;
    let kept = |a: &Shape, b: &Shape| is_as_large(&[a.part()], &[b.part()], &base);
    assert!(kept(&boxed(SIZE).split(1e-7), &boxed(SIZE)));
    let cube = |up: f32| boxed([0.1, 0.1, 0.1 + up]);
    assert!(kept(&cube(0.0), &cube(0.9e-5)) && !kept(&cube(0.0), &cube(1.1e-5)), "0.009 and 0.011 %");
    // 10 m2 that move by 0.095 and 0.119 um, far less than 0.01 %.
    let slab = |up: u32| boxed([2.5, f32::from_bits(0.8_f32.to_bits() + up), 4.0]);
    assert!(kept(&slab(0), &slab(1)) && !kept(&slab(0), &slab(2)), "0.6 and 1.2 cm3");
    // The volume stays, but what two ends of 0.27 m2 each pass over does not cancel out.
    let moved = |d: f32| kept(&boxed(SIZE), &boxed(SIZE).shifted(d));
    assert!(moved(1.8e-6) && !moved(1.9e-6), "0.97 and 1.03 cm3");
}

/// A box whose floor lies 10 um below its walls.
fn low_floor(size: f32) -> Shape {
    let mut shape = boxed([size; 3]);
    shape.positions[..18].chunks_exact_mut(3).for_each(|p| p[2] -= 1e-5);
    shape
}

/// Closing the gap lifts the floor. Just under 1 cm3 that is done, just over it the element
/// stays as it is, and it is the same if it stays open elsewhere.
#[test]
fn a_gap_is_closed_only_below_one_cubic_centimetre_14824() {
    for (size, joins) in [(0.31, true), (0.32, false)] {
        let whole = low_floor(size);
        let joined = whole.joined();
        assert_eq!(joined.is_some(), joins, "{size}");
        if let Some(positions) = joined {
            assert!(is_closed(&[Shape { positions, indices: whole.indices.clone() }.part()]));
        }
        let mut open = low_floor(size);
        open.indices.truncate(33);
        assert_eq!(open.joined().is_some(), joins, "{size}, a triangle is missing");
    }
}

/// In a small body less than 1 cm3 counts: 0.01 % of its volume. The floor of 50 mm sweeps
/// more than that. The volume of the open box, seen from a corner of that floor, hides it.
#[test]
fn what_the_faces_sweep_counts_not_where_it_is_seen_from_14824() {
    assert!(low_floor(0.1).joined().is_some() && low_floor(0.05).joined().is_none());
}

/// The nearest corners first: where the wide step would change too much, what the first one
/// closed stays closed, and nothing else moves.
#[test]
fn the_first_step_stays_when_the_second_goes_too_far_14824() {
    let mut shape = low_floor(0.5);
    let roof = 18 + 3;
    shape.positions[roof] += 5e-7;
    assert_eq!(shape.joined().expect("0.5 um, without the 2.5 cm3 of the floor"), low_floor(0.5).positions);
    assert!(low_floor(0.5).joined().is_none());
}

/// 300 m out a side can lie off by no less than 31 um. The area it may have is smaller then.
#[test]
fn far_out_the_same_volume_counts_14824() {
    for (size, joins) in [(0.18, true), (0.183, false)] {
        let whole = boxed([5.0, size, size]).shifted(300.0);
        let mut shape = boxed([5.0, size, size]).shifted(300.0);
        shape.positions[72..90].iter_mut().step_by(3).for_each(|x| *x = x.next_down());
        assert_eq!(shape.joined(), joins.then_some(whole.positions), "{size}");
    }
}

/// The volume of an open element, seen from its first corner, can change though no face
/// leaves its plane: a corner of a wall of 1 m2 is 10 um off along the wall.
/// Seen from 4 m that is more than 1 cm3.
#[test]
fn the_volume_of_an_open_element_counts_as_it_is_seen_14824() {
    for (from, joins) in [(0.25, true), (4.0, false)] {
        let wall = [[1.0, 0.0, from], [0.0, 1.0, from], [0.0, 0.0, from], [1.0, 1.0, from]];
        let mut positions = [[0.0; 3], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0], wall[2], wall[0], wall[1], wall[0], wall[3], wall[1]].concat();
        positions[19] -= 1e-5;
        let sheet = Shape { positions, indices: (0..9).collect() };
        assert_eq!(sheet.joined().is_some(), joins, "seen from {from} m");
    }
}
