// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where the box cut puts the floor of a niche. Each end of an opening was once
//! moved by 0.1 mm, also an end inside the wall, so every niche was too deep.

use super::super::super::geom::point_inside_mesh_agreed;
use super::super::super::{CutterKind, GeometryRouter, ParamRectCut, RectParam};
use super::super::VoidContext;
use super::*;
use nalgebra::{Matrix3, Rotation3, Vector3};

#[path = "param_rect_tilt_tests.rs"]
mod tilt;

/// Thickness of the wall along its own z, from z = 0.
const BACK: f64 = 0.3;
/// The wall is 4 x 3 m.
const HALF: [f64; 3] = [2.0, 1.5, 0.5 * BACK];
/// Every opening is 1 x 1.2 m.
const MOUTH: f64 = 1.2;
/// How far the kernel's grid moves a face: half a step of 15.3 µm.
const GRID: f64 = 7.7e-6;
/// More than the surface of any wall here, in m².
const SURFACE: f64 = 34.0;

/// Where the wall's front corner stands. At 512 m f32 storage is 0.06 mm coarse.
const PLACES: [[f64; 3]; 4] =
    [[0.0; 3], [512.0, 0.0, 0.0], [0.0, 0.0, 512.0], [-812.37, 640.11, 97.003]];

/// Beyond [`PLACES`], where storage moves a face by as much as a thin skin.
const FAR: [[f64; 3]; 4] =
    [[0.0, 0.0, 2_048.000_15], [0.0, 0.0, 1_024.000_062], [1_024.0, 0.0, 0.0], [0.0, 2_048.0, 0.0]];

/// How far storing the wall at `at` in f32 can move a face of it: half a step
/// of each coordinate, all in one direction at worst.
fn storage(at: [f64; 3]) -> f64 {
    at.iter().map(|c| 0.5 * (c.abs() + 5.0) * f64::from(f32::EPSILON)).sum()
}

/// What the stage made of the wall with openings between the given depths: the
/// volume it took, and the depths at which the result has vertices.
struct Outcome {
    removed: f64,
    levels: Vec<f64>,
    mesh: Mesh,
}

fn cut(turn: &Matrix3<f64>, at: [f64; 3], depths: &[(f64, f64)]) -> Option<Outcome> {
    let boxes: Vec<Niche> = depths.iter()
        .map(|&(from, to)| Niche {
            tilt: Matrix3::identity(),
            center: [0.3, -0.2, (from + to) * 0.5],
            half: [0.5, 0.6, (to - from) * 0.5],
        })
        .collect();
    cut_boxes(turn, at, HALF, &boxes)
}

/// A box in the wall's axes, `center` measured from the middle of its front.
#[derive(Clone, Copy)]
struct Niche {
    tilt: Matrix3<f64>,
    center: [f64; 3],
    half: [f64; 3],
}

/// The wall of half size `half`, and its openings for the box cut.
fn wall_with(turn: &Matrix3<f64>, at: [f64; 3], half: [f64; 3], boxes: &[Niche]) -> (Mesh, VoidContext) {
    let at = Vector3::from(at);
    let place = |x: f64, y: f64, z: f64| Point3::from(at + turn * Vector3::new(x, y, z));
    let center = place(0.0, 0.0, half[2]);
    let corner = Point3::from(half);
    let upright = GeometryRouter::make_box_mesh(Point3::from(-corner.coords), corner);
    let mut wall = rotate_mesh_from_frame(&upright, turn, &Point3::origin());
    for p in wall.positions.chunks_exact_mut(3) {
        for k in 0..3 {
            p[k] = (f64::from(p[k]) + center[k]) as f32;
        }
    }
    let openings = boxes.iter().map(|b| RectParam {
        r: turn * b.tilt,
        center: place(b.center[0], b.center[1], b.center[2]),
        half: b.half,
    });
    let ctx = VoidContext {
        merged_openings: Vec::new(),
        openings: Vec::new(),
        param: Some(ParamRectCut {
            host: RectParam { r: *turn, center, half },
            openings: openings.collect(),
        }),
        bool2d: None,
    };
    (wall, ctx)
}

