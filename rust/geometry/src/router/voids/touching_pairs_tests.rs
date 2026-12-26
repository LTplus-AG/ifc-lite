// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{align, StoredBox, MAX_COMPARISONS};
use crate::router::voids::CutterKind;
use crate::{Point3, Vector3};

type Box3 = [[f64; 3]; 2];

/// `boxes` aligned in the frame `[run, height, normal]` of a wall turned 20
/// degrees in plan and stored `away` metres out along x and y.
fn aligned(away: f64, boxes: &[Box3]) -> Vec<Box3> {
    aligned_in(&vec![away; boxes.len()], boxes)
}

fn aligned_in(origins: &[f64], boxes: &[Box3]) -> Vec<Box3> {
    let (sin, cos) = 20.0_f64.to_radians().sin_cos();
    let axes = [Vector3::new(cos, sin, 0.0), Vector3::new(0.0, 0.0, 1.0), Vector3::new(sin, -cos, 0.0)];
    let mut openings: Vec<_> = boxes
        .iter()
        .map(|&[lo, hi]| CutterKind::Rectangular(Point3::from(lo), Point3::from(hi), Some(axes[1])))
        .collect();
    let stored: Vec<_> = boxes
        .iter()
        .zip(origins)
        .map(|(&bounds, &away)| StoredBox { bounds, centre: Vector3::new(away, away, 1.5) })
        .collect();
    align(&mut openings, &axes, &stored);
    openings
        .iter()
        .map(|opening| match opening {
            CutterKind::Rectangular(lo, hi, _) => [(*lo).into(), (*hi).into()],
            _ => unreachable!("a box stays a box"),
        })
        .collect()
}

const FRONT: Box3 = [[-1.0, -1.5, -0.45], [0.0, 0.8, 0.0]];
const BACK: Box3 = [[-1.0, -1.5, 0.0], [0.0, 0.8, 0.3]];

#[test]
fn two_halves_of_a_doorway_share_their_faces() {
    // As f32 leaves them 300 m out: 20 um apart in plan, height untouched.
    let back = [[-1.0 + 2.0e-5, -1.5, 2.0e-5], [-1.0e-5, 0.8, 0.3]];
    let got = aligned(300.0, &[FRONT, back]);
    assert_eq!(got[0][1][2], got[1][0][2], "the face they meet at");
    assert_eq!((got[0][0][0], got[0][1][0]), (got[1][0][0], got[1][1][0]), "the jambs");
    assert_eq!((got[0][0][2], got[1][1][2]), (-0.45, 0.3), "the outer faces stay");
    // The same 20 um are a real gap where f32 is finer.
    assert_eq!(aligned(0.0, &[FRONT, back]), [FRONT, back]);
}

#[test]
fn openings_already_on_one_plane_do_not_move() {
    assert_eq!(aligned(300.0, &[FRONT, BACK]), [FRONT, BACK]);
}

#[test]
fn a_strip_between_two_openings_stays_however_far_out() {
    let (below, above) = ([[-1.0, -1.0, -0.3], [0.0, 0.0, 0.3]], [[-1.0, 8.0e-5, -0.3], [0.0, 1.0, 0.3]]);
    for away in [0.0, 300.0, 5000.0] {
        assert_eq!(aligned(away, &[below, above]), [below, above], "{away} m out");
    }
}

#[test]
fn an_opening_beside_the_pair_does_not_move() {
    let back = [[-1.0 + 2.0e-5, -1.5, 2.0e-5], [-1.0e-5, 0.8, 0.3]];
    // A slot 80 um high, and a window whose jamb is near the doorway's.
    let slot = [[0.2, -0.6, -0.45], [1.0, -0.6 + 8.0e-5, 0.3]];
    let window = [[1.0e-5, 1.2, -0.45], [0.9, 1.4, 0.3]];
    let got = aligned(300.0, &[slot, FRONT, back, window]);
    assert_eq!((got[0], got[3]), (slot, window));
    assert_eq!(got[1][1][2], got[2][0][2]);
}

#[test]
fn no_opening_loses_its_thickness() {
    // Thinner than two contacts: it could end up with both faces on one plane.
    let leaf = [[-1.0, -1.5, 1.0e-5], [0.0, 0.8, 7.0e-5]];
    let behind = [[-1.0, -1.5, 8.0e-5], [0.0, 0.8, 0.3]];
    assert_eq!(aligned(300.0, &[FRONT, leaf, behind]), [FRONT, leaf, behind]);
}

/// Three openings above each other whose jambs drift by more than rounding
/// explains, each within it of the next: no order of the file may decide which
/// two of them get one jamb.
#[test]
fn a_jamb_that_drifts_too_far_stays_whatever_the_order() {
    let cell = 1.0 / 65536.0;
    let at = |i: u32, end: f64| {
        let low = -1.125 + 0.75 * f64::from(i);
        [[-1.0, low, -0.45], [end * cell, low + 0.75, 0.45]]
    };
    let [a, b, c] = [at(0, 0.0), at(1, 24.0), at(2, 48.0)];
    assert_eq!(aligned(5000.0, &[a, b, c]), [a, b, c]);
    assert_eq!(aligned(5000.0, &[c, b, a]), [c, b, a]);
    // Two of them alone do share it.
    let pair = aligned(5000.0, &[b, a]);
    assert_eq!((pair[0][1][0], pair[1][1][0]), (12.0 * cell, 12.0 * cell));
}

