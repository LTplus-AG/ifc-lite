// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: which corners become one, and when that result counts.

use super::*;

struct Shape {
    positions: Vec<f32>,
    indices: Vec<u32>,
}

const SIZE: [f32; 3] = [1.0, 0.1, 2.7];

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

    fn joined(&self) -> Option<JoinedPart> {
        join_rounding_gaps(&[self.part()]).map(|mut parts| parts.remove(0))
    }
}

/// The copy goes back to where the other triangles have the corner, bit for bit.
#[test]
fn a_corner_stored_twice_goes_where_most_triangles_have_it_14824() {
    let whole = boxed(SIZE);
    for apart in [1e-7, -1e-7, 1e-6, 1e-5] {
        let (positions, indices) = boxed(SIZE).split(apart).joined().expect("the gap closes");
        assert_eq!((positions, indices), (whole.positions.clone(), whole.indices.clone()), "{apart}");
    }
    // 100 m out an f32 step is longer than 1 um.
    let far = [1.0, 100.0, 2.7];
    assert_eq!(boxed(far).split(8e-6).joined().expect("the gap closes").0, boxed(far).positions);
}

/// A whole step of the kernel's grid is two corners, in every direction along an axis.
#[test]
fn corners_a_grid_step_apart_stay_two_14824() {
    let step = crate::kernel::mesh_bridge::SNAP_GRID as f32;
    for axis in 0..3 {
        for d in [step, -step] {
            let mut shape = boxed([0.5, 0.25, 0.5]);
            shape.positions[3 + axis] += d;
            assert!(shape.joined().is_none(), "axis {axis}, {d}");
        }
    }
    assert!(boxed(SIZE).split(1e-3).joined().is_none(), "a gap of 1 mm is no rounding");
}

/// The thinnest sheet the grid can hold is closed and keeps its two sides; so does one
/// with a hole in it, whose open edges lie a step apart.
#[test]
fn the_sides_of_a_thin_sheet_never_meet_14824() {
    let step = crate::kernel::mesh_bridge::SNAP_GRID as f32;
    assert!(boxed([1.0, step, 2.0]).joined().is_none());
    let mut holed = boxed([1.0, step, 2.0]);
    holed.indices.drain(18..30);
    assert!(!closed(&[holed.part()]));
    assert!(holed.joined().is_none());
}

impl Shape {
    fn shifted(mut self, x: f32) -> Self {
        self.positions.iter_mut().step_by(3).for_each(|p| *p += x);
        self
    }
}

/// Two bodies with a joint of 0, 1 or 5 um between them, as two parts or in one: closed
/// bodies have no open edge to join, and a hole elsewhere in both changes nothing at the
/// joint. So layers and materials that meet keep their own faces.
#[test]
fn two_bodies_with_a_narrow_joint_stay_two_14824() {
    for joint in [0.0, 1e-6, 5e-6] {
        let (a, mut b) = (boxed(SIZE), boxed(SIZE).shifted(1.0 + joint));
        assert!(join_rounding_gaps(&[a.part(), b.part()]).is_none(), "{joint}");
        // One triangle of the bottom is missing in each.
        let mut a = a;
        a.indices.drain(0..3);
        b.indices.drain(0..3);
        assert!(join_rounding_gaps(&[a.part(), b.part()]).is_none(), "{joint}, open");
        let mut one = Shape { positions: a.positions.clone(), indices: a.indices.clone() };
        one.positions.extend(&b.positions);
        one.indices.extend(b.indices.iter().map(|i| i + 36));
        assert!(one.joined().is_none(), "{joint}, one part");
    }
}

/// Of two positions used equally often, the first in the order of the triangles stays.
/// That order is part of the mesh, so neither threads nor hash tables decide.
#[test]
fn a_tie_goes_to_the_first_corner_14824() {
    let corners = vec![[1.0, 0.0, 0.0], [1.0 + 1e-7, 0.0, 0.0], [5.0, 0.0, 0.0]];
    for (uses, kept) in [(vec![2, 2, 2], 0), (vec![2, 3, 2], 1)] {
        let edges = Edges { corners: corners.clone(), uses, open: vec![(0, 2), (1, 2)], doubled: 0 };
        let to = edges.targets(1e-6);
        assert_eq!(to.len(), 1);
        assert_eq!(to[&key(corners[1 - kept])], corners[kept]);
    }
}

#[test]
fn a_closed_element_keeps_its_bits_14824() {
    assert!(boxed(SIZE).joined().is_none());
    assert!(join_rounding_gaps(&[]).is_none());
}