fn cut_boxes(turn: &Matrix3<f64>, at: [f64; 3], half: [f64; 3], boxes: &[Niche]) -> Option<Outcome> {
    let (wall, ctx) = wall_with(turn, at, half, boxes);
    let out = GeometryRouter::new().try_param_rect_cut(&wall, &ctx)?;
    assert!(crate::exact_topology::strict_closed_mesh(&out));

    let axis = turn * Vector3::z();
    let points: Vec<Vector3<f64>> = out.positions.chunks_exact(3)
        .map(|p| Vector3::from_fn(|k, _| f64::from(p[k]) + (out.origin[k] - at[k])))
        .collect();
    let volume: f64 = out.indices.chunks_exact(3)
        .map(|t| points[t[0] as usize].cross(&points[t[1] as usize]).dot(&points[t[2] as usize]) / 6.0)
        .sum();
    let mut levels: Vec<f64> = points.iter().map(|p| p.dot(&axis)).collect();
    levels.sort_by(f64::total_cmp);
    levels.dedup_by(|a, b| (*a - *b).abs() < 1.0e-6);
    Some(Outcome { removed: 8.0 * half.iter().product::<f64>() - volume, levels, mesh: out })
}

/// Whether there is air at `p` in the closed mesh `mesh`, or the wall.
fn air(mesh: &Mesh, p: [f64; 3]) -> bool {
    let o = mesh.origin;
    let local = Point3::new(p[0] - o[0], p[1] - o[1], p[2] - o[2]);
    !point_inside_mesh_agreed(mesh, local).expect("a closed wall")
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

/// Cut the wall as it stands and turned, near the origin and far from it, with
/// the openings in either order, and compare with the exact result.
fn check(depths: &[(f64, f64)], levels: &[f64], removed_depth: f64) {
    check_at(&PLACES, depths, levels, removed_depth);
}

fn check_at(places: &[[f64; 3]], depths: &[(f64, f64)], levels: &[f64], removed_depth: f64) {
    let turned = Rotation3::from_axis_angle(&Vector3::x_axis(), 1.2)
        * Rotation3::from_axis_angle(&Vector3::z_axis(), 0.6435);
    let backwards: Vec<(f64, f64)> = depths.iter().rev().copied().collect();
    for (turn, at) in [Matrix3::identity(), turned.into_inner()].iter().flat_map(|t| places.iter().map(move |&at| (t, at))) {
        for depths in [depths, &backwards] {
            let Some(out) = cut(turn, at, depths) else {
                // Turned and out there, the corners of one face are stored 0.104 mm
                // apart. That is no box any more, and the wall is left alone.
                assert!(*turn != Matrix3::identity() && at == FAR[0], "no cut at {at:?}");
                continue;
            };
            compare(&out, at, levels, removed_depth);
        }
    }
}

fn compare(out: &Outcome, at: [f64; 3], levels: &[f64], removed_depth: f64) {
    assert_eq!(out.levels.len(), levels.len(), "at {at:?}: {:?}", out.levels);
    let face = GRID + storage(at);
    for (got, want) in out.levels.iter().zip(levels) {
        assert!((got - want).abs() <= face, "at {at:?}: a face at {got} instead of {want}");
    }
    let want = MOUTH * removed_depth;
    assert!((out.removed - want).abs() <= SURFACE * face, "at {at:?}: took {} m³ instead of {want}", out.removed);
}

#[test]
fn a_niche_from_the_front_is_as_deep_as_authored() {
    check(&[(-0.1, 0.13)], &[0.0, 0.13, BACK], 0.13);
}

#[test]
fn a_niche_from_the_back_is_as_deep_as_authored() {
    check(&[(0.17, 0.4)], &[0.0, 0.17, BACK], BACK - 0.17);
}

#[test]
fn a_niche_that_starts_on_the_face_leaves_no_skin_and_keeps_its_depth() {
    check(&[(0.0, 0.13)], &[0.0, 0.13, BACK], 0.13);
    // 40 µm short of the face is what rounding can do, not a skin.
    check(&[(4.0e-5, 0.13)], &[0.0, 0.13, BACK], 0.13);
}

#[test]
fn niches_from_both_sides_keep_the_wall_between_them() {
    check(&[(-0.1, 0.13), (0.17, 0.4)], &[0.0, 0.13, 0.17, BACK], BACK - 0.04);
    // 0.15 mm of wall is thin, but it is there. The old margins cut it open.
    check(&[(-0.1, 0.13), (0.13015, 0.4)], &[0.0, 0.13, 0.13015, BACK], BACK - 0.00015);
}

/// The band in which an end counts as on the face grew with the distance from
/// the origin: at 512 m this niche went through the wall.
#[test]
fn a_thin_skin_stays_wherever_the_wall_stands() {
    check(&[(-0.1, BACK - 0.00018)], &[0.0, BACK - 0.00018, BACK], BACK - 0.00018);
    check(&[(0.0001, 0.4)], &[0.0, 0.0001, BACK], BACK - 0.0001);
}

/// The limit for a web between two openings is one step of the kernel grid,
/// 15.3 µm. A thicker web is kept, or the cut is left to the exact kernel; a
/// thinner one may also vanish, but the answer is the same at every place and
/// in either order.
#[test]
fn a_web_over_one_grid_step_never_opens_the_wall() {
    let mut kept = 0;
    for shift in (0..32).map(|i| f64::from(i) * 1.0e-6) {
        for web in [8.0e-6, 16.0e-6, 31.0e-6] {
            let (front, back) = ((-0.1, 0.13 + shift), (0.13 + shift + web, 0.4));
            let levels = |at, depths: &[(f64, f64)]| {
                cut(&Matrix3::identity(), at, depths).map(|out| out.levels.len())
            };
            let first = levels(PLACES[0], &[front, back]);
            for at in PLACES {
                assert_eq!(levels(at, &[front, back]), first, "{shift} {web} at {at:?}");
                assert_eq!(levels(at, &[back, front]), first, "{shift} {web} at {at:?}, reversed");
            }
            match first {
                None => assert!(web < 30.6e-6, "two steps are enough for the box cut"),
                Some(2) => assert!(web < 15.3e-6, "a web of {web} m vanished"),
                Some(found) => {
                    assert_eq!(found, 4, "{shift} {web}");
                    kept += 1;
                }
            }
        }
    }
    assert!(kept >= 32);
}

/// 0.08 mm is more than rounding can do, so the file means it. The old margin of
/// 0.1 mm went through. Far out, storage alone moves the face by as much: at the
/// first two of [`FAR`] the stored front is 0.094 and 0.060 mm inside the wall.
#[test]
fn a_skin_over_the_flush_band_stays() {
    let places: Vec<[f64; 3]> = PLACES.into_iter().chain(FAR).collect();
    for skin in [8.0e-5, 6.3e-5] {
        let back = BACK - skin;
        check_at(&places, &[(-0.1, back)], &[0.0, back, BACK], back);
        check_at(&places, &[(skin, 0.4)], &[0.0, skin, BACK], back);
        check_at(&places, &[(skin, 0.12), (0.17, 0.4)], &[0.0, skin, 0.12, 0.17, BACK], 0.12 - skin + BACK - 0.17);
    }
}

/// Two boxes of [`MOUTH`] m², the second one `aside` along x.
fn boxes_at(depths: [(f64, f64); 2], aside: f64) -> [Niche; 2] {
    [(0.0, depths[0]), (aside, depths[1])].map(|(x, (from, to))| Niche {
        tilt: Matrix3::identity(),
        center: [x - 0.5, 0.0, 0.5 * (from + to)],
        half: [0.5, 0.6, 0.5 * (to - from)],
    })
}

/// Nothing is left between them, also where only the grid closes the gap. This
/// stage leaves them to the later ones, which open the wall.
#[test]
fn niches_that_meet_open_the_wall() {
    for gap in [0.0, 5.0e-6, -5.0e-6, -5.0e-5] {
        let [front, back] = boxes_at([(-0.1, 0.13), (0.13 + gap, 0.4)], 0.2);
        for pair in [[front, back], [back, front]] {
            assert!(cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &pair).is_none(), "{gap}");
            let (out, removed) = finished(&pair);
            assert!(air(&out, [-0.4, 0.0, 0.13]), "where they meet, {gap}");
            // 0.8 m wide through the wall, and 0.2 m of each niche beside that.
            let want = MOUTH * (0.8 * BACK + 0.2 * 0.13 + 0.2 * (BACK - 0.13 - gap));
            assert!((removed - want).abs() <= SURFACE * GRID, "{gap}: took {removed} m³ instead of {want}");
        }
    }
}

