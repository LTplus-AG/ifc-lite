// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings up to 1 mrad off the wall's axes. The box cut takes them upright, and
//! the tilt it drops can be what decides between a hole and a skin. It acts on
//! that for gaps of up to 0.1 mm at each end, and leaves wider ones closed.

use super::super::super::super::geom::point_inside_mesh_agreed;
use super::super::super::super::CutterKind;
use super::*;

/// Whether there is air at `p` in the closed mesh `mesh`, or the wall.
fn air(mesh: &Mesh, p: [f64; 3]) -> bool {
    let o = mesh.origin;
    let local = Point3::new(p[0] - o[0], p[1] - o[1], p[2] - o[2]);
    !point_inside_mesh_agreed(mesh, local).expect("a closed wall")
}

const TILT: f64 = 8.0e-4;

/// Tilted so that both ends rise along x by `slope`.
fn rising(slope: f64) -> Matrix3<f64> {
    Rotation3::from_axis_angle(&Vector3::y_axis(), -slope).into_inner()
}

/// A niche from each side, beside each other along x or y and overlapping over
/// 0.7 m or more, with `web` between them where they are not tilted. Tilted by
/// [`TILT`], the floor of one rises by 0.24 mm towards the other.
fn facing_niches(along: usize, tilt: f64, web: f64) -> [Niche; 2] {
    let tilt = if along == 0 { rising(tilt) } else { Rotation3::from_axis_angle(&Vector3::x_axis(), tilt).into_inner() };
    [-1.0, 1.0].map(|side| {
        let mut center = [0.0, 0.0, 0.5 * BACK + side * (0.1 + 0.5 * web)];
        center[along] = side * 0.15;
        Niche { tilt, center, half: [0.5, 0.6, 0.1] }
    })
}

fn at_every_place(mut test: impl FnMut(&Matrix3<f64>, [f64; 3])) {
    let turned = Rotation3::from_axis_angle(&Vector3::x_axis(), 1.2).into_inner();
    for turn in [Matrix3::identity(), turned] {
        PLACES.iter().for_each(|&at| test(&turn, at));
    }
}

/// With 0.14 mm they overlap by 0.1 mm and open the wall, with 0.18 mm by 0.06 mm.
/// Cut upright they would leave a skin, so each floor goes 0.1 mm further. They
/// still overlap after rounding, wherever the wall stands.
#[test]
fn niches_that_meet_through_their_tilt_open_the_wall() {
    for (along, web) in [(0, 1.4e-4), (1, 1.4e-4), (0, 1.8e-4), (1, 1.8e-4)] {
        let [front, back] = facing_niches(along, TILT, web);
        at_every_place(|turn, at| {
            for pair in [[front, back], [back, front]] {
                let out = cut_boxes(turn, at, HALF, &pair).expect("cut");
                let past = 1.0e-4 - 0.5 * web;
                compare(&out, at, &[0.0, 0.5 * BACK - past, 0.5 * BACK + past, BACK], BACK);
            }
        });
    }
}

/// 0.1 mm further, the floors are not quite there, but on the same grid plane.
/// They do meet. At 10 m, rounding in f64 makes 0.2 mm a little more.
#[test]
fn niches_that_meet_through_their_tilt_and_the_grid_open_the_wall() {
    for web in [2.0e-4, 2.1e-4] {
        let pair = facing_niches(0, TILT, web);
        for at in [[0.0; 3], [0.0, 0.0, 10.0]] {
            let out = cut_boxes(&Matrix3::identity(), at, HALF, &pair).expect("cut");
            compare(&out, at, &[0.0, 0.5 * BACK, BACK], BACK);
        }
    }
}

/// Run all cutting stages, with the boxes around the tilted openings that they
/// would get.
fn run_all_stages(half: [f64; 3], boxes: &[Niche]) -> Mesh {
    let (wall, mut ctx) = wall_with(&Matrix3::identity(), [0.0; 3], half, boxes);
    let param = ctx.param.as_ref().expect("boxes");
    ctx.openings = param.openings.iter()
        .map(|o| {
            let half = o.r.abs() * Vector3::from(o.half);
            CutterKind::Rectangular(o.center - half, o.center + half, Some(Vector3::z()))
        })
        .collect();
    ctx.merged_openings = ctx.openings.clone();
    GeometryRouter::new().apply_void_context(wall, &ctx, 1)
}

