// SPDX-License-Identifier: MPL-2.0
use super::*;
use crate::gltf::place::BakedFrame;
use ifc_lite_geometry::bake_source_at_world;
use ifc_lite_processing::MeshCoordinateSpace;

/// A 2 x 1 x 1 box with corners stored per triangle, the way faces arrive.
fn box_by_triangle() -> Mesh {
    let quads: [([f32; 3], [[f32; 3]; 4]); 6] = [
        ([0., 0., -1.], [[0., 0., 0.], [0., 1., 0.], [2., 1., 0.], [2., 0., 0.]]),
        ([0., 0., 1.], [[0., 0., 1.], [2., 0., 1.], [2., 1., 1.], [0., 1., 1.]]),
        ([0., -1., 0.], [[0., 0., 0.], [2., 0., 0.], [2., 0., 1.], [0., 0., 1.]]),
        ([0., 1., 0.], [[0., 1., 0.], [0., 1., 1.], [2., 1., 1.], [2., 1., 0.]]),
        ([-1., 0., 0.], [[0., 0., 0.], [0., 0., 1.], [0., 1., 1.], [0., 1., 0.]]),
        ([1., 0., 0.], [[2., 0., 0.], [2., 1., 0.], [2., 1., 1.], [2., 0., 1.]]),
    ];
    let mut mesh = Mesh::new();
    for (normal, q) in quads {
        for corner in [q[0], q[1], q[2], q[0], q[2], q[3]] {
            mesh.indices.push(mesh.positions.len() as u32 / 3);
            mesh.positions.extend(corner);
            mesh.normals.extend(normal);
        }
    }
    mesh
}

const MOVED: [f64; 16] =
    [1.0, 0.0, 0.0, 40.3, 0.0, 1.0, 0.0, -7.1, 0.0, 0.0, 1.0, 3.2, 0.0, 0.0, 0.0, 1.0];
const TURNED: [f64; 16] =
    [0.0, -1.0, 0.0, 12.7, 1.0, 0.0, 0.0, 5.9, 0.0, 0.0, 1.0, 6.4, 0.0, 0.0, 0.0, 1.0];
const MIRRORED: [f64; 16] =
    [-1.0, 0.0, 0.0, 12.7, 0.0, 1.0, 0.0, 5.9, 0.0, 0.0, 1.0, 6.4, 0.0, 0.0, 0.0, 1.0];

/// The pipeline's own order: join, place, turn outward, new normals.
fn place(source: &Mesh, world: &[f64; 16]) -> Mesh {
    let mut joined = source.clone();
    mesh_weld::weld(&mut joined, None);
    let (positions, normals, indices) = bake_source_at_world(&joined, world, [0.0; 3]);
    let mut mesh = Mesh::new();
    (mesh.positions, mesh.normals, mesh.indices) = (positions, normals, indices);
    if orient_mesh_outward_verdict(&mut mesh).flipped {
        calculate_normals(&mut mesh);
    }
    mesh
}

fn fits(shape: &SharedShape, placed: &Mesh, world: &[f64; 16]) -> bool {
    let at = BakedFrame::new(MeshCoordinateSpace::RawIfc, [0.0; 3], None).placement_of(world).unwrap();
    let placed = Triangles {
        positions: &placed.positions,
        normals: &placed.normals,
        indices: &placed.indices,
        origin: placed.origin,
    };
    shape.fits(placed, &at)
}

/// Six times the volume enclosed: positive when every triangle faces outward.
fn volume(mesh: &Mesh) -> f64 {
    let at = |i: u32| -> [f64; 3] { std::array::from_fn(|k| mesh.positions[i as usize * 3 + k] as f64) };
    mesh.indices.chunks(3).map(|t| {
        let (a, b, c) = (at(t[0]), at(t[1]), at(t[2]));
        a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0])
    }).sum()
}

#[test]
fn corners_stored_per_triangle_are_joined_and_every_copy_fits() {
    let source = box_by_triangle();
    let shape = SharedShape::new(Arc::new(source.clone()));
    assert_eq!((source.positions.len() / 3, shape.mesh().positions.len() / 3), (36, 24));
    for world in [MOVED, TURNED, MIRRORED] {
        assert!(fits(&shape, &place(&source, &world), &world));
    }
}