/// Beside each other, or with an edge in common, two boxes do not touch in depth.
#[test]
fn boxes_that_meet_beside_each_other_stay_with_this_stage() {
    for (depths, taken) in [([(-0.1, 0.4), (-0.1, 0.4)], 2.0), ([(-0.3, 0.0), (0.0, 0.4)], 1.0)] {
        let [a, b] = boxes_at(depths, 1.0);
        for pair in [[a, b], [b, a]] {
            let out = cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, &pair).expect("cut");
            compare(&out, [0.0; 3], &[0.0, BACK], taken * BACK);
        }
    }
}

#[test]
fn an_opening_flush_with_both_faces_leaves_no_skin() {
    check(&[(0.0, BACK)], &[0.0, BACK], BACK);
    check(&[(4.0e-5, BACK - 4.0e-5)], &[0.0, BACK], BACK);
}

#[test]
fn an_opening_that_only_touches_a_face_cuts_nothing() {
    let turned = Rotation3::from_axis_angle(&Vector3::x_axis(), 1.2).into_inner();
    for (turn, at) in [Matrix3::identity(), turned].iter().flat_map(|t| PLACES.map(|at| (t, at))) {
        for depth in [(-0.2, 0.0), (BACK, 0.5)] {
            assert!(cut(turn, at, &[depth]).is_none(), "{depth:?} at {at:?}");
        }
    }
}

