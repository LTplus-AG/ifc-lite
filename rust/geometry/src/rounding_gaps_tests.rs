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

    fn joined(&self) -> Option<Vec<f32>> {
        join_rounding_gaps(&[self.part()]).map(|mut parts| parts.remove(0))
    }
}

fn is_closed(parts: &[ElementPart]) -> bool {
    closed(&balance(parts).expect("no index is wrong"))
}

/// How many edges are open, and how many are used twice the same way.
fn counted(parts: &[ElementPart]) -> [i32; 2] {
    let base = parts[0].origin;
    let hash = |p: [f64; 3]| mixed(p.map(f64::to_bits));
    let edges: Vec<_> = (parts.iter().flat_map(|p| p.triangles(&base)).map(|t| t.map(hash)))
        .flat_map(|[a, b, c]| [(0, a, b), (0, b, c), (0, c, a)])
        .collect();
    let mut sum = [[0; 2]];
    tally(edges.into_iter(), 1, &mut sum);
    sum[0]
}

/// Corners that are all close to each other, with how many triangles use each, and the
/// edges that run between them.
fn gaps(corners: &[([f64; 3], u32)], edges: &[[u32; 2]]) -> Gaps {
    let end = |c: u32| (mixed([u64::from(c), 0, 0]), c);
    Gaps {
        stored: vec![],
        corners: corners.to_vec(),
        pairs: (0..corners.len() as u32).flat_map(|a| (0..a).map(move |b| (a, b))).collect(),
        edges: edges.iter().map(|&[a, b]| (0, [end(a), end(b)])).collect(),
    }
}

/// The copy goes back to where the other triangles have the corner, bit for bit.
#[test]
fn a_corner_stored_twice_goes_where_most_triangles_have_it_14824() {
    let whole = boxed(SIZE);
    for apart in [1e-7, -1e-7, 1e-6, 1e-5] {
        assert_eq!(boxed(SIZE).split(apart).joined().expect("the gap closes"), whole.positions, "{apart}");
    }
    // 100 m out an f32 step is longer than 1 um.
    let far = [1.0, 100.0, 2.7];
    assert_eq!(boxed(far).split(8e-6).joined().expect("the gap closes"), boxed(far).positions);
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
    assert!(!is_closed(&[holed.part()]));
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

/// Two layers with a real gap of 0.3 mm between them, stored near their origin and far out,
/// where the reach is at its longest: also when both are open towards each other. They are
/// 50 m long, so the change in volume alone would not stop it.
#[test]
fn two_layers_with_a_real_gap_stay_two_at_any_distance_14824() {
    for out in [0.0, 50.0, 200.0, 900.0] {
        for hollow in [false, true] {
            let layer = |x| boxed([50.0, 0.1, 0.1]).shifted(x);
            let (mut a, mut b) = (layer(out), layer(out + 50.0003));
            if hollow {
                a.indices.drain(30..36);
                b.indices.drain(24..30);
            }
            assert!(join_rounding_gaps(&[a.part(), b.part()]).is_none(), "{out} m, {hollow}");
            a.indices.extend(b.indices.iter().map(|i| i + 36));
            a.positions.extend(&b.positions);
            assert_eq!(is_closed(&[a.part()]), !hollow);
            assert!(a.joined().is_none(), "{out} m, {hollow}, one part");
        }
    }
}

/// Of two positions used equally often, the first in the order of the triangles stays.
/// That order is part of the mesh, so neither threads nor hash tables decide.
#[test]
fn a_tie_goes_to_the_first_corner_14824() {
    let [a, b] = [[1.0, 0.0, 0.0], [1.0 + 1e-7, 0.0, 0.0]];
    for (uses, to) in [([2, 2], [None, Some(a)]), ([2, 3], [Some(b), None])] {
        assert_eq!(gaps(&[(a, uses[0]), (b, uses[1])], &[]).targets(1e-6), to);
    }
    assert_eq!(gaps(&[(a, 2), (b, 2)], &[[0, 1]]).targets(1e-6), [None, None], "two ends of one edge");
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
        assert_eq!(shape.joined().expect("the gap closes"), boxed([x, 0.1, 2.7]).positions, "{x}");
    }
}

/// The same along every axis and both ways, 56 um being the width of a cell: whichever of
/// the two corners is looked at first, it finds the other behind the border.
#[test]
fn a_gap_across_the_border_of_a_cell_is_found_14824() {
    for (k, axis) in (0..60).flat_map(|k| [(k, 0), (k, 1), (k, 2)]) {
        let mut size = [0.5, 0.25, 0.5];
        size[axis] += k as f32 * 1e-6;
        let whole = boxed(size);
        let far = (0..36).find(|i| whole.positions[3 * i + axis] == size[axis]).expect("a corner at the far end");
        for d in [1.2e-5, -1.2e-5] {
            let mut shape = boxed(size);
            shape.positions[3 * far + axis] += d;
            assert_eq!(shape.joined().expect("the gap closes"), whole.positions, "{axis} {k} {d}");
        }
    }
}