#[test]
fn a_reversed_triangle_is_repaired_in_the_shape_too() {
    let mut source = box_by_triangle();
    source.indices.swap(4, 5);
    let shape = SharedShape::new(Arc::new(source.clone()));
    assert!((volume(shape.mesh()) - 12.0).abs() < 1e-6, "{}", volume(shape.mesh()));
    for world in [MOVED, TURNED, MIRRORED] {
        assert!(fits(&shape, &place(&source, &world), &world));
    }
    // A copy that kept the reversed triangle is not this shape.
    let (positions, normals, indices) = bake_source_at_world(&source, &MOVED, [0.0; 3]);
    let mut raw = Mesh::new();
    (raw.positions, raw.normals, raw.indices) = (positions, normals, indices);
    assert!(!fits(&shape, &raw, &MOVED));
}

#[test]
fn a_clipped_copy_and_a_broken_one_do_not_fit() {
    let source = box_by_triangle();
    let shape = SharedShape::new(Arc::new(source.clone()));
    let good = place(&source, &MOVED);
    let mut lower = good.clone();
    let top = lower.positions.iter().skip(2).step_by(3).fold(f32::MIN, |a, &z| a.max(z));
    lower.positions.iter_mut().skip(2).step_by(3).filter(|z| **z == top).for_each(|z| *z -= 0.25);
    assert!(!fits(&shape, &lower, &MOVED));
    for bad in [f32::NAN, f32::INFINITY] {
        let mut broken = good.clone();
        broken.positions[3] = bad;
        assert!(!fits(&shape, &broken, &MOVED));
    }
    assert!(fits(&shape, &good, &MOVED));
}

#[test]
fn a_box_in_a_hundred_sizes_is_one_shape() {
    let source = box_by_triangle();
    let shape = SharedShape::new(Arc::new(source.clone()));
    for n in 1..=100 {
        let mut world = if n % 2 == 0 { TURNED } else { MIRRORED };
        let size = [n as f64 * 0.1, 3.0 / n as f64, 0.4 + n as f64 * 0.03];
        (0..3).for_each(|r| (0..3).for_each(|c| world[r * 4 + c] *= size[c]));
        assert!(fits(&shape, &place(&source, &world), &world), "size {size:?}");
        assert!(shape.usable(false));
    }
    let packed = shape.take().unwrap();
    assert_eq!((packed.vertices(), packed.triangles()), (24, 12));
    assert!(shape.take().is_none() && shape.usable(false));
}

/// A wedge: its slope is where a wrong turn of the normals shows. On a box
/// every formula gives the same.
fn wedge() -> Mesh {
    let corners = [[0f32, 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
    let mut mesh = Mesh::new();
    for t in [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]] {
        for c in t {
            mesh.indices.push(mesh.positions.len() as u32 / 3);
            mesh.positions.extend(corners[c]);
        }
    }
    calculate_normals(&mut mesh);
    mesh
}

#[test]
fn a_stretched_slope_keeps_the_normals_of_the_shape() {
    let source = wedge();
    let shape = SharedShape::new(Arc::new(source.clone()));
    for turn in [MOVED, TURNED, MIRRORED] {
        let mut world = turn;
        (0..3).for_each(|r| (0..3).for_each(|c| world[r * 4 + c] *= [3.0, 0.2, 1.0][c]));
        let placed = place(&source, &world);
        assert!(fits(&shape, &placed, &world));
        // Turned by the plain matrix instead, the slope's normal does not fit.
        let mut wrong = placed.clone();
        for v in 0..source.normals.len() / 3 {
            let n: [f64; 3] = std::array::from_fn(|k| source.normals[v * 3 + k] as f64);
            let m: [f64; 3] = std::array::from_fn(|r| (0..3).map(|c| world[r * 4 + c] * n[c]).sum());
            let size = m.iter().map(|c| c * c).sum::<f64>().sqrt();
            (0..3).for_each(|k| wrong.normals[v * 3 + k] = (m[k] / size) as f32);
        }
        assert_eq!(wrong.normals.len(), placed.normals.len());
        assert!(!fits(&shape, &wrong, &world));
    }
    // The file holds the shape's own normals, never scaled ones.
    let slope = 1.0 / 3f32.sqrt();
    let last = &shape.mesh().normals[27..30];
    assert!(last.iter().all(|c| (c - slope).abs() < 1e-6), "{last:?}");
}