/// A wall with a door, and a box that only touches a face elsewhere: volume and
/// surface are those of the wall with the door alone. The box once cut 0.1 mm deep.
#[test]
fn a_box_that_only_touches_a_face_changes_neither_volume_nor_surface() {
    let surface = |m: &Mesh| -> f64 {
        let corner = |i: u32| Vector3::from_fn(|k, _| f64::from(m.positions[3 * i as usize + k]));
        m.indices.chunks_exact(3)
            .map(|t| (corner(t[1]) - corner(t[0])).cross(&(corner(t[2]) - corner(t[0]))).norm() / 2.0)
            .sum()
    };
    let stage = |boxes: &[Niche]| {
        let out = cut_boxes(&Matrix3::identity(), [0.0; 3], HALF, boxes).expect("cut");
        (surface(&out.mesh), out.removed)
    };
    let wall = |boxes: &[Niche]| {
        let (out, removed) = finished(boxes);
        (surface(&out), removed)
    };
    for outside in [(-0.3, 0.0), (BACK, 0.6)] {
        let [door, other] = boxes_at([(-0.1, 0.4), outside], 1.5);
        for (name, got, want) in [
            ("stage", stage(&[door, other]), stage(&[door])),
            ("stage, swapped", stage(&[other, door]), stage(&[door])),
            ("wall", wall(&[door, other]), wall(&[door])),
            ("wall, swapped", wall(&[other, door]), wall(&[door])),
        ] {
            let (area, volume) = (got.0 - want.0, got.1 - want.1);
            assert!(area.abs() < 1.0e-6 && volume.abs() < 1.0e-6, "{name}, {outside:?}: {area} m², {volume} m³");
        }
    }
}

/// The wall and the recesses of #14843: 1.5 x 0.2 x 1.5 m, 1 x 1 m, from the outer
/// face. Rounding the wall and the floor to the grid explains 0.035 l. The floor
/// used to lie 0.1 mm too deep, which took 0.07 to 0.08 l too much.
#[test]
fn a_recess_of_12_and_of_50_mm_takes_its_calculated_volume() {
    for depth in [0.012, 0.05] {
        let recess =
            Niche { tilt: Matrix3::identity(), center: [0.0, 0.0, 0.5 * depth], half: [0.5, 0.5, 0.5 * depth] };
        let out = cut_boxes(&Matrix3::identity(), [0.0; 3], [0.75, 0.75, 0.1], &[recess]).expect("cut");
        assert!((out.removed - depth).abs() < 5.0e-5, "took {} m³ instead of {depth}", out.removed);
    }
}
