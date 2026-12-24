// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::edges::Edges;
use super::{split_across_dropped_slivers, Repair};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::Mesh;

/// A dropped sliver on the edge (0,0,z)-(1,0,z) with its apex at 0.5, the two
/// wall triangles that end there, and the triangle across the edge. That one
/// spells the edge `-0.0`, so only the second pass can split it. Returns the
/// indices of the kept triangles and of the sliver.
fn add_seam(mesh: &mut Mesh, z: f32, far: [f32; 2]) -> ([u32; 9], [u32; 3]) {
    let v = mesh.vertex_count() as u32;
    for [x, y, z] in [
        [0.0, 0.0, z],
        [1.0, 0.0, z],
        [0.5, 0.0, z],
        [0.5, 0.0, z + 1.0],
        [0.0, -0.0, z],
        [1.0, -0.0, z],
        [far[0], far[1], z],
    ] {
        mesh.positions.extend([x, y, z]);
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    let kept = [0, 2, 3, 2, 1, 3, 5, 4, 6].map(|i| i + v);
    (kept, [v, v + 1, v + 2])
}

/// The first seam can be split. The second one cannot, because the triangle
/// across it is too flat, so one repeat pass is needed.
#[test]
fn watertight_limits_the_number_of_repeat_passes_14122() {
    let mut mesh = Mesh::new();
    let (first, first_sliver) = add_seam(&mut mesh, 0.0, [0.5, -1.0]);
    let (second, second_sliver) = add_seam(&mut mesh, 4.0, [3.0, -4.0 / 65536.0]);
    let kept = [first, second].concat();
    mesh.indices = [&kept[..], &first_sliver, &second_sliver].concat();
    let slivers = [6, 7];
    let stay: Vec<bool> = (0..8).map(|k| k < 6).collect();
    let repaired = |max_repeat_passes| {
        let mut mesh = mesh.clone();
        let mut edges = Edges::new(&mesh, &slivers);
        let tris = split_across_dropped_slivers(
            &mut mesh,
            &mut edges,
            &stay,
            &slivers,
            SNAP_GRID,
            Repair::Watertight,
            max_repeat_passes,
        );
        (mesh.positions, mesh.normals, tris.indices)
    };

    let (positions, normals, indices) = repaired(1);
    assert_eq!(
        indices.len(),
        kept.len() + 3,
        "control: the first seam is split"
    );
    assert_eq!(
        positions.len(),
        mesh.positions.len() + 3,
        "control: at one new vertex"
    );
    assert_eq!(normals.len(), positions.len());

    let unchanged = (mesh.positions.clone(), mesh.normals.clone(), kept.clone());
    assert_eq!(
        repaired(0),
        unchanged,
        "at the limit the first pass's result stays"
    );
}