/// The pair at the bottom meets, the pair at the top keeps 0.36 mm of wall. In
/// both, the boxes around the openings overlap.
#[test]
fn a_pair_that_meets_does_not_open_another_pair_in_the_same_wall() {
    let moved = |mut niche: Niche, y: f64| {
        niche.center[1] += y;
        niche
    };
    let bottom = facing_niches(0, TILT, 1.4e-4).map(|n| moved(n, -0.8));
    let top = facing_niches(0, TILT, 6.0e-4).map(|n| moved(n, 0.8));
    let all = [bottom[0], top[0], bottom[1], top[1]];
    for (a, b, c) in (0..64).map(|i| (i / 16, i / 4 % 4, i % 4)).filter(|&(a, b, c)| a != b && b != c && a != c) {
        let out = run_all_stages(HALF, &[all[a], all[b], all[c], all[6 - a - b - c]]);
        assert!(crate::exact_topology::strict_closed_mesh(&out));
        assert!(air(&out, [0.0, -0.8, 0.5 * BACK]), "the pair that meets, order {a} {b} {c}");
        assert!(!air(&out, [0.0, 0.8, 0.5 * BACK]), "the pair that does not, order {a} {b} {c}");
    }
}

/// The wall after all stages, which must be closed, and the volume they took.
fn finished(boxes: &[Niche]) -> (Mesh, f64) {
    let out = run_all_stages(HALF, boxes);
    assert!(crate::exact_topology::strict_closed_mesh(&out));
    let corner = |i: u32| Vector3::from_fn(|k, _| f64::from(out.positions[3 * i as usize + k]));
    let volume: f64 = out.indices.chunks_exact(3)
        .map(|t| corner(t[0]).cross(&corner(t[1])).dot(&corner(t[2])) / 6.0)
        .sum();
    (out, 8.0 * HALF.iter().product::<f64>() - volume)
}

/// One niche from the front meets two from the back, 0.14 and 0.11 mm away. In the
/// file they take 0.32975 m³. The later stages cut this wall, with and without this
/// change: the box around each tilted opening, 0.54 l more.
#[test]
fn one_niche_meets_two_others_through_the_tilt() {
    let [front, back] = facing_niches(0, TILT, 1.4e-4);
    let half = [0.5, 0.25, 0.1];
    let near = Niche { center: [back.center[0], 0.3, back.center[2]], half, ..back };
    let far = Niche { center: [back.center[0], -0.3, back.center[2] - 3.0e-5], half, ..back };
    for boxes in [[front, near, far], [far, near, front], [near, front, far]] {
        let (out, removed) = finished(&boxes);
        assert!(air(&out, [0.0, 0.3, 0.5 * BACK]) && air(&out, [0.0, -0.3, 0.5 * BACK]));
        assert!(!air(&out, [0.0, 0.0, 0.5 * BACK + 0.01]), "the wall between the two");
        assert!((removed - 0.32975).abs() < 6.0e-4, "took {removed} m³");
    }
}

/// Moving a floor towards the niche it meets would open the wall towards the
/// third one, which it does not meet.
#[test]
fn a_floor_that_would_move_into_a_third_niche_is_left_to_the_later_stages() {
    let [front, back] = facing_niches(0, TILT, 1.4e-4);
    let meets = Niche { center: [back.center[0], 0.3, back.center[2]], half: [0.5, 0.25, 0.1], ..back };
    let floor = 0.5 * (BACK - 1.4e-4) + 5.0e-5;
    let third = Niche { tilt: Matrix3::identity(), center: [-0.7, -0.3, floor + 0.1], half: [0.3, 0.25, 0.1] };
    assert!(cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &[front, third]).is_some(), "they do not meet");
    for boxes in [[front, meets, third], [third, meets, front]] {
        assert!(cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &boxes).is_none());
    }
}

/// Upright they are apart by 0.1 mm along x and 0.14 mm in depth, and meet at one
/// corner. No side of an opening moves, so the wall stays closed.
#[test]
fn niches_that_meet_at_a_corner_keep_the_wall_between_them() {
    let [front, back] = facing_niches(0, TILT, 1.4e-4);
    let at_corner = |niche: Niche, side: f64| {
        let tilt = Rotation3::from_axis_angle(&Vector3::z_axis(), -side * 6.0e-4).into_inner() * niche.tilt;
        Niche { tilt, center: [side * 0.50005, 0.0, niche.center[2]], ..niche }
    };
    check_web(&[at_corner(front, -1.0), at_corner(back, 1.0)], 1.4e-4);
}

