// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::{cut_on_grid, snap, RectFastStats};
use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
use crate::Point3;

const HALF: [f64; 3] = [3.0, 0.085, 1.35];
const MEET: &str = "openings that meet differ";

type Opening = ([f64; 3], [f64; 3], usize);

/// A cut of the box `-HALF..HALF`, its lines and the bounds of the box.
fn cut(openings: &[Opening]) -> (Vec<f32>, [Vec<f64>; 3], Aabb3) {
    let host = tris_to_mesh(&box_mesh(HALF.map(|h| -h), HALF));
    let boxes: Vec<_> = openings.iter().map(|&(min, max, _)| (min, max)).collect();
    let mut lines = [const { Vec::new() }; 3];
    let mesh = cut_on_grid(&host, &host, &boxes, 0.0, &mut RectFastStats::default(), &mut lines)
        .expect("the analytic cut fires");
    (mesh.positions, lines, Aabb3::from_f32_positions(&host.positions))
}

/// The corners of the cut on the planes of the file, or why they stay on the grid.
fn placed(openings: &[Opening]) -> Result<Vec<f32>, OnGrid> {
    let (positions, lines, bounds) = cut(openings);
    let placed = OwnPlanes::of(&lines, &bounds, HALF, 1.0e-6, openings)?.place(&positions)?;
    Ok(placed.iter().map(|&c| c as f32).collect())
}

fn through(x0: f64, x1: f64, z0: f64, z1: f64) -> Opening {
    ([x0, -0.2, z0], [x1, 0.2, z1], 1)
}

/// The corners at the ends of `opening` near `z`, from one of its sides to the other.
fn near(positions: &[f32], opening: &Opening, z: f64) -> Vec<f32> {
    let inside = |p: &&[f32]| (opening.0[0] - 1.0e-4..=opening.1[0] + 1.0e-4).contains(&f64::from(p[0]));
    let close = |c: &f32| (f64::from(*c) - z).abs() < 1.0e-4;
    positions.chunks_exact(3).filter(inside).map(|p| p[2]).filter(close).collect()
}

#[test]
fn every_corner_returns_to_an_authored_plane() {
    let (x0, x1, z0, z1) = (-0.5003, 0.7001, -0.9004, 0.6002);
    let placed = placed(&[through(x0, x1, z0, z1)]).expect("nothing speaks against it");
    let authored = [vec![-3.0, x0, x1, 3.0], vec![-0.085, 0.085], vec![-1.35, z0, z1, 1.35]];
    for p in placed.chunks_exact(3) {
        for (planes, &c) in authored.iter().zip(p) {
            assert!(planes.iter().any(|&plane| plane as f32 == c), "{c} is on none of {planes:?}");
        }
    }
    for (axis, planes) in authored.iter().enumerate() {
        for &plane in planes {
            assert!(placed.chunks_exact(3).any(|p| p[axis] == plane as f32), "axis {axis}: {plane} is missing");
        }
    }
}

/// Windows that are apart keep their own sills where both round to one grid line, in
/// either order.
#[test]
fn openings_apart_keep_their_own_planes_on_one_line() {
    let line = snap(-0.4);
    let (low, high) = (line - 7.0e-6, line + 7.0e-6);
    let (a, b) = (through(-1.5, -0.5, low, 0.6), through(0.5, 1.5, high, 0.6));
    let found = [[a, b], [b, a]].map(|order| placed(&order).unwrap());
    assert_eq!(found[0], found[1]);
    for (opening, sill) in [(a, low), (b, high)] {
        let sills = near(&found[0], &opening, line);
        assert!(!sills.is_empty() && sills.iter().all(|&z| z == sill as f32), "{sills:?}");
    }
}

/// Openings side by side whose sills are the same in the file, one, two and three.
#[test]
fn openings_that_meet_and_agree_leave_the_grid_together() {
    let sill = snap(-0.4) + 5.0e-6;
    let all = [through(-1.5, -0.5, sill, 0.6), through(-0.5, 0.5, sill + 1.0e-12, 0.6), through(0.5, 1.5, sill, 0.6)];
    for count in 1..=3 {
        let placed = placed(&all[..count]).unwrap();
        for opening in &all[..count] {
            let sills = near(&placed, opening, sill);
            assert!(!sills.is_empty() && sills.iter().all(|&z| z == sill as f32), "{sills:?}");
        }
    }
}

