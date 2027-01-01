// SPDX-License-Identifier: MPL-2.0
use super::super::edge_loop::BoundaryPoint;
use super::*;
use crate::trial_counts::{held, Trial};
use std::f64::consts::PI;

/// What the file's points are moved by, so that a copy shows where it is from.
const AWAY: f64 = 100.0;
const STEPS: usize = 18;
const HIGH: f64 = 4.0;

fn even(span: f64) -> Vec<(f64, f64)> {
    (0..=STEPS).map(|k| span * k as f64 / STEPS as f64).map(|along| (along, along)).collect()
}

fn rims() -> RimSteps {
    RimSteps { first: even(PI), second: even(PI), full_turn: false, bare: false }
}

fn at(radius: f64, angle: f64, z: f64) -> BoundaryPoint {
    BoundaryPoint { point: Point3::new(radius * angle.cos(), radius * angle.sin(), z), follows_curve: true }
}

/// The ring of a half tube of `radius` with its corners `off` it: at the start
/// and at the end of the lower rim, then of the upper one.
fn half_tube(radius: f64, off: [f64; 4]) -> Vec<BoundaryLoop> {
    let run = |z: f64, start: f64, end: f64| -> BoundaryLoop {
        let off = |k| [start, 0.0, end][usize::from(k > 0) + usize::from(k == STEPS)];
        (0..=STEPS).map(|k| at(radius + off(k), PI * k as f64 / STEPS as f64, z)).collect()
    };
    let mut ring = run(0.0, off[0], off[1]);
    ring.extend(run(HIGH, off[2], off[3]).into_iter().rev());
    vec![ring]
}

fn authored(loops: &[BoundaryLoop]) -> Vec<Point3<f64>> {
    loops[0].iter().map(|p| p.point + nalgebra::Vector3::new(AWAY, 0.0, 0.0)).collect()
}

/// [`take`] on a face of radius 1 in a file in metres.
fn taken(loops: &[BoundaryLoop], rims: &mut RimSteps) -> Option<[Vec<Point3<f64>>; 2]> {
    take(loops, &authored(loops), rims, ([0.0, HIGH], 1e-9), (1.0, 1.0))
}

/// Both sides of both lengths, for each corner, outside and inside of the
/// cylinder, in a file in metres and in one in millimetres.
#[test]
fn a_corner_is_followed_from_a_tenth_to_half_a_millimetre_off_its_face_14983() {
    let cases = [
        (0.0, false), (0.000_09, false), (0.000_11, true), (0.000_5, true), (0.000_505, true),
        (0.000_509, true), (0.000_511, false), (0.000_52, false), (0.01, false),
    ];
    for (radius, metres) in [(1.0, 1.0), (1000.0, 0.001)] {
        for ((length, follows), side, corner) in cases.into_iter().flat_map(|case| {
            [1.0, -1.0].into_iter().flat_map(move |side| (0..4).map(move |corner| (case, side, corner)))
        }) {
            let mut off = [0.0; 4];
            off[corner] = side * length / metres;
            let loops = half_tube(radius, off);
            let mut rims = rims();
            let trial = Trial::start();
            let taken = take(&loops, &authored(&loops), &mut rims, ([0.0, HIGH], 1e-9), (radius, metres));
            let counted = held();
            trial.discard();
            assert_eq!(counted, Some([0, 0, 0, u64::from(length > 0.000_51)]), "{length} m off: only a corner too far off is counted");
            assert_eq!(taken.is_some(), follows, "corner {corner} {side} x {length} m off, {metres} m a unit");
            assert!(rims.first == even(PI) && rims.second == even(PI), "the stations stay, followed or not");
        }
    }
}

#[test]
fn a_face_with_a_corner_off_it_takes_the_points_of_both_its_edges_14983() {
    let loops = half_tube(1.0, [0.0, 0.0, 0.0005, -0.0002]);
    let [lower, upper] = taken(&loops, &mut rims()).expect("two corners off the face");
    let file = authored(&loops);
    assert_eq!(lower, file[..=STEPS], "the lower edge, point by point");
    assert!(upper.iter().eq(file[STEPS + 1..].iter().rev()), "the upper edge, from the start of the face to its end");
}

/// The corner at the end of the upper rim is turned beyond the one below it, or
/// stops before it. The rim that ends first has a station at the other's end.
#[test]
fn a_rim_ends_at_its_corner_and_not_at_the_end_of_the_other_rim_14983() {
    for turned in [0.01, -0.01] {
        let mut loops = half_tube(1.0, [0.0; 4]);
        loops[0][STEPS + 1] = at(1.0005, PI + turned, HIGH);
        let (short, long) = (PI + turned.min(0.0), PI + turned.max(0.0));
        let (mut ends_first, mut ends_last) = (even(PI), even(PI));
        ends_first[STEPS] = (short, short);
        ends_first.push((long, long));
        ends_last[STEPS] = (long, long);
        let (first, second) = if turned > 0.0 { (ends_first, ends_last) } else { (ends_last, ends_first) };
        let mut rims = RimSteps { first, second, full_turn: false, bare: false };
        let points = taken(&loops, &mut rims).expect("the corner is half a millimetre off");
        for (points, stations) in points.iter().zip([&rims.first, &rims.second]) {
            assert_eq!((points.len(), stations.len()), (STEPS + 1, STEPS + 1), "turned by {turned}");
            assert_eq!((stations[0], stations[STEPS]), ((0.0, 0.0), (long, long)), "both rims still span the face");
            assert_eq!(stations[..STEPS], even(PI)[..STEPS]);
        }
        assert_eq!(points[1][STEPS], authored(&loops)[STEPS + 1], "turned by {turned}: the corner of the file");
    }
}

/// Everything here but the named fault is a face that is followed.
#[test]
fn a_face_whose_points_are_not_those_of_its_two_rims_is_left_alone_14983() {
    let one_off = || half_tube(1.0, [0.0005, 0.0, 0.0, 0.0]);
    assert!(taken(&one_off(), &mut rims()).is_some());
    let left = |what: &str, loops: Vec<BoundaryLoop>, mut rims: RimSteps| {
        let (first, second) = (rims.first.clone(), rims.second.clone());
        assert!(taken(&loops, &mut rims).is_none(), "{what}");
        assert!(rims.first == first && rims.second == second, "{what}: the rims are untouched");
    };

    left("another corner further off", half_tube(1.0, [0.0005, 0.0, 0.0, 0.002]), rims());
    left("a full turn", one_off(), RimSteps { full_turn: true, ..rims() });
    left("a rim with one point", one_off(), RimSteps { bare: true, ..rims() });

    let mut two = one_off();
    two.push(one_off().remove(0));
    left("a second loop", two, rims());

    let mut mid = one_off();
    mid[0].push(at(1.0, 0.0, 0.5 * HIGH));
    left("a point between the rims", mid, rims());

    let mut back = one_off();
    back[0].swap(8, 10);
    left("an edge that turns back", back, rims());

    let mut finer = rims();
    finer.second.insert(5, (0.75, 0.75));
    left("a rim with a step that its edge has not", one_off(), finer);

    let (loops, mut rims) = (one_off(), rims());
    let short = &authored(&loops)[1..];
    assert!(take(&loops, short, &mut rims, ([0.0, HIGH], 1e-9), (1.0, 1.0)).is_none(), "points and ring differ");
}