/// A rounding step is found wherever it lies: no grid splits it.
#[test]
fn a_gap_is_found_at_any_place_14824() {
    for k in 0..400 {
        let x = 1.0 + k as f32 * 1.3e-7;
        let mut shape = boxed([x, 0.1, 2.7]);
        assert_eq!(shape.positions[6], x, "the third corner lies at the far end");
        shape.positions[6] = x.next_up();
        assert_eq!(shape.joined().expect("the gap closes").0, boxed([x, 0.1, 2.7]).positions, "{x}");
    }
}

/// A needle between the two copies of a corner has no width left, and goes.
#[test]
fn a_triangle_that_collapses_is_dropped_14824() {
    let mut shape = boxed(SIZE).split(1e-7);
    let corner = |s: &Shape, i: usize| [s.positions[3 * i], s.positions[3 * i + 1], s.positions[3 * i + 2]];
    let needle = [corner(&shape, 1), corner(&boxed(SIZE), 1), corner(&shape, 2)];
    shape.positions.extend(needle.iter().flatten());
    shape.indices.extend([36, 37, 38]);
    let (_, indices) = shape.joined().expect("the gap closes");
    assert_eq!(indices, boxed(SIZE).indices);
}

/// A part whose neighbour has the other copy: both end on one position, each in numbers
/// from its own origin.
#[test]
fn two_parts_meet_at_one_position_14824() {
    let whole = boxed(SIZE);
    let (a, b) = whole.indices.split_at(12);
    let split = boxed(SIZE).split(1e-7);
    let parts = [ElementPart { indices: a, ..split.part() }, ElementPart { indices: b, ..whole.part() }];
    assert!(!closed(&parts));
    let joined = join_rounding_gaps(&parts).expect("the gap closes");
    assert!(closed(&view(Some(&joined), &parts)));
    assert!(!closed(&[view(Some(&joined), &parts)[0]]), "one part alone is half a box");
}

#[test]
fn a_corner_that_is_no_number_stays_14824() {
    let mut shape = boxed(SIZE).split(1e-7);
    shape.positions[7] = f32::NAN;
    assert!(shape.joined().is_none_or(|(positions, _)| positions[7].is_nan()));
}

/// A face laid over itself once each way cancels out in the open edges. It still counts
/// against a result, in the whole element and in each part.
#[test]
fn a_doubled_face_is_no_gain_14824() {
    let (open, good, mut doubled) = (boxed(SIZE).split(1e-7), boxed(SIZE), boxed(SIZE));
    doubled.indices.extend([0, 1, 2, 0, 2, 1]);
    assert!(closed(&[doubled.part()]));
    let edges = |s: &Shape| Edges::of(&[s.part()]);
    assert!(edges(&good).better_than(&edges(&open)));
    assert!(!edges(&doubled).better_than(&edges(&open)));
    assert!(!is_kept(&open.part(), &doubled.part(), &open.part().origin));
}

#[test]
fn a_part_may_not_open_or_change_its_volume_14824() {
    let base = boxed(SIZE).part().origin;
    let kept = |a: &Shape, b: &Shape| is_kept(&a.part(), &b.part(), &base);
    let (open, good) = (boxed(SIZE).split(1e-7), boxed(SIZE));
    assert!(kept(&open, &good) && kept(&good, &good));
    assert!(!kept(&good, &open), "more open edges");
    assert!(!kept(&good, &boxed([1.0, 0.100_03, 2.7])), "0.03 % more volume");
    assert!(!kept(&boxed([50.0, 1.0, 50.0]), &boxed([50.0, 1.000_05, 50.0])), "over 100 cm3");
}

/// A row of corners each within reach of the next does not pull in the far end.
#[test]
fn no_corner_goes_farther_than_twice_the_reach_14824() {
    let corners: Vec<[f64; 3]> = (0..9).map(|k| [f64::from(k) * 0.9e-6, 0.0, 0.0]).collect();
    let open = (0..8).map(|k| (k, k + 1)).collect();
    let edges = Edges { corners: corners.clone(), uses: vec![1; 9], open, doubled: 0 };
    let to = edges.targets(1e-6);
    assert!(!to.is_empty());
    for (from, target) in &to {
        let from = from.map(f64::from_bits);
        assert!((from[0] - target[0]).abs() <= 2e-6, "{from:?}");
    }
}

#[test]
fn both_ways_to_find_an_open_edge_agree_14824() {
    let whole = boxed(SIZE);
    for skip in 0..12 {
        let mut open = whole.indices.clone();
        open.drain(3 * skip..3 * skip + 3);
        let part = ElementPart { indices: &open, ..whole.part() };
        assert!(!closed(&[part]));
        assert_eq!(Edges::of(&[part]).open.len(), 3);
        assert!(join_rounding_gaps(&[part]).is_none(), "a missing triangle is no rounding");
    }
    let flipped: Vec<u32> = whole.indices.iter().rev().copied().collect();
    assert!(closed(&[ElementPart { indices: &flipped, ..whole.part() }]));
}
