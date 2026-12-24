// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where the face cut must not call an opening clear, and where it gives up.

use super::clear::{proven, reaches_into};
use super::cut::subtract;
use super::gate::{side, Side, NEAR};
use super::intervals::{pieces, Event};
use super::tests::{block, check, cut_some, hole, prism, shape, wall, window};
use super::{intake, Budget, Refuse};
use crate::mesh_check::signed_volume;
use crate::router::voids::CutterKind;
use crate::Mesh;

/// A slab whose top at `z` has a plateau of 1.8 x 1.8 m in its middle, `rise`
/// higher, behind a flat border of 1 m. It stands at x = 512.
fn slab_with_plateau(z: f64, rise: f64) -> Mesh {
    let rings = [(2.0, z - 0.3), (2.0, z), (1.0, z), (0.9, z + rise)];
    let mut mesh = Mesh::new();
    for (r, z) in rings {
        for (x, y) in [(-r, -r), (r, -r), (r, r), (-r, r)] {
            mesh.positions.extend([(512.0 + x) as f32, y as f32, z as f32]);
            mesh.normals.extend([0.0; 3]);
        }
    }
    mesh.indices.extend([0, 2, 1, 0, 3, 2, 12, 13, 14, 12, 14, 15]);
    for ring in 0..3 {
        for i in 0..4 {
            let (a, b) = (ring * 4 + i, ring * 4 + (i + 1) % 4);
            mesh.indices.extend([a, b, b + 4, a, b + 4, a + 4]);
        }
    }
    mesh
}

/// A recess of 0.06 mm in a plateau of 0.18 mm was once taken for a miss,
/// because the plateau counted as part of the flat top. Alone, and beside a hole
/// that is cut as it should be: the slab goes the other way with both.
#[test]
fn a_shallow_recess_in_a_low_plateau_is_no_miss() {
    let slab = slab_with_plateau(0.0, 1.8e-4);
    let recess = hole([511.75, -0.25, 1.2e-4], [512.25, 0.25, 0.2]);
    let shaft = hole([510.25, -1.75, -1.0], [510.75, -1.25, 1.0]);
    assert!(cut_some(&slab, vec![shaft.clone()]).is_some());
    for openings in [vec![recess.clone()], vec![recess.clone(), shaft.clone()], vec![shaft, recess]] {
        assert!(cut_some(&slab, openings).is_none());
    }
}

/// The proof does not rest on how the cut read the faces: it sees the plateau
/// in the triangles, whatever the planes say.
#[test]
fn a_miss_has_to_be_proven_from_the_triangles() {
    let slab = slab_with_plateau(0.0, 1.8e-4);
    let body = intake::outward(&slab).expect("a closed slab");
    let clear = |lo, hi| {
        let cutter = intake::cutter(&hole(lo, hi), &slab).expect("a closed box");
        proven(&body[0], &cutter[0], &slab, &[], &Budget::new(100_000)).expect("little work")
    };
    let above = [512.25, 0.25, 0.2];
    assert!(!clear([511.75, -0.25, 1.2e-4], above), "60 um into the plateau");
    assert!(!clear([511.75, -0.25, -0.2], [512.25, 0.25, -0.1]), "wholly inside the slab");
    assert!(!clear([511.75, -0.25, -1.0], above), "right through");
    assert!(clear([511.75, -0.25, 1.8e-4], above), "on the plateau");
    // Beside the plateau, lower than its top, but over nothing.
    assert!(clear([510.1, -1.9, 0.0], [510.9, -1.1, 0.2]), "on the border");
}

