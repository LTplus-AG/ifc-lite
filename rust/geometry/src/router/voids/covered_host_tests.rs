// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::router::voids::frame_snap::closed_and_consistently_wound;
use crate::router::voids::geom::mesh_is_closed_exact;
use crate::{Point2, Profile2D, Vector3};

fn covers(host: &Mesh, authored: &Mesh, opening: &Mesh) -> bool {
    opening_covers_host(host, authored, opening, opening.bounds())
}

fn is_box(mesh: &Mesh) -> bool {
    let (min, max) = mesh.bounds();
    fills_its_bounds(mesh, [min.x, min.y, min.z, max.x, max.y, max.z])
}

/// A 25 mm panel whose lower face stands at `y`, as the router hands it over: snapped to
/// the kernel grid, and as authored. The opening ends `short` metres before its upper face.
fn panel_and_opening(y: f64, short: f64) -> [Mesh; 3] {
    let solid = |min: [f64; 3], max: [f64; 3], place: fn(f64) -> f64| {
        crate::GeometryRouter::make_box_mesh(Point3::from(min.map(place)), Point3::from(max.map(place)))
    };
    let single = |c: f64| f64::from(c as f32);
    let (low, high) = ([0.0, y, 0.0], [5.07, y + 0.025, 2.39]);
    [
        solid(low, high, |c| crate::kernel::mesh_bridge::snap(f64::from(c as f32))),
        solid(low, high, single),
        solid([0.0, y - 0.05, 0.0], [5.07, y + 0.025 - short, 2.39], single),
    ]
}

/// #14594: at 43.9775 m the panel's face lies halfway between two grid planes, so the
/// snap moves it half a cell off the opening's face, and half a cell back ends on it.
#[test]
fn an_opening_covers_a_panel_whose_face_snapped_half_a_cell_away_14594() {
    let half_cell = crate::kernel::mesh_bridge::SNAP_GRID * 0.5;
    let [panel, authored, opening] = panel_and_opening(43.9525, 0.0);
    let gap = f64::from(panel.bounds().1.y) - f64::from(opening.bounds().1.y);
    assert_eq!(gap, half_cell, "premise: a tie between two grid planes");
    assert!(!opening_engulfs_host_solid(&panel, &opening), "premise: the snapped panel alone hides it");
    assert!(covers(&panel, &authored, &opening));
    let near = 0.475 + half_cell; // A tie close to the origin.
    for y in [0.0, near, 33.0, 44.0, 50.0, 60.0, 70.0, 100.0, 200.0, 1.0e3, 1.0e4, 1.0e5] {
        for y in [y, -y] {
            let [panel, authored, opening] = panel_and_opening(y, 0.0);
            assert!(covers(&panel, &authored, &opening), "{y} m from the origin");
        }
    }
}

/// Two placements of one face can round to neighbouring f32, on top of the snap.
#[test]
fn an_opening_one_f32_step_short_of_the_panel_still_covers_it_14594() {
    for y in [1.0, 10.0, 33.0, 43.9525, 63.0] {
        let [panel, authored, mut opening] = panel_and_opening(y, 0.0);
        let face = opening.bounds().1.y;
        for p in opening.positions.chunks_exact_mut(3).filter(|p| p[1] == face) {
            p[1] = face.next_down();
        }
        assert!(covers(&panel, &authored, &opening), "{y} m from the origin");
    }
}

/// An opening that ends one whole grid cell before the authored face leaves a real strip,
/// also where the snap moved the panel's face half or a quarter of a cell towards it.
#[test]
fn a_strip_of_one_authored_grid_cell_is_not_swallowed_14594() {
    let cell = crate::kernel::mesh_bridge::SNAP_GRID;
    let (tie, quarter) = (-90.0 + 0.5 * cell, 40.0 + 0.25 * cell);
    for (face, left) in [(tie, 0.5), (quarter, 0.75)] {
        let [panel, _, opening] = panel_and_opening(face - 0.025, cell);
        let gap = f64::from(panel.bounds().1.y) - f64::from(opening.bounds().1.y);
        assert_eq!(gap, left * cell, "premise: the snap moved the face towards the opening");
    }
    let mut swallowed = Vec::new();
    for whole in [0.0, 1.0, 32.0, 40.0, 43.0, 64.0, 90.0, 100.0, 127.0] {
        for (sign, part) in [1.0, -1.0].into_iter().flat_map(|s| [0.0, 0.25, 0.5, 0.75].map(|p| (s, p))) {
            let face = sign * whole + part * cell;
            let [panel, authored, opening] = panel_and_opening(face - 0.025, cell);
            let strip = f64::from(authored.bounds().1.y) - f64::from(opening.bounds().1.y);
            // From 64 m on, f32 does not hold a quarter of a cell.
            if strip >= cell && covers(&panel, &authored, &opening) {
                swallowed.push((sign * whole, part));
            }
        }
    }
    assert!(swallowed.is_empty(), "strips swallowed at (metres, cells): {swallowed:?}");
}

