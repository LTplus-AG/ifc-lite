// SPDX-License-Identifier: MPL-2.0
use super::*;

/// A rectangle as a loop; `turned` runs it the other way.
fn rect([x0, y0, x1, y1]: [f64; 4], turned: bool) -> Ring {
    let mut ring: Ring = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)].map(|(x, y)| Point3::new(x, y, 2.0)).into();
    if turned {
        ring.reverse();
    }
    ring
}

/// The regions that the loops bound, by their places in the list.
fn bounded(rings: &[Ring]) -> Option<Vec<(usize, Vec<usize>)>> {
    regions(rings).map(|(regions, _)| regions)
}

const PLATE: [f64; 4] = [0.0, 0.0, 9.0, 9.0];
const OPENING: [f64; 4] = [1.0, 1.0, 8.0, 8.0];
const ISLAND: [f64; 4] = [2.0, 2.0, 7.0, 7.0];
const WELL: [f64; 4] = [3.0, 3.0, 6.0, 6.0];

#[test]
fn a_loop_that_runs_against_the_one_around_it_is_its_opening_14983() {
    for turned in [false, true] {
        assert_eq!(bounded(&[rect(PLATE, turned), rect(OPENING, !turned)]), Some(vec![(0, vec![1])]));
    }
    // The body of a socket, the place of its front plate, and the ledge of its recess.
    let rings = [rect(WELL, true), rect(PLATE, false), rect(ISLAND, false), rect(OPENING, true)];
    assert_eq!(bounded(&rings), Some(vec![(1, vec![3]), (2, vec![0])]));
}

#[test]
fn loops_that_prove_nothing_bound_nothing_14983() {
    for (what, others) in [
        ("an opening that runs like the loop around it", vec![rect(OPENING, false)]),
        ("an island that runs like the opening around it", vec![rect(OPENING, true), rect(ISLAND, true)]),
        ("the same loop twice", vec![rect(PLATE, true)]),
        ("loops that cover each other in part", vec![rect([5.0, 5.0, 12.0, 13.0], true)]),
        ("loops that cross without a corner inside", vec![rect([3.0, -1.0, 4.0, 10.0], true)]),
        ("a loop beside it that runs the other way", vec![rect([10.0, 0.0, 12.0, 9.0], true)]),
    ] {
        let rings: Vec<Ring> = [rect(PLATE, false)].into_iter().chain(others).collect();
        assert_eq!(bounded(&rings), None, "{what}");
    }
}

/// A face that triangles cannot fill is not put in place of two that they can.
#[test]
fn a_face_counts_as_filled_only_without_gaps_14983() {
    let plan = |hole: [f64; 4]| PlanarPlan {
        outer: rect(PLATE, false),
        hole_points: vec![rect(hole, true)],
        rtc: (0.0, 0.0, 0.0),
        triangles: None,
    };
    assert!(fills(&plan(OPENING)));
    assert!(!fills(&plan([8.0, 8.0, 12.0, 12.0])), "the hole leaves the face");
}

/// No file is known to bring such a corner here: `nest` drops or refuses its loop.
#[test]
fn a_corner_that_is_no_number_bounds_nothing_14983() {
    for (wrong, k) in [(f64::NAN, 0), (f64::NAN, 3), (f64::INFINITY, 1)] {
        let (mut outer, mut hole) = (rect(PLATE, false), rect(OPENING, true));
        let plan = |outer: &Ring, hole: &Ring| PlanarPlan { outer: outer.clone(), hole_points: vec![hole.clone()], rtc: (0.0, 0.0, 0.0), triangles: None };
        hole[k].x = wrong;
        assert!(!fills(&plan(&outer, &hole)), "{wrong} in the hole");
        let bounds = bounded(&[outer.clone(), hole.clone()]);
        assert!(bounds.is_none_or(|regions| regions.iter().all(|(i, holes)| *i == 0 && holes.is_empty())), "{wrong} in the hole");
        let corner = hole[k];
        hole.fill(corner);
        assert!(!fills(&plan(&outer, &hole)), "{wrong} in every corner of the hole");
        (outer[k].x, hole) = (wrong, rect(OPENING, true));
        assert!(!fills(&plan(&outer, &hole)), "{wrong} in the outline");
        let bounds = bounded(&[outer, hole]);
        assert!(bounds.is_none_or(|regions| regions.iter().all(|(i, holes)| *i == 1 && holes.is_empty())), "{wrong} in the outline");
    }
}