/// Two openings through the wall with 2 mm between them. Tilted towards each
/// other, their boxes meet 1.1 m beyond the wall.
#[test]
fn openings_that_meet_only_beyond_the_face_keep_the_wall_between_them() {
    let pair = [-1.0, 1.0]
        .map(|side: f64| Niche { tilt: rising(side * TILT), center: [side * 0.501, 0.0, 0.5 * BACK], half: [0.5, 0.6, 1.5] });
    let out = cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &pair).expect("cut");
    assert!(!air(&out.mesh, [0.0, 0.0, 0.5 * BACK]), "the wall between them");
    compare(&out, [0.0; 3], &[0.0, BACK], 2.0 * BACK);
}

/// Both niches run 19 mm past the end of the wall. There they meet, in the wall
/// they are 0.02 mm apart or more.
#[test]
fn niches_that_meet_only_beyond_the_end_of_the_wall_keep_it_closed() {
    let web = 4.0e-5;
    let pair = [-1.0, 1.0].map(|side: f64| Niche {
        tilt: rising(-side * TILT),
        center: [HALF[0] - 0.011, 0.0, 0.5 * BACK + side * (0.1 + 0.5 * web)],
        half: [0.03, 0.6, 0.1],
    });
    let out = cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &pair).expect("cut");
    assert_eq!(out.levels.len(), 4, "{:?}", out.levels);
}

/// Tilted against each other they meet over a part of their width only, where x is
/// over 0.1 m. In the file they take 0.35963 and 0.35969 m³. The wall opens over all
/// the width, with and without this change, which takes 0.37 and 0.31 l too much.
#[test]
fn niches_that_meet_over_a_part_of_their_width() {
    for web in [1.5e-4, 5.0e-5] {
        let pair = [-1.0, 1.0].map(|side: f64| Niche {
            tilt: rising(-side * TILT),
            center: [0.0, 0.0, 0.5 * BACK + side * (0.1 + 0.5 * web)],
            half: [0.5, 0.6, 0.1],
        });
        let (out, removed) = finished(&pair);
        assert!(air(&out, [0.4, 0.0, 0.5 * BACK]), "where they meet");
        assert!((removed - MOUTH * BACK).abs() <= SURFACE * GRID, "took {removed} m³");
    }
}

/// The wall keeps `web` between the pair, wherever it stands.
fn check_web(pair: &[Niche; 2], web: f64) {
    at_every_place(|turn, at| {
        let out = cut_boxes(turn, at, HALF, pair).expect("cut");
        let floors = [0.5 * (BACK - web), 0.5 * (BACK + web)];
        compare(&out, at, &[0.0, floors[0], floors[1], BACK], BACK - web);
    });
}

#[test]
fn the_same_niches_without_tilt_keep_the_wall_between_them() {
    for along in [0, 1] {
        check_web(&facing_niches(along, 0.0, 1.4e-4), 1.4e-4);
    }
}

/// The tilt leaves 0.06 mm of 0.18 and of 0.3 mm, and 0.36 mm of 0.6 mm. The later
/// stages can cut the box around a tilted opening, which would open the wall.
#[test]
fn tilted_niches_that_do_not_meet_keep_the_wall_between_them() {
    for (tilt, web) in [(0.5 * TILT, 1.8e-4), (TILT, 3.0e-4), (TILT, 6.0e-4), (TILT, 2.0e-3)] {
        for along in [0, 1] {
            check_web(&facing_niches(along, tilt, web), web);
        }
    }
}

/// One opening whose ends rise by `slope` along its width of 1 m.
fn tilted(slope: f64, from: f64, to: f64) -> Niche {
    Niche { tilt: rising(slope), center: [0.0, 0.0, 0.5 * (from + to)], half: [0.5, 0.6, 0.5 * (to - from)] }
}

fn cut_tilted(slope: f64, from: f64, to: f64) -> Option<Outcome> {
    cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &[tilted(slope, from, to)])
}

