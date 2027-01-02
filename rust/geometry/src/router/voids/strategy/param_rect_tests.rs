// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

fn host() -> RectParam {
    RectParam { r: Matrix3::identity(), center: Point3::new(10.0, 20.0, 3.0), half: [2.0, 0.085, 1.35] }
}

fn on_box(half: [f64; 3]) -> Mesh {
    tris_to_mesh(&box_mesh(half.map(|h| -h), half))
}

/// A surface that does not close with the authored corners is refused, and the cut is
/// left bit for bit as it was.
#[test]
fn corners_that_do_not_close_are_refused() {
    let grid = on_box([2.0, 0.085_006_713_867_187_5, 1.350_006_103_515_625]);
    let authored: Vec<f64> = on_box([2.0, 0.085, 1.35]).positions.iter().map(|&c| c.into()).collect();
    let mut cut = grid.clone();
    let placed = placed_cut(&mut cut, &authored, &host()).expect("the box closes");
    assert_eq!(placed.positions, on_box([2.0, 0.085, 1.35]).positions);
    assert_eq!(cut.positions, grid.positions);

    // One corner of one triangle alone tears the surface.
    let mut torn = authored;
    torn[0] += 1.0e-5;
    assert_eq!(placed_cut(&mut cut, &torn, &host()).err(), Some("the surface does not close"));
    assert_eq!(cut.positions, grid.positions);
}

/// An end that the cut moved by more than the file is exact to keeps the wall on the grid,
/// and so does a missing one, unless the next opening goes on from it with the same sides.
#[test]
fn openings_are_cut_as_authored_or_joined() {
    let slab = |x1: f64, from: f64, to: f64| -> Cutter { ([-0.5, from, -1.0], [x1, to, 1.0], 1) };
    let halves = [slab(0.5, -0.2, 0.01), slab(0.5, 0.01, 0.2)];
    let whole = [slab(0.5, -0.2, 0.2)];
    assert!(cut_as_authored(&halves, &halves, 1.0e-8));
    assert!(cut_as_authored(&halves, &whole, 1.0e-8), "joined");
    assert!(cut_as_authored(&[slab(0.5, -0.2, 0.010_000_001), halves[1]], &halves, 1.0e-8), "within what counts as the same");
    for (name, openings, cut) in [
        ("lengthened", vec![halves[0]], vec![slab(0.5, -0.2, 0.2)]),
        ("aligned", vec![slab(0.5, -0.2, 0.010_000_5)], vec![halves[0]]),
        ("joined over a gap", vec![halves[0], slab(0.5, 0.010_000_5, 0.2)], whole.to_vec()),
        ("joined with other sides", vec![halves[0], slab(0.500_000_5, 0.01, 0.2)], vec![slab(0.500_000_5, -0.2, 0.2)]),
        ("gone", halves.to_vec(), vec![halves[0]]),
    ] {
        assert!(!cut_as_authored(&openings, &cut, 1.0e-8), "{name}");
    }
}

/// Storage far from the origin explains more than storage near it.
#[test]
fn the_allowance_for_the_host_follows_its_position() {
    let near = on_box([2.0, 0.085, 1.35]);
    let mut far = near.clone();
    for c in &mut far.positions {
        *c += 50.0;
    }
    let (near, far) = (storage_rounding(&near, &host()), storage_rounding(&far, &host()));
    assert!(near > 2.0e-7 && near < 1.0e-6, "{near}");
    assert!(far > 3.8e-6 && far < 1.0e-5, "{far}");
}

/// The middle corner of a flat triangle crosses the long edge: every edge keeps its two
/// uses, so only the direction of the triangle tells.
#[test]
fn a_triangle_that_turned_over_is_noticed() {
    let at = |z: f32| [-1.0, 0.0, -1.0, 0.25, 0.0, z, 1.0, 0.0, 1.0];
    let on_grid = at(0.25 - 0.001_5);
    let mirror = Matrix3::from_diagonal(&Vector3::new(-1.0, 1.0, 1.0));
    for r in [Matrix3::identity(), mirror] {
        let good = |z: f32| {
            let placed: Vec<f32> = at(z)
                .chunks_exact(3)
                .flat_map(|p| rotate_point(&r, p[0].into(), p[1].into(), p[2].into()).map(|c| c as f32))
                .collect();
            faces_as_before(&[0, 1, 2], &on_grid, &placed, &r)
        };
        assert!(good(0.25 - 0.001_5) && good(0.25 - 0.001_494));
        assert!(!good(0.25 + 0.001_5), "the corner is past the edge");
        assert!(!good(0.25), "the corner is on the edge");
        assert!(good(0.25 - 0.000_9), "lower, and not turned over");
    }
}
