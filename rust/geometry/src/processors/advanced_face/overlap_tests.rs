// SPDX-License-Identifier: MPL-2.0
use super::{region, PlanarPlan};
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
    PlanarPlan { outer, hole_points, rtc: (0.0, 0.0, 0.0) }
}

const PLATE: [f64; 4] = [0.0, 0.0, 1.0, 1.0];
const OPENING: [f64; 4] = [0.4, 0.4, 0.6, 0.6];

#[test]
fn issue_14983_only_faces_that_cover_a_common_place_overlap() {
    let plate = || face(rect(PLATE, 0.0, false), vec![]);
    let holed = || face(rect(PLATE, 0.0, false), vec![rect(OPENING, 0.0, true)]);
    let filled = |z, turned| face(rect(OPENING, z, turned), vec![]);
    let ring = || face(rect([0.3, 0.3, 0.7, 0.7], 0.0, true), vec![rect(OPENING, 0.0, false)]);
    for (what, a, b, expected) in [
        ("an opening written as a filled face", plate(), filled(0.0, false), true),
        ("the same, wound the other way", plate(), filled(0.0, true), true),
        ("the same face twice", plate(), plate(), true),
        ("faces that cover each other in part", plate(), face(rect([0.5, 0.5, 1.5, 1.4], 0.0, false), vec![]), true),
        ("a ring on a plate", plate(), ring(), true),
        ("an inlay in a real hole", holed(), filled(0.0, false), false),
        ("an island in a real hole", holed(), face(rect([0.45, 0.45, 0.55, 0.55], 0.0, false), vec![]), false),
        ("an inlay in a ring", ring(), filled(0.0, false), false),
        ("two faces with a common edge", plate(), face(rect([1.0, 0.0, 2.0, 1.0], 0.0, false), vec![]), false),
        ("a face 0.1 mm above", plate(), filled(1e-4, false), false),
    ] {
        let (ra, rb) = (region(&a).unwrap(), region(&b).unwrap());
        assert_eq!(ra.overlaps(&rb), expected, "{what}");
        assert_eq!(rb.overlaps(&ra), expected, "{what}, asked the other way");
    }
}

#[test]
fn issue_14983_a_face_without_area_is_no_region() {
    let p = Point3::new(1.0, 2.0, 3.0);
    for outer in [vec![], vec![p], vec![p; 4]] {
        assert!(region(&face(outer, vec![])).is_none());
    }
}