/// The skin that is left at either face where an opening ends `skin` short of it.
fn check_skin(slope: f64, skin: f64) {
    let back = BACK - skin;
    compare(&cut_tilted(slope, -0.1, back).expect("cut"), [0.0; 3], &[0.0, back, BACK], back);
    compare(&cut_tilted(slope, skin, 0.4).expect("cut"), [0.0; 3], &[0.0, skin, BACK], back);
}

#[test]
fn a_tilted_end_that_reaches_the_face_opens_the_wall() {
    for (from, to) in [(-0.1, BACK - 9.0e-5), (9.0e-5, 0.4), (-0.1, 0.4)] {
        compare(&cut_tilted(TILT, from, to).expect("cut"), [0.0; 3], &[0.0, BACK], BACK);
    }
}

/// 0.1 mm further, an end 0.105 mm short of the face is on the same grid plane. One
/// 0.12 mm short is a grid step away, too near for this stage.
#[test]
fn a_tilted_end_that_reaches_the_face_through_the_grid() {
    for (from, to) in [(-0.1, BACK - 1.05e-4), (1.05e-4, 0.4)] {
        compare(&cut_tilted(TILT, from, to).expect("cut"), [0.0; 3], &[0.0, BACK], BACK);
    }
    for (from, to) in [(-0.1, BACK - 1.2e-4), (1.2e-4, 0.4)] {
        assert!(cut_tilted(TILT, from, to).is_none());
    }
}

/// The tilt moves the end by up to 0.4 mm, and by 0.04 mm in the last case.
#[test]
fn a_tilted_end_that_stays_inside_the_wall_leaves_the_skin() {
    for (slope, skin) in [(TILT, 6.0e-4), (TILT, 1.0e-3), (0.1 * TILT, 9.0e-5)] {
        check_skin(slope, skin);
    }
}

/// These do meet, or reach the face, but the ends would have to move by more than
/// 0.1 mm. A tilted end gets there with a part of it, and all of it would move.
#[test]
fn a_gap_wider_than_the_margin_stays_closed() {
    check_skin(TILT, 1.3e-4);
    check_skin(TILT, 3.0e-4);
    for along in [0, 1] {
        check_web(&facing_niches(along, TILT, 2.2e-4), 2.2e-4);
    }
}

/// A recess 3 m wide with 1.1 mm of wall behind it. Its floor comes out of the
/// wall over the last 0.13 m only.
#[test]
fn a_wide_recess_that_breaks_out_at_one_side_keeps_its_skin() {
    let back = BACK - 1.1e-3;
    let recess =
        Niche { tilt: rising(TILT), center: [0.0, 0.0, 0.5 * (back - 0.1)], half: [1.5, 0.6, 0.5 * (back + 0.1)] };
    let out = cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &[recess]).expect("cut");
    assert!(!air(&out.mesh, [0.0, 0.0, 0.2995]), "the skin");
    compare(&out, [0.0; 3], &[0.0, back, BACK], 3.0 * back);
}

/// In a wall 150 m long, planes two grid steps apart are too near for this stage.
/// The later ones open what these openings meet or reach; in the short wall of
/// `a_gap_wider_than_the_margin_stays_closed` they stay closed.
#[test]
fn a_long_wall_leaves_more_to_the_later_stages() {
    let long = [75.0, HALF[1], HALF[2]];
    let pair = facing_niches(1, TILT, 2.2e-4);
    assert!(cut_boxes(&Matrix3::identity(), [0.0; 3], long, &pair).is_none());
    assert!(air(&run_all_stages(long, &pair), [0.0, 0.0, 0.5 * BACK]));

    for (from, to) in [(-0.1, BACK - 1.3e-4), (1.3e-4, 0.4)] {
        let opening = tilted(TILT, from, to);
        assert!(cut_boxes(&Matrix3::identity(), [0.0; 3], long, &[opening]).is_none());
    }
}

/// More openings than this stage takes go on before every pair is looked at.
#[test]
fn a_wall_with_129_openings_is_left_to_the_later_stages() {
    let niches: Vec<Niche> = (0..129)
        .map(|i| {
            let (column, row) = (f64::from(i % 16), f64::from(i / 16));
            Niche { tilt: rising(TILT), center: [-1.8 + 0.24 * column, -1.2 + 0.3 * row, 0.05], half: [0.05, 0.05, 0.1] }
        })
        .collect();
    assert!(cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &niches[..128]).is_some());
    assert!(cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &niches).is_none());
}
