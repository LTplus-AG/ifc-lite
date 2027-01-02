// SPDX-License-Identifier: MPL-2.0
use super::super::analytic_plan::PlanarPlan;
use super::{any_overlap, region, MAX_WORK};
use crate::Point3;

/// A rectangle at height `z`, wound either way round.
fn rect([x0, y0, x1, y1]: [f64; 4], z: f64, turned: bool) -> Vec<Point3<f64>> {
    let mut ring: Vec<_> = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)].map(|(x, y)| Point3::new(x, y, z)).into();
    if turned {
        ring.reverse();
    }
    ring
}

fn face(outer: Vec<Point3<f64>>, hole_points: Vec<Vec<Point3<f64>>>) -> PlanarPlan {
    PlanarPlan { outer, hole_points, rtc: (0.0, 0.0, 0.0), triangles: None }
}

fn overlap(faces: &[&PlanarPlan], room: usize) -> bool {
    let mut regions: Vec<_> = faces.iter().map(|face| region(&face.outer, &face.hole_points).expect("a face with area")).collect();
    any_overlap(&mut regions, room)
}

/// A circle of 36 corners round the middle of the plate, the first at `turn`.
fn circle(turn: f64) -> Vec<Point3<f64>> {
    let at = |i: i32| (f64::from(i) * 10.0 + turn).to_radians();
    (0..36).map(|i| Point3::new(0.5 + 0.2 * at(i).cos(), 0.5 + 0.2 * at(i).sin(), 0.0)).collect()
}

const PLATE: [f64; 4] = [0.0, 0.0, 1.0, 1.0];
const OPENING: [f64; 4] = [0.4, 0.4, 0.6, 0.6];

#[test]
fn issue_14983_only_faces_that_cover_a_common_place_overlap() {
    let plate = || face(rect(PLATE, 0.0, false), vec![]);
    let holed = || face(rect(PLATE, 0.0, false), vec![rect(OPENING, 0.0, true)]);
    let filled = |z, turned| face(rect(OPENING, z, turned), vec![]);
    let ring = || face(rect([0.3, 0.3, 0.7, 0.7], 0.0, true), vec![rect(OPENING, 0.0, false)]);
    // Half a micrometre wide and as high, at the edge of the plate.
    let bevel = || {
        let mut outer = rect([0.0, 0.0, 1.0, 5e-7], 0.0, false);
        (outer[0].z, outer[1].z) = (-5e-7, -5e-7);
        face(outer, vec![])
    };
    for (what, a, b, expected) in [
        ("an opening written as a filled face", plate(), filled(0.0, false), true),
        ("the same, wound the other way", plate(), filled(0.0, true), true),
        ("the same face twice", plate(), plate(), true),
        ("faces that cover each other in part", plate(), face(rect([0.5, 0.5, 1.5, 1.4], 0.0, false), vec![]), true),
        ("a ring on a plate", plate(), ring(), true),
        ("corners that cover each other", plate(), face(rect([0.75, 0.75, 1.75, 1.75], 0.0, false), vec![]), true),
        ("ends that cover each other", plate(), face(rect([0.75, 0.0, 1.75, 1.0], 0.0, true), vec![]), true),
        ("a cross", face(rect([0.0, 0.8, 1.0, 1.0], 0.0, false), vec![]), face(rect([0.1, 0.0, 0.2, 1.8], 0.0, false), vec![]), true),
        ("an inlay that is a little too wide", holed(), face(rect([0.4, 0.4, 0.61, 0.6], 0.0, false), vec![]), true),
        ("a round inlay with other corners", face(rect(PLATE, 0.0, false), vec![circle(0.0)]), face(circle(5.0), vec![]), false),
        ("two faces that share a part of an edge", plate(), face(rect([1.0, 0.5, 2.0, 1.5], 0.0, false), vec![]), false),
        ("two faces with a common corner", plate(), face(rect([1.0, 1.0, 2.0, 2.0], 0.0, false), vec![]), false),
        ("an inlay in a real hole", holed(), filled(0.0, false), false),
        ("an island in a real hole", holed(), face(rect([0.45, 0.45, 0.55, 0.55], 0.0, false), vec![]), false),
        ("an inlay in a ring", ring(), filled(0.0, false), false),
        ("two faces with a common edge", plate(), face(rect([1.0, 0.0, 2.0, 1.0], 0.0, false), vec![]), false),
        ("a face 0.1 mm above", plate(), filled(1e-4, false), false),
        ("a bevel lower than the tolerance", plate(), bevel(), false),
    ] {
        assert_eq!(overlap(&[&a, &b], MAX_WORK), expected, "{what}");
        assert_eq!(overlap(&[&b, &a], MAX_WORK), expected, "{what}, asked the other way");
    }
}