#[test]
fn an_opening_that_leaves_a_thin_strip_covers_nothing() {
    let strips = [(0.0, 1.0e-4), (33.0, 1.0e-4), (43.9525, 1.0e-4), (100.0, 1.0e-4), (1.0e3, 1.0e-3), (1.0e4, 5.0e-3)];
    for (y, strip) in strips {
        let [panel, authored, opening] = panel_and_opening(y, strip);
        assert!(!covers(&panel, &authored, &opening), "{strip} m strip, {y} m from the origin");
    }
}

/// The opening of [`panel_and_opening`] at 43.9525 m, reaching past the panel's ends, with a
/// notch from below at X 1 to 2 up to `y`.
fn notched_opening(y: f64) -> Mesh {
    let (low, high) = (43.9025, 43.9775);
    let ring = [[-1.0, low], [1.0, low], [1.0, y], [2.0, y], [2.0, low], [6.0, low], [6.0, high], [-1.0, high]];
    let profile = Profile2D::new(ring.map(|[x, y]| Point2::new(x, y)).to_vec());
    let up = nalgebra::Matrix4::new_translation(&Vector3::new(0.0, 0.0, -1.0));
    crate::extrusion::extrude_profile(&profile, 4.0, Some(up)).expect("notched opening")
}

/// A notch between the panel's corners leaves a piece of it: 1 m x 12.5 mm, or 0.1 mm.
#[test]
fn an_opening_with_a_notch_does_not_cover_the_panel_14594() {
    let [panel, authored, _] = panel_and_opening(43.9525, 0.0);
    for y in [43.965, 43.9526] {
        let notched = notched_opening(y);
        assert!(!opening_engulfs_host_solid(&panel, &notched), "premise: the snapped panel does not decide");
        assert!(opening_engulfs_host_solid(&authored, &notched), "premise: every corner is inside");
        assert!(mesh_is_closed_exact(&notched), "premise: a closed opening");
        assert!(!covers(&panel, &authored, &notched), "notch up to {y} m");
    }
}

/// The same two notches where no snap gets in the way, so every corner is inside.
#[test]
fn a_notch_between_the_corners_leaves_a_piece_of_the_panel_15296() {
    let [_, authored, _] = panel_and_opening(43.9525, 0.0);
    for y in [43.965, 43.9526] {
        let notched = notched_opening(y);
        assert!(opening_engulfs_host_solid(&authored, &notched), "premise: every corner is inside");
        assert!(!covers(&authored, &authored, &notched), "notch up to {y} m");
    }
    // A notch that ends before the panel takes nothing from the cover.
    assert!(covers(&authored, &authored, &notched_opening(43.94)));
}

fn prism(ring: &[[f64; 2]], z: f64, height: f64) -> Mesh {
    let profile = Profile2D::new(ring.iter().map(|&[x, y]| Point2::new(x, y)).collect());
    let up = nalgebra::Matrix4::new_translation(&Vector3::new(0.0, 0.0, z));
    crate::extrusion::extrude_profile(&profile, height, Some(up)).expect("prism")
}

/// An L-shaped wall does not fill its bounds. A notch into one of its legs leaves a piece,
/// a notch into the free corner between the legs leaves none.
#[test]
fn a_notch_counts_only_where_an_l_shaped_host_is_15296() {
    let host = prism(&[[0.0, 0.0], [4.0, 0.0], [4.0, 1.0], [1.0, 1.0], [1.0, 4.0], [0.0, 4.0]], 0.0, 3.0);
    let (low, high) = (-0.5, 4.5);
    let into_the_leg =
        [[low, low], [high, low], [high, high], [low, high], [low, 2.5], [0.5, 2.5], [0.5, 2.0], [low, 2.0]];
    let beside_it = [[low, low], [high, low], [high, 2.0], [1.5, 2.0], [1.5, 2.5], [high, 2.5], [high, high], [low, high]];
    for (ring, covered) in [(into_the_leg, false), (beside_it, true)] {
        let opening = prism(&ring, -1.0, 5.0);
        assert!(opening_engulfs_host_solid(&host, &opening), "premise: every corner is inside");
        assert_eq!(covers(&host, &host, &opening), covered);
    }
}

/// Faces of one part inside another, or on it, are no notch.
#[test]
fn an_opening_of_two_parts_still_covers_the_panel_15296() {
    let [_, authored, _] = panel_and_opening(1.0, 0.0);
    let part = |from: f64, to: f64| {
        crate::GeometryRouter::make_box_mesh(Point3::new(from, 0.5, -1.0), Point3::new(to, 1.5, 3.0))
    };
    for seam in [3.0, 3.5] {
        let mut opening = part(-1.0, seam);
        opening.merge(&part(3.0, 6.0));
        assert!(covers(&authored, &authored, &opening), "parts from 3 m and up to {seam} m");
    }
}