/// The ends of one edge stay two, however short it is: the rim of a small disc has edges
/// shorter than the kernel's grid, and its triangles are real (#14344).
#[test]
fn a_short_edge_is_no_gap_14824() {
    for radius in [5e-4_f32, 5e-5, 2e-5] {
        let rim = |k: usize| {
            let angle = std::f32::consts::TAU * (k % 256) as f32 / 256.0;
            [radius * angle.cos(), radius * angle.sin(), 0.0]
        };
        let positions = (0..256).flat_map(|k| [[0.0; 3], rim(k), rim(k + 1)]).flatten().collect();
        assert!(Shape { positions, indices: (0..768).collect() }.joined().is_none(), "{radius}");
    }
}

/// Two sheets that face each other a few um apart, each a part of its own, enclose nothing
/// alone. They do together, and stay apart.
#[test]
fn two_sheets_of_two_parts_stay_apart_14824() {
    for apart in [5e-7_f32, 5e-6, 1.2e-5] {
        let sheet = |z: f32, order: [u32; 6]| Shape {
            positions: [[0.0, 0.0, z], [1.0, 0.0, z], [1.0, 1.0, z], [0.0, 1.0, z]].concat(),
            indices: order.to_vec(),
        };
        let (front, back) = (sheet(apart, [0, 1, 2, 0, 2, 3]), sheet(0.0, [0, 2, 1, 0, 3, 2]));
        assert!(join_rounding_gaps(&[front.part(), back.part()]).is_none(), "{apart}");
    }
}

/// A part whose neighbour has the other copy: both end on one position, each in numbers
/// from its own origin.
#[test]
fn two_parts_meet_at_one_position_14824() {
    let whole = boxed(SIZE);
    let (a, b) = whole.indices.split_at(12);
    let split = boxed(SIZE).split(1e-7);
    let parts = [ElementPart { indices: a, ..split.part() }, ElementPart { indices: b, ..whole.part() }];
    assert!(!is_closed(&parts));
    let joined = join_rounding_gaps(&parts).expect("the gap closes");
    assert!(is_closed(&view(Some(&joined), &parts)));
    assert!(!is_closed(&[view(Some(&joined), &parts)[0]]), "one part alone is half a box");
}

#[test]
fn a_corner_that_is_no_number_stays_14824() {
    let mut shape = boxed(SIZE).split(1e-7);
    shape.positions[7] = f32::NAN;
    assert!(shape.joined().is_none_or(|positions| positions[7].is_nan()));
}

/// An endless coordinate must not make every distance a short one.
#[test]
fn an_endless_corner_pulls_nothing_in_14824() {
    let mut shape = boxed(SIZE).split(1e-3);
    shape.positions[7] = f32::INFINITY;
    assert!(shape.joined().is_none());
}

/// Five kilometres out an `f32` step is half a millimetre: too coarse to tell a gap by.
#[test]
fn far_out_a_step_is_no_gap_14824() {
    let far = [1.0, 5000.0, 2.7];
    let mut shape = boxed(far);
    shape.positions[7] = shape.positions[7].next_up();
    assert!(!is_closed(&[shape.part()]));
    assert!(shape.joined().is_none());
}

/// The wide step starts where the first one ended, but is judged by where the corner was.
#[test]
fn a_part_may_not_drift_in_two_steps_14824() {
    let base = boxed(SIZE).part().origin;
    let kept = |d: f32| is_near(&boxed(SIZE).part(), &boxed([1.0 + d, 0.1, 2.7]).part(), &base, 1e-5);
    assert!(kept(1.9e-5) && !kept(2.1e-5));
}

/// A face laid over itself once each way cancels out in the open edges. It still counts
/// against a result.
#[test]
fn a_doubled_face_is_no_gain_14824() {
    let mut doubled = boxed(SIZE);
    doubled.indices.extend([0, 1, 2, 0, 2, 1]);
    assert!(is_closed(&[doubled.part()]));
    assert_eq!(counted(&[doubled.part()]), [0, 3]);

    // Two more sheets on that face, each with a corner of its own: joined, all edges would
    // be closed, but those of the sheets would lie on those of the box.
    let mut sheets = boxed(SIZE).split(1e-7);
    assert!(sheets.joined().is_some());
    for (x, [a, b, c]) in [(2e-7, [0, 1, 2]), (3e-7, [0, 2, 1])] {
        let first = sheets.positions.len() as u32 / 3;
        sheets.positions.extend_from_within(..9);
        let corner = sheets.positions.len() - 6;
        sheets.positions[corner] = x;
        sheets.indices.extend([a, b, c].map(|i| first + i));
    }
    assert_eq!(counted(&[sheets.part()]), [8, 1]);
    assert!(sheets.joined().is_none());
}