/// Two low plateaus facing each other, each counted to its border's face: the
/// borders are 90 um apart, the plateaus 32 um inside each other. Every single
/// face would pass; the pair must not, and neither may the proof.
#[test]
fn plateaus_that_meet_behind_their_borders_are_no_miss() {
    let step = 2.0_f64.powi(-14);
    let slab = slab_with_plateau(512.0, step);
    let mut above = slab.clone();
    for p in above.positions.chunks_exact_mut(3) {
        p[0] = 512.0 + (p[0] - 512.0) * 0.4;
        p[1] *= 0.4;
        p[2] = 1024.0 - p[2];
    }
    above.indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
    above.origin = [0.0, 0.0, 9.0e-5];
    let (lo, hi) = above.bounds();
    let opening = CutterKind::NonRectangular(above, lo.cast(), hi.cast(), None);
    let (body, cutter) = (intake::outward(&slab).expect("a slab"), intake::cutter(&opening, &slab).expect("a slab"));
    assert!(cutter[0].bounds.min[2] < body[0].bounds.max[2] - 3.0e-5, "premise: they overlap");
    let budget = Budget::new(100_000);
    assert_eq!(proven(&body[0], &cutter[0], &slab, &[], &budget), Ok(false));
    assert!(subtract(&body[0], &cutter[0], &budget).is_err());
    assert!(cut_some(&slab, vec![opening]).is_none());
}

/// A window where the wall has a larger hole already takes nothing, and the
/// openings beside it are cut all the same.
#[test]
fn an_opening_in_a_larger_hole_is_done() {
    let (large, small) = (window([2.0, 3.0], [0.5, 2.5]), window([2.2, 2.8], [1.0, 2.0]));
    let (holed, left) = cut_some(&wall(), vec![large.clone()]).expect("cut");
    assert_eq!(left, 0);
    let (same, left) = cut_some(&holed, vec![small.clone()]).expect("a proven miss");
    assert_eq!((left, &same.positions, &same.indices), (1, &holed.positions, &holed.indices));
    let (both, left) = cut_some(&wall(), vec![large, small]).expect("cut");
    assert_eq!((left, signed_volume(&both)), (1, signed_volume(&holed)));
}

/// Two steps of f32 storage 512 m up: too little for a face of its own, too
/// much to call the top flat.
#[test]
fn a_face_its_corners_stray_from_is_left_alone() {
    let slab = slab_with_plateau(512.0, 1.2207e-4);
    assert!(cut_some(&slab, vec![hole([511.75, -0.25, 511.9], [512.25, 0.25, 513.0])]).is_none());
}

/// An opening from below that ends 61 um under the border's height, but 122 um
/// under the plateau above it. Whether it comes with a flat top or with a ridge,
/// that skin is material and must not be taken for a flush contact.
#[test]
fn a_skin_under_a_low_plateau_is_no_contact() {
    let step = 2.0_f64.powi(-14);
    let slab = slab_with_plateau(512.0, step);
    let (lo, hi) = ([511.75, -0.25, 511.0], [512.25, 0.25, 512.0 - step]);
    assert!(cut_some(&slab, vec![hole(lo, hi)]).is_none());
    let mut ridge = Mesh::new();
    let foot = [[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]].map(|[x, y]| [x, y, lo[2]]);
    for p in foot.into_iter().chain([[lo[0], 0.0, hi[2]], [hi[0], 0.0, hi[2]]]) {
        ridge.positions.extend(p.map(|x| x as f32));
        ridge.normals.extend([0.0; 3]);
    }
    ridge.indices.extend([0, 2, 1, 0, 3, 2, 0, 1, 5, 0, 5, 4, 2, 3, 4, 2, 4, 5, 1, 2, 5, 3, 0, 4]);
    let (min, max) = ridge.bounds();
    let ridge = CutterKind::NonRectangular(ridge, min.cast(), max.cast(), None);
    assert!(cut_some(&slab, vec![ridge]).is_none());
}

