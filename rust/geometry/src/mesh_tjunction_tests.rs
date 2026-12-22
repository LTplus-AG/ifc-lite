// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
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
    let repaired = |max_repeat_passes| {
        let (mut mesh, mut kept) = (mesh.clone(), kept.clone());
        split_across_dropped_slivers(
            &mut mesh,
            &mut kept,
            &[(first_sliver, false), (second_sliver, false)],
            SNAP_GRID,
            Repair::Watertight,
            &mut None,
            max_repeat_passes,
        );
        (mesh.positions, mesh.normals, kept)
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

/// Two triangles across one edge, both spelled `-0.0`. Counting a kept corner
/// near its end, the grid-based cleanup can split only one of them, so it
/// splits neither. Source cleanup must not split one either.
#[test]
fn a_kept_corner_counts_in_the_folded_pass_14343() {
    let mut mesh = Mesh::new();
    for p in [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.5, 0.0, 0.0],
        [0.02, 0.0, 0.0],
        [0.5, 0.0, 1.0],
        [0.0, -0.0, 0.0],
        [1.0, -0.0, 0.0],
        [3.0, -1.5e-4, 0.0],
        [0.5, -1.0, 0.0],
    ] {
        mesh.positions.extend(p);
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    let walls_and_across = vec![0, 3, 4, 3, 2, 4, 2, 1, 4, 6, 5, 7, 6, 5, 8];
    let cleaned = |slivers: &[([u32; 3], bool)]| {
        let (mut mesh, mut kept) = (mesh.clone(), walls_and_across.clone());
        let mut from = Some((0..5).collect());
        split_across_dropped_slivers(&mut mesh, &mut kept, slivers, SNAP_GRID, Repair::Source, &mut from, 8);
        (mesh.positions, kept, from.unwrap_or_default())
    };
    let (_, kept, from) = cleaned(&[([0, 1, 2], false)]);
    assert_eq!(kept.len(), walls_and_across.len() + 6, "control: both are split");
    assert_eq!(from, [0, 1, 2, 3, 3, 4, 4], "control: each piece knows its triangle");
    let whole = cleaned(&[([0, 1, 2], false), ([0, 1, 3], true)]);
    assert_eq!(whole, (mesh.positions.clone(), walls_and_across.clone(), vec![0, 1, 2, 3, 4]));
}

/// A kept corner on a folded edge cannot be split there itself. The grid-based
/// cleanup drops it and splits the two triangles across; so must this one.
#[test]
fn a_kept_corner_refuses_no_split_of_its_neighbours_14343() {
    let mut mesh = Mesh::new();
    for p in [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.5, 0.0, 0.0],
        [0.02, 0.0, 4e-6],
        [0.5, 0.0, 1.0],
        [0.0, -0.0, 0.0],
        [1.0, -0.0, 0.0],
        [0.5, -2.0, 0.0],
        [0.5, -1.0, 0.0],
    ] {
        mesh.positions.extend(p);
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    let walls_and_across = [0, 3, 4, 3, 2, 4, 2, 1, 4, 6, 5, 7, 6, 5, 8];
    let cleaned = |corner: &[u32], slivers: &[([u32; 3], bool)]| {
        let (mut mesh, mut kept) = (mesh.clone(), [&walls_and_across, corner].concat());
        split_across_dropped_slivers(&mut mesh, &mut kept, slivers, SNAP_GRID, Repair::Source, &mut None, 8);
        kept
    };
    let dropped = cleaned(&[], &[([0, 1, 2], false), ([0, 1, 3], false)]);
    assert!(dropped.len() > walls_and_across.len() + 6, "control: both are split");
    let kept = cleaned(&[0, 1, 3], &[([0, 1, 2], false), ([0, 1, 3], true)]);
    assert_eq!(kept.len(), walls_and_across.len() + 6 + 3, "both are split, the corner is not");
    assert!(kept.ends_with(&[0, 1, 3]));
}