/// One plane for two different ones, or some faces without their partners, can make a
/// wall worse than the grid does. Each of these walls stays on it as a whole.
#[test]
fn a_wall_that_cannot_take_every_plane_takes_none() {
    let line = snap(-0.4);
    let (low, high) = (line - 6.0e-6, line + 6.0e-6);
    let side = [through(-1.0, 0.0, high, 0.6), through(0.0, 1.0, low, 0.6)];
    let inside = "an opening ends just inside a face of the wall";
    let cases: [(&str, Vec<Opening>, OnGrid); 6] = [
        ("side by side", side.to_vec(), MEET),
        ("the third of a chain", vec![through(-2.0, -1.0, high, 0.6), side[0], side[1]], MEET),
        // The head of the one over the sill of the other, for half a metre.
        ("head and sill", vec![through(-2.0, 1.0, -1.0, low), through(0.5, 2.0, high, 0.6)], MEET),
        ("a corner only", vec![through(-1.0, 0.0, -1.0, low), through(0.0, 1.0, high, 0.6)], MEET),
        // 12 um apart in the file, and one line on the grid.
        ("a gap", vec![through(-1.0, snap(0.3) - 6.0e-6, -1.0, 0.6), through(snap(0.3) + 6.0e-6, 1.0, -1.0, 0.6)], MEET),
        ("a strip under the top", vec![through(-1.0, 0.0, low, HALF[2] - 1.0e-6)], inside),
    ];
    for (name, openings, reason) in cases {
        let mut turned = openings.clone();
        turned.reverse();
        assert_eq!(placed(&openings), Err(reason), "{name}");
        assert_eq!(placed(&turned), Err(reason), "{name}, the other way round");
    }
}

/// The two sides of a slit have no triangle in common, and could become one face when the
/// wall is stored again. How close they may be depends on how coarse that is.
#[test]
fn planes_that_are_too_close_keep_the_wall_on_the_grid() {
    let (_, lines, bounds) = cut(&[through(-48.0 * SNAP_GRID, 0.0, -HALF[2], HALF[2])]);
    let own = OwnPlanes::of(&lines, &bounds, HALF, 1.0e-6, &[through(-48.0 * SNAP_GRID, 0.0, -HALF[2], HALF[2])]).unwrap();
    assert_eq!(own.gap(), 46.0 * SNAP_GRID);
    // One step of the grid on each side of eight roundings, 512 m out.
    let out = |x: f64| tris_to_mesh(&box_mesh([x - 4.0, -0.1, -1.0], [x, 0.1, 1.0]));
    let (near, far) = (out(4.0), out(512.0));
    let at = 8.0 * rounding(&far);
    let gap = |gap: f64, mesh: &Mesh| Left { on_grid: mesh.clone(), volume: 1.6, gap }.compare(mesh, mesh);
    assert_eq!(gap(at - SNAP_GRID, &far), Err("two planes are too close"));
    assert_eq!(gap(at + SNAP_GRID, &far), Ok(()));
    assert_eq!(gap(SNAP_GRID, &near), Ok(()), "near the origin");
}

/// Less than 1 pm apart, but `f32` rounds one down and the other up, by 7.5 nm together.
#[test]
fn one_plane_is_one_stored_value() {
    let between = 0.093_75 - 2.0_f64.powi(-28);
    assert!(!one_plane(between - 4.0e-13, between + 4.0e-13));
    assert!(one_plane(between + 4.0e-13, 0.093_75));
    assert!(!one_plane(-6.0e-9, 3.0e-9));
}

/// Both halves of a door are one box for the cut. What they were before has to touch.
#[test]
fn joined_halves_have_to_touch_in_the_file() {
    let door = through(-0.5, 0.5, -0.9, 0.6);
    let (positions, lines, bounds) = cut(&[door]);
    let halves = |gap: f64| {
        let (mut front, mut back) = (door, door);
        front.1[1] = 0.02;
        back.0[1] = 0.02 + gap;
        [front, back]
    };
    let own = |gap: f64| OwnPlanes::of(&lines, &bounds, HALF, 1.0e-6, &halves(gap));
    assert!(own(0.0).unwrap().place(&positions).is_ok());
    for gap in [0.5e-6, -0.5e-6] {
        assert_eq!(own(gap).err(), Some("joined openings differ"));
    }
    // The same for a side that the joined box took from one of them.
    let mut halves = halves(0.0);
    halves[1].0[0] += 0.5e-6;
    assert!(OwnPlanes::of(&lines, &bounds, HALF, 1.0e-6, &halves).is_err());
}

/// Three openings whose ends the cut aligned to the middle between them, 7.625 um, which
/// rounds down to the middle of the wall. Two of the ends round up in the file, where no
/// line is. They meet each other, but not with the same sides, so nothing was joined.
#[test]
fn an_end_that_is_missing_has_to_be_joined() {
    let end = |a: f64, b: f64, c: f64| -> [Opening; 3] {
        [
            ([-2.0, -0.2, -1.0], [0.0, a, 1.0], 1),
            ([0.0, -0.2, -1.0], [1.0, b, 1.0], 1),
            ([-1.9375, c, -1.0], [0.875, 0.2, 1.0], 1),
        ]
    };
    let (_, lines, bounds) = cut(&end(7.625e-6, 7.625e-6, 7.625e-6));
    let own = end(7.25e-6, 8.0e-6, 8.0e-6);
    for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
        let openings = order.map(|i| own[i]);
        assert_eq!(OwnPlanes::of(&lines, &bounds, HALF, 1.0e-6, &openings).err(), Some("joined openings differ"), "{order:?}");
    }
}