/// How far an opening reaches past the wall says nothing about the skin it
/// leaves: 1.1 mm at the back of a niche is cut and 0.1 mm refused, also when
/// the niche starts 900 m before the wall. So are two steps of f32 storage, 61 um,
/// 512 m out.
#[test]
fn a_skin_is_measured_where_it_is() {
    let long = hole([2.0, -900.0, 1.0], [3.0, 0.2999, 2.0]);
    let far = block([0.0, 511.75, 0.0], [10.0, 512.0, 3.0]);
    let near_far = hole([2.0, 511.0, 1.0], [3.0, 512.0 - 2.0_f64.powi(-14), 2.0]);
    assert!(cut_some(&wall(), vec![long]).is_none());
    assert!(cut_some(&far, vec![near_far]).is_none());
    for front in [-9.0, -900.0] {
        for (back, left) in [(0.2989, 8.7011), (0.3, 8.7)] {
            check(&wall(), vec![hole([2.0, front, 1.0], [3.0, back, 2.0])], left);
        }
    }
}

/// The opening ends two steps of f32 storage, 122 um, inside the wall 900 m out,
/// once below the wall's top and once above it. Neither the strip that stays nor
/// a part of it may fold onto the wall's end.
#[test]
fn a_strip_of_two_steps_is_not_folded_away() {
    let far = block([900.0, 0.0, 0.0], [904.0, 1.0, 1.0]);
    let from = |x: f64, top: f64| vec![hole([x, -1.0, -1.0], [902.0, 2.0, top])];
    for top in [0.75, 2.0] {
        assert!(cut_some(&far, from(900.0 + 2.0_f64.powi(-13), top)).is_none(), "up to {top}");
        // 18 steps, 1.1 mm, are a strip. One is rounding: that is the wall's end.
        for (steps, strip) in [(18.0, 18.0 * 2.0_f64.powi(-14)), (1.0, 0.0), (0.0, 0.0)] {
            check(&far, from(900.0 + steps * 2.0_f64.powi(-14), top), 4.0 - (2.0 - strip) * top.min(1.0));
        }
    }
}

/// On an edge from outside to outside, leaving 0.4 mm before entering is no
/// order of crossings, and 0.4 mm the right way round is too thin to be sure.
/// Only at one place does their order not matter.
#[test]
fn crossings_that_come_the_wrong_way_round_are_refused() {
    let run = |enters: f64, leaves: f64| {
        let events = [Event { at: leaves, enters: false, id: 2 }, Event { at: enters, enters: true, id: 3 }];
        pieces((0, 1), (false, false), &events, false, 1.0e-7)
    };
    assert_eq!(run(0.1004, 0.1), Err(Refuse::Unsure));
    assert_eq!(run(0.1, 0.1004), Err(Refuse::Unsure));
    assert_eq!(run(0.104, 0.1), Err(Refuse::Chain));
    assert_eq!(run(0.1, 0.104), Ok(vec![(0, 3), (2, 1)]));
    assert_eq!(run(0.1, 0.1), Ok(vec![(0, 3), (2, 1)]));
}

/// A recess turned about its own corner, which lies on the wall's face: in
/// contact there, a millimetre inside at its other end.
#[test]
fn a_recess_that_leaves_the_wall_face_slowly_is_refused() {
    let ring = [[2.0, 0.0, 1.0], [3.0, 1.0e-3, 1.0], [3.0, 0.1, 1.0], [2.0, 0.1, 1.0]];
    assert!(cut_some(&wall(), vec![shape(prism(&ring, [0.0, 0.0, 1.0]))]).is_none());
}

/// The opening's top is inclined by 1/1024: at the corners of the shared area it
/// is a millimetre above the slab's top or below it, certain either way. In the
/// middle the slab rises by a step of f32 storage and the opening's top sinks by
/// one, and just right of it 92 um of slab lie above the opening.
#[test]
fn corners_that_differ_do_not_speak_for_the_middle() {
    let step = 2.0_f64.powi(-14);
    let slab = slab_with_plateau(512.0, step);
    let mut below = slab.clone();
    let rings = [(1.0, None), (1.0, Some(0.0)), (0.5, Some(0.0)), (0.4375, Some(-step))];
    for (i, p) in below.positions.chunks_exact_mut(3).enumerate() {
        let (r, top) = rings[i / 4];
        let (x, y) = [(-r, -r), (r, -r), (r, r), (-r, r)][i % 4];
        let z = top.map_or(511.0, |sunk| 512.0 + x / 1024.0 + sunk);
        p.copy_from_slice(&[(512.0 + x) as f32, y as f32, z as f32]);
    }
    assert!(signed_volume(&below) > 3.9, "premise: a solid of about 4 m3");
    let (lo, hi) = below.bounds();
    let opening = CutterKind::NonRectangular(below, lo.cast(), hi.cast(), None);
    assert!(cut_some(&slab, vec![opening]).is_none());
}

