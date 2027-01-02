// SPDX-License-Identifier: MPL-2.0
use super::evaluate;
use crate::router::transforms::WorldFrame;
use crate::{Mesh, Point3};
use nalgebra::{Matrix4, Vector3};

/// A 2 x 0.4 x 1 box turned 30 degrees about Z in its item frame.
fn turned_box(angle: f64) -> Mesh {
    let (sin, cos) = angle.sin_cos();
    let mut mesh = Mesh::new();
    for corner in 0..8u32 {
        let (x, y, z) = (
            if corner & 1 == 0 { 0.0 } else { 2.0 },
            if corner & 2 == 0 { 0.0 } else { 0.4 },
            if corner & 4 == 0 { 0.0 } else { 1.0 },
        );
        mesh.add_vertex(Point3::new(x * cos - y * sin, x * sin + y * cos, z), Vector3::z());
    }
    for quad in [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] {
        mesh.add_triangle(quad[0], quad[1], quad[2]);
        mesh.add_triangle(quad[0], quad[2], quad[3]);
    }
    mesh
}

#[test]
fn a_box_turned_back_by_its_placement_keeps_its_own_bounds() {
    let angle = 30.0_f64.to_radians();
    let mesh = turned_box(angle);
    let back = Matrix4::new_rotation(Vector3::z() * -angle);
    let (min, max) = evaluate(&mesh, &back, WorldFrame { rtc_offset: (0.0, 0.0, 0.0) });
    // Placed, the box is axis-aligned again: 2 x 0.4 x 1 at the origin.
    // The eight corners of its item-frame box gave 2.27 x 1.87.
    for (got, want) in [(min.x, 0.0), (min.y, 0.0), (min.z, 0.0), (max.x, 2.0), (max.y, 0.4), (max.z, 1.0)] {
        assert!((got - want).abs() < 1.0e-6, "bounds {min:?} .. {max:?}");
    }
}

#[test]
fn the_rtc_offset_and_the_item_origin_are_folded() {
    let mut mesh = turned_box(0.0);
    mesh.origin = [100.0, 200.0, 300.0];
    let moved = Matrix4::new_translation(&Vector3::new(1.0, 2.0, 3.0));
    let (min, max) = evaluate(&mesh, &moved, WorldFrame { rtc_offset: (0.5, 0.5, 0.5) });
    assert_eq!((min.x, min.y, min.z), (100.5, 201.5, 302.5));
    assert!((max.x - 102.5).abs() < 1.0e-6 && (max.y - 201.9).abs() < 1.0e-6 && (max.z - 303.5).abs() < 1.0e-6);
}