/// The mesh of the wall is somewhere else than its box in the file.
#[test]
fn a_host_that_is_not_the_authored_box_stays_as_it_is() {
    let door = [through(-0.5, 0.5, -0.9, 0.6)];
    let (_, lines, bounds) = cut(&door);
    let off = |off: f64, rounding: f64| {
        let half = [HALF[0] + off, HALF[1], HALF[2]];
        OwnPlanes::of(&lines, &bounds, half, rounding, &door).err()
    };
    let reason = Some("the stored wall is not the box of the file");
    assert_eq!(off(0.5e-6, 1.0e-6), None);
    assert_eq!(off(2.0e-6, 1.0e-6), reason);
    // Storage far away explains more, but never more than half a grid step.
    assert_eq!(off(0.4 * SNAP_GRID, 1.0), None);
    assert_eq!(off(0.6 * SNAP_GRID, 1.0), reason);
}

#[test]
fn a_corner_on_no_line_moves_nothing() {
    let openings = [through(-0.5003, 0.7001, -0.9004, 0.6002)];
    let (mut positions, lines, bounds) = cut(&openings);
    positions[0] += (3.0 * SNAP_GRID) as f32;
    let own = OwnPlanes::of(&lines, &bounds, HALF, 1.0e-6, &openings).unwrap();
    assert_eq!(own.place(&positions), Err("a corner lies on no grid line"));
}

/// The bound holds for every corner and every turn, and is not far above what happens.
#[test]
fn a_rounding_after_any_turn_stays_below_its_bound() {
    let mut mesh = tris_to_mesh(&box_mesh([900.0, -700.0, 3.0], [1_300.0, -699.8, 6.0]));
    let bound = rounding(&mesh);
    let mut most: f64 = 0.0;
    for turn in 0..720 {
        let (sin, cos) = f64::from(turn).sin_cos();
        for p in mesh.positions.chunks_exact(3) {
            let [x, y, z] = [p[0], p[1], p[2]].map(f64::from);
            let turned = [cos * x - sin * y, sin * x + cos * y, z];
            most = most.max(turned.iter().map(|&c| (c - f64::from(c as f32)).powi(2)).sum::<f64>().sqrt());
        }
    }
    assert!(most <= bound && most > 0.3 * bound, "{most}, bound {bound}");
    mesh.origin = [1.0e6, 0.0, 0.0];
    assert!(rounding(&mesh) > bound && rounding(&mesh) < 1.001 * bound, "the origin adds what f64 rounds there");
}

/// Near the origin a corner has to stay two grid steps from a boundary, and far out nine
/// roundings and one step.
#[test]
fn the_distance_from_a_layer_grows_with_the_tolerance_of_the_split() {
    let out = |x: f64| tris_to_mesh(&box_mesh([-x, -0.125, 0.0], [x, 0.125, 3.0]));
    for (x, steps, roundings) in [(2.0, 2.0, 5.0), (1_500.0, 1.0, 9.0)] {
        let host = out(x);
        let wanted = steps * SNAP_GRID + roundings * rounding(&host);
        assert!((from_layer(&host) - wanted).abs() < 1.0e-12, "{x}: {} and {wanted}", from_layer(&host));
        // The split itself never allows more.
        let plane = crate::csg::Plane::new(Point3::new(0.0, 0.0, 0.0), crate::Vector3::new(1.0, 1.0, 1.0).normalize());
        let eps = crate::csg::ClippingProcessor::new().half_eps(&host, &plane);
        assert!(eps + SNAP_GRID < from_layer(&host), "{x}: {eps}");
    }
}

/// A triangle that two more roundings could turn over keeps the cut on the grid.
#[test]
fn a_low_triangle_keeps_the_cut_on_the_grid() {
    let strip = |height: f64| tris_to_mesh(&box_mesh([1_000.0, 0.0, 0.0], [1_001.0, 0.2, height]));
    let limit = 4.0 * rounding(&strip(1.0e-3));
    let compare = |height: f64| Left { on_grid: strip(height), volume: 0.2 * height, gap: 1.0 }.compare(&strip(height), &strip(height));
    assert_eq!(compare(0.98 * limit), Err("a triangle is too low"));
    assert_eq!(compare(1.02 * limit), Ok(()));
}