#[test]
fn what_is_neither_apart_nor_in_contact_for_certain_is_refused() {
    let up = [0.0, 0.0, 1.0];
    // A face at height `z`, a point `gap` over or under it, both stored exactly.
    let at = |z: f64, gap: f64, stray: f64| side([3.0, 0.0, z + gap], gap, stray, up);
    let step = 2.0_f64.powi(-14);
    for (sign, away) in [(1.0, Side::Above), (-1.0, Side::Below)] {
        for z in [0.0, 3.0, 512.0, 900.0] {
            assert_eq!(at(z, sign * 1.1 * NEAR, 0.0), Ok(away));
            assert_eq!(at(z, sign * 0.9 * NEAR, 0.0), Err(Refuse::Unsure));
            assert_eq!(at(z, sign * 1.1 * NEAR, 0.2 * NEAR), Err(Refuse::Unsure));
        }
        // At zero only the grid counts: half a step, 7.6 um, and the author's 1 um.
        assert_eq!((at(0.0, sign * 8.0e-6, 0.0), at(0.0, sign * 9.0e-6, 0.0)), (Ok(Side::Contact), Err(Refuse::Unsure)));
        assert_eq!((at(0.0, sign * 4.0e-6, 4.0e-6), at(0.0, sign * 4.0e-6, 5.0e-6)), (Ok(Side::Contact), Err(Refuse::Unsure)));
        // 900 m out one step of f32 is explained and two are not.
        assert_eq!((at(900.0, sign * step, 0.0), at(900.0, sign * 2.0 * step, 0.0)), (Ok(Side::Contact), Err(Refuse::Unsure)));
        // At a power of two the finer steps below it count.
        assert_eq!(at(512.0, sign * step, 0.0), Err(Refuse::Unsure));
    }
    assert_eq!(at(512.0, -0.5 * step, 0.0), Ok(Side::Contact));
}

/// A triangle cut off at the sides of a round prism grows a corner per side
/// before the cap, asked last, says that it lies above.
#[test]
fn the_corners_of_a_clipped_triangle_are_paid_for() {
    let side = |i: i32| (f64::from(i) * std::f64::consts::TAU / 64.0).sin_cos();
    let mut space: Vec<_> = (0..64).map(side).map(|(y, x)| ([x, y, 0.0], 1.0)).collect();
    space.push(([0.0, 0.0, 1.0], 0.0));
    let triangle = [[-9.0, -9.0, 1.0], [9.0, -9.0, 1.0], [0.0, 9.0, 1.0]];
    let run = |comparisons| reaches_into(&triangle, &space, &Budget::new(comparisons));
    assert_eq!(run(3 * space.len()), Err(Refuse::Work));
    assert_eq!(run(100_000), Ok(false));
}

#[test]
fn the_work_on_a_host_has_a_limit() {
    let host = intake::outward(&wall()).expect("a closed wall");
    let cutter = intake::cutter(&window([2.0, 3.0], [1.0, 2.0]), &wall()).expect("a closed box");
    let run = |comparisons| {
        subtract(&host[0], &cutter[0], &Budget::new(comparisons)).map(|change| change.is_some())
    };
    assert_eq!(run(100), Err(Refuse::Work));
    assert_eq!(run(100_000), Ok(true));
}