/// Each part is judged by how it came: what an earlier step gained or lost there counts.
#[test]
fn no_part_may_end_up_more_open_14824() {
    let shape = boxed(SIZE).split(1e-7);
    let parts = [shape.part()];
    let gaps = Gaps::of(&parts, balance(&parts).expect("no index is wrong")).expect("a gap");
    for (before, after) in [([0, 0], Some([-4, 0])), ([4, 0], Some([0, 0])), ([5, 0], None), ([0, 1], None)] {
        assert_eq!(gaps.joined(&parts, 1e-6, &[before]).map(|(_, change)| change), after.map(|n| vec![n]), "{before:?}");
    }
}

#[test]
fn a_part_may_not_change_its_volume_14824() {
    let base = boxed(SIZE).part().origin;
    let kept = |a: &Shape, b: &Shape| is_as_large(&[a.part()], &[b.part()], &base);
    assert!(kept(&boxed(SIZE).split(1e-7), &boxed(SIZE)));
    assert!(!kept(&boxed(SIZE), &boxed([1.0, 0.100_03, 2.7])), "0.03 % more volume");
    assert!(!kept(&boxed([50.0, 1.0, 50.0]), &boxed([50.0, 1.000_05, 50.0])), "over 100 cm3");
}

/// A row of corners each within reach of the next does not pull in the far end.
#[test]
fn no_corner_goes_farther_than_twice_the_reach_14824() {
    let corners: Vec<_> = (0..9).map(|k| ([f64::from(k) * 0.9e-6, 0.0, 0.0], 1)).collect();
    let to = gaps(&corners, &[]).targets(1e-6);
    assert_eq!(to.iter().flatten().count(), 2);
    for ((from, _), target) in corners.iter().zip(&to) {
        assert!(target.is_none_or(|target| (from[0] - target[0]).abs() <= 2e-6), "{from:?}");
    }
}

/// 500 m out the reach is 0.12 mm, and a corner still goes no farther than 0.1 mm.
#[test]
fn far_out_no_corner_goes_farther_than_a_tenth_of_a_millimetre_14824() {
    for (apart, joins) in [(0.9e-4, true), (1.03e-4, false)] {
        let corners = [([500.0, 0.0, 0.0], 2), ([500.0 + apart, 0.0, 0.0], 2)];
        assert_eq!(gaps(&corners, &[]).targets(1e-6)[1].is_some(), joins, "{apart}");
    }
    let base = boxed(SIZE).part().origin;
    let kept = |d: f32| is_near(&boxed(SIZE).shifted(500.0).part(), &boxed(SIZE).shifted(500.0 + d).part(), &base, 1e-6);
    assert!(kept(6.2e-5) && !kept(1.22e-4), "one and two steps of f32");
}

#[test]
fn both_ways_to_find_an_open_edge_agree_14824() {
    let whole = boxed(SIZE);
    for skip in 0..12 {
        let mut open = whole.indices.clone();
        open.drain(3 * skip..3 * skip + 3);
        let part = ElementPart { indices: &open, ..whole.part() };
        assert!(!is_closed(&[part]));
        assert_eq!(counted(&[part]), [3, 0]);
        assert!(join_rounding_gaps(&[part]).is_none(), "a missing triangle is no rounding");
    }
    let flipped: Vec<u32> = whole.indices.iter().rev().copied().collect();
    assert!(is_closed(&[ElementPart { indices: &flipped, ..whole.part() }]));
}

/// A floor 10 um below the walls: closing that lifts three of its corners, over 25 m2 that
/// is 167 cm3. The volume of the open box, seen from a corner of that floor, hides it.
#[test]
fn what_the_faces_sweep_counts_not_where_it_is_seen_from_14824() {
    let gap = |size: f32| {
        let mut shape = boxed([size; 3]);
        shape.positions[..18].chunks_exact_mut(3).for_each(|p| p[2] -= 1e-5);
        shape
    };
    let small = gap(2.0);
    let positions = small.joined().expect("27 cm3: the gap closes");
    assert!(is_closed(&[Shape { positions, indices: small.indices }.part()]));
    assert!(gap(5.0).joined().is_none());
}
