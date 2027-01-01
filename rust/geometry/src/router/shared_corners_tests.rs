// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: when an element is produced again, and when that result is taken.

use super::*;

struct Shape {
    positions: Vec<f32>,
    indices: Vec<u32>,
}

/// A box with three corners of its own per triangle, as a finished element has.
fn boxed(size: [f32; 3]) -> Shape {
    let c = |i: usize| [0, 1, 2].map(|k| if i >> k & 1 == 1 { size[k] } else { 0.0 });
    let quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    let positions: Vec<f32> = quads.iter().flat_map(|q| [q[0], q[1], q[2], q[0], q[2], q[3]]).flat_map(c).collect();
    let indices = (0..positions.len() as u32 / 3).collect();
    Shape { positions, indices }
}

impl Shape {
    fn part(&self) -> ElementPart<'_> {
        ElementPart { positions: &self.positions, indices: &self.indices, origin: [2_600_000.0, 0.0, 0.0] }
    }

    /// One triangle's own copy of a corner moves by `d` along x.
    fn split(mut self, d: f32) -> Self {
        self.positions[3] += d;
        self
    }
}

#[test]
fn only_a_gap_of_a_rounding_step_asks_for_a_second_try_14824() {
    let size = [1.0, 0.1, 2.7];
    assert!(!has_rounding_gaps(&[boxed(size).part()]));
    assert!(has_rounding_gaps(&[boxed(size).split(1e-7).part()]));
    assert!(!has_rounding_gaps(&[boxed(size).split(1e-3).part()]), "a gap of 1 mm is no rounding");
    assert!(!has_rounding_gaps(&[]));
    // 100 m out an f32 step is longer than 1 um.
    assert!(has_rounding_gaps(&[boxed([1.0, 100.0, 2.7]).split(8e-6).part()]));
}

/// A rounding step is found wherever it lies: no grid splits it.
#[test]
fn a_gap_is_found_at_any_place_14824() {
    for k in 0..400 {
        let x = 1.0 + k as f32 * 1.3e-7;
        let mut shape = boxed([x, 0.1, 2.7]);
        assert_eq!(shape.positions[6], x, "the third corner lies at the far end");
        shape.positions[6] = x.next_up();
        assert!(has_rounding_gaps(&[shape.part()]), "{x}");
    }
}

/// A face laid over itself once each way cancels out in the open edges. It still counts
/// against a second result, in the whole element and in each part.
#[test]
fn a_doubled_face_is_never_taken_14824() {
    let size = [1.0, 0.1, 2.7];
    let (open, good) = (boxed(size).split(1e-7), boxed(size));
    let mut doubled = boxed(size);
    doubled.indices.extend([0, 1, 2, 0, 2, 1]);
    assert!(closed(&[doubled.part()]));
    assert!(closes_gaps(&[open.part()], &[good.part()]));
    assert!(!closes_gaps(&[open.part()], &[doubled.part()]));
    assert!(!closes_gaps(&[open.part(), open.part()], &[good.part(), doubled.part()]));
}

#[test]
fn a_corner_that_is_no_number_is_never_taken_14824() {
    let size = [1.0, 0.1, 2.7];
    let (open, mut bad) = (boxed(size).split(1e-7), boxed(size));
    bad.positions[7] = f32::NAN;
    assert!(!closes_gaps(&[open.part()], &[bad.part()]));
    assert!(!lies_on(&bad.part(), &open.part(), &open.part().origin));
}

#[test]
fn a_part_that_closes_another_leaves_no_gap_14824() {
    let whole = boxed([1.0, 0.1, 2.7]);
    let (a, b) = whole.indices.split_at(12);
    let parts = [a, b].map(|indices| ElementPart { indices, ..whole.part() });
    assert!(!closed(&parts[..1]) && closed(&parts));
    assert!(!has_rounding_gaps(&parts));
}

#[test]
fn both_ways_to_find_an_open_edge_agree_14824() {
    let whole = boxed([1.0, 0.1, 2.7]);
    for skip in 0..12 {
        let mut open = whole.indices.clone();
        open.drain(3 * skip..3 * skip + 3);
        let part = ElementPart { indices: &open, ..whole.part() };
        assert!(!closed(&[part]));
        assert_eq!(Edges::of(&[part]).open.len(), 3);
    }
    let flipped: Vec<u32> = whole.indices.iter().rev().copied().collect();
    assert!(closed(&[ElementPart { indices: &flipped, ..whole.part() }]));
}

#[test]
fn a_second_result_is_taken_only_if_it_is_the_same_shape_with_fewer_gaps_14824() {
    let size = [1.0, 0.1, 2.7];
    let (open, good) = (boxed(size).split(1e-7), boxed(size));
    let better = |a: &Shape, b: &Shape| closes_gaps(&[a.part()], &[b.part()]);
    assert!(better(&open, &good));
    assert!(!better(&good, &open), "more open edges");
    assert!(!better(&good, &good) && !better(&open, &open), "no gain");
    assert!(!better(&open, &boxed([1.0, 0.1, 2.7003])), "0.3 mm longer");
    assert!(!better(&open, &boxed([1.0, 0.100_03, 2.7])), "0.03 % more volume");
    assert!(better(&open, &boxed([1.0, 0.1, 2.700_05])), "0.05 mm and 0.002 %");
    assert!(!better(&boxed([50.0, 1.0, 50.0]).split(1e-5), &boxed([50.0, 1.000_05, 50.0])), "over 100 cm3");
    assert!(!closes_gaps(&[open.part()], &[good.part(), good.part()]), "another number of parts");
}

#[test]
fn no_part_may_open_although_the_element_gains_14824() {
    let size = [1.0, 0.1, 2.7];
    let (mut worse, good, slightly) = (boxed(size), boxed(size), boxed(size).split(1e-7));
    // Three corners of their own: more open edges than `slightly` has.
    for i in [3, 12, 24] {
        worse.positions[i] += 1e-7;
    }
    let one = |s: &Shape| Edges::of(&[s.part()]).open.len();
    assert!(one(&worse) > one(&slightly));
    assert!(!closes_gaps(&[worse.part(), good.part()], &[good.part(), slightly.part()]));
}

#[test]
fn the_second_router_differs_only_in_shared_corners_14824() {
    let mut router = GeometryRouter::with_scale_and_rtc(0.001, (1.0, 2.0, 3.0));
    router.set_reference_openings(true);
    router.refuse_length_unit();
    let second = router.sharing_corners().expect("a plain router has a second one");
    assert!(second.shares_corners() && !router.shares_corners());
    assert_eq!(second.config(), router.config());
    assert!(second.reference_openings() && second.length_unit_refused());
    assert!(second.sharing_corners().is_none(), "there is no third try");
}