/// A plate with a round opening, tilted, `far` from the origin, and with a slit in its
/// border, up to which the opening reaches, or past it.
fn slit_plate(far: f64, slit: Option<[f64; 2]>) -> PlanarPlan {
    let (sin, cos) = 0.7_f64.sin_cos();
    let at = |x: f64, y: f64| Point3::new(far + x * cos, far + y, far - x * sin);
    let Some([width, depth]) = slit else {
        let outer = [(0.0, 0.0), (4.0, 0.0), (4.0, 3.0), (0.0, 3.0)].map(|(x, y)| at(x, y)).into();
        let turn = |k: i32| (-f64::from(k) * std::f64::consts::TAU / 96.0).sin_cos();
        let hole = (0..96).map(turn).map(|(sin, cos)| at(2.0 + cos, 1.5 + sin)).collect();
        return PlanarPlan { outer, hole_points: vec![hole], rtc: (0.0, 0.0, 0.0), triangles: None };
    };
    let (low, half, gap) = (3.0 - depth, 3.0 - depth / 2.0, depth / 5.0);
    let (x0, x1) = (2.0, 2.0 + width);
    let outer = [(4.0, 0.0), (4.0, 3.0), (x1, 3.0), (x1, low), (x0, low), (x0, 3.0), (0.0, 3.0), (0.0, 0.0)];
    let hole = [
        (1.0, half - gap), (x0, half), (1.0, half + gap), (1.0, 3.0), (3.0, 3.0), (3.0, half + gap), (x1, half),
        (3.0, half - gap), (3.0, low), (1.0, low),
    ];
    PlanarPlan { outer: outer.map(|(x, y)| at(x, y)).into(), hole_points: vec![hole.map(|(x, y)| at(x, y)).into()], rtc: (0.0, 0.0, 0.0), triangles: None }
}

/// Only rounding may turn a triangle round. It grows with the distance from the origin.
#[test]
fn a_hole_past_the_outline_is_no_rounding_14983() {
    for far in [0.0, 1e3, 1e6, 1e9] {
        assert!(fills(&slit_plate(far, None)), "a good opening at {far}");
    }
    for (width, far) in [(1e-3, 0.0), (2e-6, 0.0), (1e-6, 0.0), (1e-6, 1e3), (1e-3, 2.6e6)] {
        assert!(!fills(&slit_plate(far, Some([width, 5e-3]))), "a slit of {width} at {far}");
    }
}

/// An opening that crosses itself turns round in one of its parts and would add area
/// there. The face around it can look filled; the opening alone cannot.
#[test]
fn an_opening_that_crosses_itself_fills_nothing_14983() {
    for corners in [&[[7.0, 2.0], [7.0, 6.0], [2.0, 2.0], [2.0, 5.0]][..], &[[2.0, 8.0], [5.0, 1.0], [1.0, 8.0], [7.0, 1.0], [4.0, 5.0]]] {
        let mut hole: Ring = corners.iter().map(|&[x, y]| Point3::new(x, y, 2.0)).collect();
        if spread(&hole).z > 0.0 {
            hole.reverse();
        }
        let plan = |outer: &Ring, hole_points: Vec<Ring>| PlanarPlan { outer: outer.clone(), hole_points, rtc: (0.0, 0.0, 0.0), triangles: None };
        assert!(fills(&plan(&rect(PLATE, false), vec![hole.clone()])), "{corners:?} in the face");
        assert!(!fills(&plan(&hole, Vec::new())), "{corners:?} alone");
    }
}

#[test]
fn a_face_too_large_to_measure_is_not_filled_14983() {
    for size in [1e70, 1e77, 1e100, 1e160] {
        let mut plan = slit_plate(0.0, Some([1e-3, 5e-3]));
        plan.outer.iter_mut().chain(plan.hole_points.iter_mut().flatten()).for_each(|p| p.coords *= size);
        assert!(!fills(&plan), "{size}");
    }
    let row = (0..MAX_CORNERS).map(|k| Point3::new(k as f64, (k as f64).powi(2), 0.0)).collect();
    let mut plan = PlanarPlan { outer: row, hole_points: Vec::new(), rtc: (0.0, 0.0, 0.0), triangles: None };
    assert!(fills(&plan));
    plan.outer.insert(0, Point3::new(-1.0, 1.0, 0.0));
    assert!(!fills(&plan), "one corner over the limit");
}

#[test]
fn telling_openings_apart_stops_at_its_limit_14983() {
    let row = |count: usize| -> Vec<Ring> {
        (0..count).map(|k| k as f64 * 2.0).map(|x| rect([x, 0.0, x + 1.0, 1.0], false)).collect()
    };
    let most = MAX_CORNERS / 4;
    assert_eq!(bounded(&row(most)).map(|regions| regions.len()), Some(most));
    assert_eq!(bounded(&row(most + 1)), None);
}