#[test]
fn only_a_closed_box_on_the_axes_fills_its_bounds_14594() {
    let [_, _, whole] = panel_and_opening(1.0, 0.0);
    assert!(is_box(&whole));
    let mut open = whole.clone();
    open.indices.truncate(open.indices.len() - 3);
    assert!(!is_box(&open), "a side is open");
    let mut turned = whole.clone();
    for p in turned.positions.chunks_exact_mut(3) {
        (p[0], p[1]) = (0.8 * p[0] - 0.6 * p[1], 0.6 * p[0] + 0.8 * p[1]);
    }
    assert!(!is_box(&turned), "a turned box is smaller than its bounds");
    assert!(!is_box(&Mesh::new()));
    // Two sheets on opposite sides, each closed by a second one split along the other diagonal.
    let mut sheets = Mesh::new();
    for z in [0.0, 1.0] {
        let a = sheets.positions.len() as u32 / 3;
        for [x, y] in [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]] {
            sheets.add_vertex(Point3::new(x, y, z), Vector3::zeros());
        }
        let [b, c, d] = [a + 1, a + 2, a + 3];
        for [i, j, k] in [[a, b, c], [a, c, d], [b, a, d], [b, d, c]] {
            sheets.add_triangle(i, j, k);
        }
    }
    assert!(mesh_is_closed_exact(&sheets), "premise: closed, but flat");
    assert!(!is_box(&sheets));
}

/// Reading the volume of either mesh panics, so the vertices are checked before it. On the
/// face at X 0 both pass for a corner of the box up to there, the second one on wasm32.
#[test]
fn an_incomplete_or_missing_vertex_is_no_box_14594() {
    let [_, _, mut opening] = panel_and_opening(1.0, 0.0);
    let on_x0 = |&i: &u32| opening.positions[i as usize * 3] == 0.0;
    assert!(opening.indices[24..27].iter().all(on_x0), "premise: a triangle of the face at X 0");
    let incomplete = opening.positions.len() as u32 / 3;
    opening.positions.push(0.0);
    // Three times the second index is 2 in 32 bits: the Z of the first vertex, also 0.
    for vertex in [incomplete, 0x5555_5556] {
        opening.indices[24] = vertex;
        assert!(!is_box(&opening), "vertex {vertex}");
    }
}

/// The faces of the part of a unit cube between two `x`, corners in outward order.
fn box_faces([low, high]: [f64; 2]) -> [[Point3<f64>; 4]; 6] {
    std::array::from_fn(|face| {
        let (axis, upper) = (face / 2, face % 2);
        let mut ring = [[0, 0], [1, 0], [1, 1], [0, 1]].map(|[u, v]| {
            let mut corner = [0; 3];
            (corner[axis], corner[(axis + 1) % 3], corner[(axis + 2) % 3]) = (upper, u, v);
            Point3::new([low, high][corner[0]], corner[1] as f64, corner[2] as f64)
        });
        if upper == 0 {
            ring.reverse();
        }
        ring
    })
}

fn add_fan(mesh: &mut Mesh, tip: Point3<f64>, rim: &[Point3<f64>]) {
    for edge in rim.windows(2) {
        let first = mesh.positions.len() as u32 / 3;
        for corner in [tip, edge[0], edge[1]] {
            mesh.add_vertex(corner, Vector3::zeros());
        }
        mesh.add_triangle(first, first + 1, first + 2);
    }
}

/// A 2 mm cube about `centre`, which the opening's own check does not find inside.
fn assert_kept(opening: &Mesh, centre: [f64; 3]) {
    let around = |d: f64| Point3::from(centre.map(|c| c + d));
    let host = crate::GeometryRouter::make_box_mesh(around(-1.0e-3), around(1.0e-3));
    assert!(closed_and_consistently_wound(opening), "premise: closed at 0.1 and 1 mm");
    assert!(!opening_engulfs_host_solid(&host, opening), "premise: the rays call it outside");
    assert!(!covers(&host, &host, opening) && !is_box(opening));
}

/// Two halves of a cube 80 µm apart, both open there: a weld at 0.1 mm hides the slit.
#[test]
fn a_box_with_an_open_slit_covers_nothing_14594() {
    let mut slit = Mesh::new();
    for (half, open_end) in [([0.0, 0.49996], 1), ([0.50004, 1.0], 0)] {
        for (_, ring) in box_faces(half).iter().enumerate().filter(|(face, _)| *face != open_end) {
            add_fan(&mut slit, ring[0], &ring[1..]);
        }
    }
    // The ray from here leaves through the middle of the slit.
    assert_kept(&slit, [0.5 - 0.125 * 0.573_257_1 / 0.665_412_3, 0.875, 0.5]);
}

/// The same cube twice, the second with every edge halved: no edge occurs in both.
#[test]
fn two_boxes_on_top_of_each_other_cover_nothing_14594() {
    let mut twice = Mesh::new();
    for ring in box_faces([0.0, 1.0]) {
        add_fan(&mut twice, ring[0], &ring[1..]);
        let rim: Vec<_> = (0..9).map(|i| nalgebra::center(&ring[i / 2 % 4], &ring[i.div_ceil(2) % 4])).collect();
        add_fan(&mut twice, nalgebra::center(&ring[0], &ring[2]), &rim);
    }
    assert!(mesh_is_closed_exact(&twice), "premise: closed bit for bit");
    assert_kept(&twice, [0.4, 0.45, 0.55]);
}
