// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::math::v2::signed_area_by;

fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<Point2<f64>> {
    vec![
        Point2::new(x0, y0),
        Point2::new(x1, y0),
        Point2::new(x1, y1),
        Point2::new(x0, y1),
    ]
}

fn merge(footprints: &[Vec<Point2<f64>>]) -> Option<Vec<Vec<Point2<f64>>>> {
    merge_crossing_footprints(&Profile2D::new(rect(0.0, 0.0, 20.0, 20.0)), footprints)
}

fn area(ring: &[Point2<f64>]) -> f64 {
    signed_area_by(ring.len(), |i| [ring[i].x, ring[i].y]).abs()
}

/// Whether the ring holds the point, by counting crossings.
fn inside(ring: &[Point2<f64>], [x, y]: [f64; 2]) -> bool {
    let mut odd = false;
    for i in 0..ring.len() {
        let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
        if (a.y > y) != (b.y > y) && x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y) {
            odd = !odd;
        }
    }
    odd
}

/// These already pass the staged route; fusing them would change its output.
#[test]
fn footprints_that_do_not_cross_are_not_merged_13918() {
    let a = rect(2.0, 2.0, 4.0, 4.0);
    for (what, b) in [
        ("apart", rect(6.0, 6.0, 8.0, 8.0)),
        ("the same", a.clone()),
        ("nested", rect(2.5, 2.5, 3.5, 3.5)),
        ("sharing an edge", rect(4.0, 2.0, 6.0, 4.0)),
        ("overlapping along two shared lines", rect(3.0, 2.0, 6.0, 4.0)),
    ] {
        assert_eq!(merge(&[a.clone(), b]), None, "{what}");
    }
}

#[test]
fn only_crossing_footprints_are_merged_13918() {
    let (nested, duplicate) = (rect(10.5, 10.5, 11.5, 11.5), rect(10.0, 10.0, 12.0, 12.0));
    // The first, third and fifth cross in a chain; the rest only overlap.
    let footprints = [
        rect(2.0, 2.0, 4.0, 4.0),
        duplicate.clone(),
        rect(3.0, 3.0, 5.0, 5.0),
        nested.clone(),
        rect(4.5, 4.5, 6.0, 6.0),
        duplicate.clone(),
    ];
    let merged = merge(&footprints).expect("two pairs cross");
    assert_eq!(
        merged[1..],
        [duplicate.clone(), nested, duplicate],
        "the others are untouched, in order"
    );
    // 4 + 4 + 2.25, minus the overlaps of 1 and 0.25.
    assert!((area(&merged[0]) - 9.0).abs() < 1.0e-6, "fused area {}", area(&merged[0]));
}

/// The fused outline lies where its footprints lie. An outline of the same area
/// 5 cm to the side, or turned half round, fails here.
#[test]
fn the_fused_outline_covers_what_its_footprints_cover_13918() {
    // Together they have no centre of symmetry.
    let (a, b) = (rect(2.0, 2.0, 4.0, 4.0), rect(3.0, 3.0, 6.0, 4.5));
    let merged = merge(&[a.clone(), b.clone()]).expect("these two cross");
    let [outline] = merged.as_slice() else {
        panic!("one outline, got {}", merged.len());
    };
    // 4 + 4.5, minus the overlap of 1.
    assert!((area(outline) - 7.5).abs() < 1.0e-6, "fused area {}", area(outline));
    // 2 cm either side of every edge of both footprints.
    for ring in [&a, &b] {
        for i in 0..ring.len() {
            let (p, q) = (ring[i], ring[(i + 1) % ring.len()]);
            let (dx, dy) = (q.x - p.x, q.y - p.y);
            let (nx, ny) = (0.02 * dy / dx.hypot(dy), -0.02 * dx / dx.hypot(dy));
            for at in [0.3, 0.7] {
                for side in [1.0, -1.0] {
                    let probe = [p.x + at * dx + side * nx, p.y + at * dy + side * ny];
                    assert_eq!(
                        inside(outline, probe),
                        inside(&a, probe) || inside(&b, probe),
                        "at {probe:?}"
                    );
                }
            }
        }
    }
}

/// The union of these four has a hole, which one footprint cannot express.
#[test]
fn crossing_trenches_around_a_core_are_refused_13918() {
    let frame = [
        rect(4.5, 5.0, 9.0, 5.5),
        rect(4.5, 8.0, 9.0, 8.5),
        rect(5.0, 4.5, 5.5, 9.0),
        rect(8.0, 4.5, 8.5, 9.0),
    ];
    assert_eq!(merge(&frame), None);
    assert!(merge(&frame[1..]).is_some(), "three of them leave no hole");
}

/// Past `MAX_FAST_OPENINGS`, the pairwise scan refuses before ring construction
/// even when two footprints cross and the rest are disjoint or coincident (#13918).
#[test]
fn footprints_above_fast_opening_cap_are_refused_13918() {
    let cap = crate::rect_fast::MAX_FAST_OPENINGS;
    let pair = [rect(2.0, 2.0, 4.0, 4.0), rect(3.0, 3.0, 5.0, 5.0)];
    let extra = |k: usize| {
        let x = 6.0 + (k % 16) as f64 * 0.8;
        let y = 6.0 + (k / 16) as f64 * 0.8;
        rect(x, y, x + 0.4, y + 0.4)
    };
    let mut at_cap = pair.to_vec();
    at_cap.extend((0..cap - 2).map(extra));
    let merged = merge(&at_cap).expect("at MAX_FAST_OPENINGS the crossing pair still merges");
    assert_eq!(merged.len(), cap - 1);

    let mut above_cap = at_cap;
    above_cap.push(extra(cap - 2));
    assert_eq!(merge(&above_cap), None, "one past MAX_FAST_OPENINGS is refused");

    let mut coincident = pair.to_vec();
    coincident.resize(2_000, rect(10.0, 10.0, 11.0, 11.0));
    assert_eq!(merge(&coincident), None, "2,000 coincident extras are refused immediately");
}

#[test]
fn outlines_that_cannot_be_compared_give_no_merge() {
    let crossing = [rect(2.0, 2.0, 4.0, 4.0), rect(3.0, 3.0, 5.0, 5.0)];
    assert!(merge(&crossing).is_some(), "these two cross");
    let mut footprints = crossing.clone();
    footprints[1][2].x = f64::NAN;
    assert_eq!(merge(&footprints), None, "in a footprint");
    let mut host = Profile2D::new(rect(0.0, 0.0, 20.0, 20.0));
    host.outer[1].y = f64::INFINITY;
    assert_eq!(merge_crossing_footprints(&host, &crossing), None, "in the host");
}