/// Stored near the origin, 0.49 mm between two openings is wall.
#[test]
fn a_post_between_two_openings_stored_near_the_origin_stays() {
    let gap = 16.0 / 65536.0;
    let (left, right) = ([[-1.0, -1.0, -0.45], [-gap, 1.0, 0.45]], [[gap, -1.0, -0.45], [1.0, 1.0, 0.45]]);
    assert_eq!(aligned(0.0, &[left, right]), [left, right]);
}

#[test]
fn openings_authored_many_times_over_are_aligned_like_one() {
    let back = [[-1.0 + 2.0e-5, -1.5, 2.0e-5], [-1.0e-5, 0.8, 0.3]];
    let once = aligned(300.0, &[FRONT, back]);
    let got = aligned(300.0, &[vec![FRONT; 5000], vec![back; 5000]].concat());
    assert!(got[..5000].iter().all(|b| *b == once[0]) && got[5000..].iter().all(|b| *b == once[1]));
}

/// #14697: interleaved duplicates with the same run start must spend the
/// comparison budget once, and the result must go back to each original box.
#[test]
fn repeated_halves_with_equal_run_starts_keep_their_order() {
    let back = [[-1.0, -1.5, 2.0e-5], [0.0, 0.8, 0.3]];
    let pair = aligned(300.0, &[back, FRONT]);
    assert_eq!(pair[0][0][2], pair[1][1][2]);
    let repeated = [back, FRONT].repeat(500);
    assert!(repeated.len() * (repeated.len() - 1) / 2 > MAX_COMPARISONS);
    assert_eq!(aligned(300.0, &repeated), pair.repeat(500));
}

#[test]
fn beyond_the_work_limit_no_opening_moves() {
    let back = [[-1.0 + 2.0e-5, -1.5, 2.0e-5], [-1.0e-5, 0.8, 0.3]];
    // Boxes that differ, all meeting along the run.
    let many = (0..1000).map(|i| [[-1.0, 2.0, 0.0], [0.0, 2.5 + 1.0e-3 * f64::from(i), 0.3]]);
    let boxes: Vec<Box3> = [FRONT, back].into_iter().chain(many).collect();
    assert!(boxes.len() * (boxes.len() - 1) / 2 > MAX_COMPARISONS, "premise");
    assert_eq!(aligned(300.0, &boxes), boxes);
}

/// #14697: moving the host to a local origin must not erase the rounding of
/// its world-stored cutters. A real turn against the wall still fails #14569's
/// eight-corner test in both frames.
#[test]
fn a_world_stored_box_keeps_its_classification_in_the_host_frame() {
    use crate::router::voids::{geom::box_in_frame, malformed_opening_repair::translate_cutter_mesh};
    use crate::GeometryRouter;

    let angle = 20.0_f64.to_radians();
    let (sin, cos) = angle.sin_cos();
    let axes = [Vector3::new(cos, sin, 0.0), Vector3::z(), Vector3::new(sin, -cos, 0.0)];
    let origin = Vector3::new(300.0, 300.0, 0.0);
    for (turn, aligned) in [(0.0_f64, true), (0.1, false)] {
        let mut cutter = GeometryRouter::make_box_mesh(
            Point3::new(0.4, 0.15, -0.015),
            Point3::new(1.4, 0.6, 2.295),
        );
        let (s, c) = (angle + turn.to_radians()).sin_cos();
        for p in cutter.positions.chunks_exact_mut(3) {
            let (x, y) = (f64::from(p[0]), f64::from(p[1]));
            p[0] = (origin.x + c * x - s * y) as f32;
            p[1] = (origin.y + s * x + c * y) as f32;
        }
        let local = translate_cutter_mesh(&cutter, origin.into());
        let world_box = box_in_frame(&cutter, &axes, origin, &cutter).unwrap();
        let local_box = box_in_frame(&local, &axes, Vector3::zeros(), &cutter).unwrap();
        assert_eq!(world_box.2, aligned, "turn {turn} degrees");
        assert_eq!(local_box, world_box, "turn {turn} degrees");
    }
}

/// At 20 degrees, one world-stored half 999 m out and one locally stored
/// half explain about 50 um together. Two world halves explain about 89 um.
#[test]
fn a_mixed_pair_uses_only_its_own_two_rounding_errors() {
    let mut back = BACK;
    back[0][2] = 39.0e-6;
    let pair = aligned_in(&[999.0, 0.0], &[FRONT, back]);
    assert_eq!(pair[0][1][2], pair[1][0][2]);
    assert_eq!(aligned_in(&[0.0, 999.0], &[back, FRONT]), [pair[1], pair[0]]);

    // A real gap between these two must survive even with a third coarse box.
    back[0][2] = 70.0e-6;
    let third = [[1.0, -1.5, -0.45], [2.0, 0.8, 0.3]];
    let boxes = [FRONT, back, third];
    assert_eq!(aligned_in(&[999.0, 0.0, 999.0], &boxes), boxes);
    let both_world = aligned_in(&[999.0, 999.0, 0.0], &boxes);
    assert_eq!(both_world[0][1][2], both_world[1][0][2]);
}