#[test]
fn issue_14983_a_face_without_area_is_no_region() {
    let p = Point3::new(1.0, 2.0, 3.0);
    for outer in [vec![], vec![p], vec![p; 4]] {
        assert!(region(&outer, &[]).is_none());
    }
}

#[test]
fn issue_14983_many_faces_in_one_plane_are_told_apart_within_the_limit() {
    let mut tiles = Vec::new();
    for i in 0..5_000 {
        let (x, y) = (f64::from(i % 50), f64::from(i / 50));
        tiles.push(face(rect([x, y, x + 1.0, y + 1.0], 0.0, false), vec![]));
    }
    // A row of 50 and the one beside it meet along the sweep.
    assert!(!overlap(&tiles.iter().collect::<Vec<_>>(), 2_000_000), "tiles side by side");
    tiles.push(face(rect([20.4, 40.4, 20.6, 40.6], 0.0, false), vec![]));
    assert!(overlap(&tiles.iter().collect::<Vec<_>>(), 2_000_000), "one more on top of a tile");
}

#[test]
fn issue_14983_a_shell_past_the_work_limit_is_left_as_it_is() {
    let (a, b) = (face(rect(PLATE, 0.0, false), vec![]), face(rect([1.0, 0.0, 2.0, 1.0], 0.0, false), vec![]));
    // One pair with four corners each.
    assert!(!overlap(&[&a, &b], 9), "work at the limit is done");
    assert!(overlap(&[&a, &b], 8), "work past it is not, and the shell counts as one to leave");
    assert!(!overlap(&[], 0) && !overlap(&[&a], 0), "no pair, no work");
}

#[test]
fn issue_14983_every_piece_of_a_cut_edge_counts_as_work() {
    // The bar dips into every tooth but the first, too little to count as inside.
    // Its ends stand in gaps.
    let teeth = 100;
    let end = f64::from(2 * teeth);
    let mut comb = [(0.0, -1.0), (end, -1.0), (end, 0.0)].map(|(x, y)| Point3::new(x, y, 0.0)).to_vec();
    for k in (0..teeth).rev().map(|k| f64::from(2 * k)) {
        comb.extend([(k + 1.0, 0.0), (k + 1.0, 1.0), (k, 1.0), (k, 0.0)].map(|(x, y)| Point3::new(x, y, 0.0)));
    }
    let bar = rect([1.5, 0.99, end - 0.5, 1.5], 0.0, false);
    let (comb, bar) = (region(&comb, &[]).unwrap(), region(&bar, &[]).unwrap());
    let (mut room, flat) = (MAX_WORK, 1e-6);
    assert_eq!(comb.is_entered_by(&bar, flat, &mut room), Some(false));
    let (work, pieces) = (MAX_WORK - room, 2 * 99 + 1);
    assert!(work >= pieces * comb.corners, "{work} for {pieces} pieces held against {} corners", comb.corners);
    assert_eq!(comb.is_entered_by(&bar, flat, &mut (work - 1)), None, "one less is not enough");
}