/// Only a volume that is nearer to the file takes a cut off the grid, and the same corners are
/// no difference.
#[test]
fn a_cut_leaves_the_grid_only_for_a_nearer_volume() {
    // Its volume is `x`.
    let wall = |x: f64| tris_to_mesh(&box_mesh([-x, -0.5, -0.25], [x, 0.5, 0.25]));
    let (grid, step) = (0.5, 2.0_f64.powi(-20));
    let compare = |file: f64, own: f64| {
        Left { on_grid: wall(grid), volume: file, gap: 1.0 }.compare(&wall(own), &wall(grid))
    };
    let refused = Err("the stored volume is not nearer to the file");
    // The volume of the file, that of the cut, and what is said about it.
    for (name, file, own, said) in [
        ("the file", grid + step, grid + step, Ok(())),
        ("just nearer", grid + 0.51 * step, grid + step, Ok(())),
        ("as near on the other side", grid + 0.5 * step, grid + step, refused),
        ("just further", grid + 0.49 * step, grid + step, refused),
        ("the grid is right", grid, grid + step, refused),
        ("the same corners", grid + step, grid, Ok(())),
    ] {
        assert_eq!(compare(file, own), said, "{name}");
    }
    // Far below what matters for a wall of 30 m, and above what the sum rounds.
    let long = tris_to_mesh(&box_mesh([-15.0, -0.1, -1.5], [15.0, 0.1, 1.5]));
    assert!(unsure(&long) < 1.0e-9 && unsure(&long) > (signed_volume(&long) - 30.0 * 3.0 * f64::from(0.1_f32) * 2.0).abs());
}

/// Corners added on the edges of a face across an axis stay in it. In any other face each may
/// leave it by a rounding, and one more for each boundary before.
#[test]
fn a_wall_stays_nearer_only_by_more_than_the_layers_can_take() {
    let wall = |half: f64, turned: bool| {
        let mut mesh = tris_to_mesh(&box_mesh([-5.0, -half, -1.5], [5.0, half, 1.5]));
        if turned {
            mesh.positions.chunks_exact_mut(3).for_each(|p| (p[0], p[1]) = (0.6 * p[0] - 0.8 * p[1], 0.8 * p[0] + 0.6 * p[1]));
        }
        mesh
    };
    let (grid, file) = (0.125, 0.125_007);
    // Boundaries across the length, which split the two long faces, 60 m², and the top and the
    // bottom. Or one along it, which splits the two ends, 1.5 m².
    let across = |turned: bool, count: usize| {
        let normal = if turned { crate::Vector3::new(0.6, 0.8, 0.0) } else { crate::Vector3::new(1.0, 0.0, 0.0) };
        (0..count).map(|i| Plane::new(Point3::from(normal * (i as f64 / count as f64)), normal)).collect::<Vec<_>>()
    };
    let along = [Plane::new(Point3::origin(), crate::Vector3::new(-0.8, 0.6, 0.0))];
    let [own, on_grid] = [file, grid].map(|half| wall(half, true));
    let both = rounding(&own) + rounding(&on_grid);
    assert!((loss(&own, &on_grid, &across(true, 1)) / both - 60.0).abs() < 0.01);
    assert!((loss(&own, &on_grid, &along) / both - 1.5).abs() < 0.01);
    assert_eq!(loss(&wall(file, false), &wall(grid, false), &across(false, 9)), 0.0);
    // The grid is 420 cm³ off.
    let most = (420.0e-6 / (60.0 * both)) as usize;
    let stays = |turned: bool, boundaries: usize| {
        let left = Left { on_grid: wall(grid, turned), volume: 60.0 * file, gap: 1.0 };
        left.stays_nearer(&wall(file, turned), &across(turned, boundaries)).is_ok()
    };
    assert!(stays(false, 1_000) && stays(true, most / 2) && !stays(true, 2 * most), "{most}");
}

/// Nothing but the places of the corners may differ when the two are compared.
#[test]
fn a_cut_that_is_another_surface_stays_on_the_grid() {
    let grid = tris_to_mesh(&box_mesh([-2.0, -0.125, -1.5], [2.0, 0.125, 1.5]));
    let file = tris_to_mesh(&box_mesh([-2.0, -0.124_993, -1.5], [2.0, 0.124_993, 1.5]));
    let left = Left { on_grid: grid.clone(), volume: 12.0 * 2.0 * 0.124_993, gap: 1.0 };
    let change = |change: fn(&mut Mesh)| {
        let mut own = file.clone();
        change(&mut own);
        left.compare(&own, &grid)
    };
    assert_eq!(change(|_| ()), Ok(()));
    assert_eq!(change(|own| own.indices.rotate_left(3)), Err("the wall gets other triangles"));
    assert_eq!(change(|own| own.positions[0] += 1.0e-3), Err("the stored wall does not close"));
    assert_eq!(change(|own| own.origin[0] = 1_000.0), Err("only one of the two cuts is stored about an origin"));
}
