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

/// Folded-pass rollback at limit `0` preserves `[2, 5]`; at limit `1`,
/// splitting face `2` fans it into `[2, 3]` and shifts face `5` to `6`.
#[test]
fn folded_rollback_preserves_and_remaps_restored_markers() {
    let mut mesh = Mesh::new();
    let (first, first_sliver) = add_seam(&mut mesh, 0.0, [0.5, -1.0]);
    let (second, second_sliver) = add_seam(&mut mesh, 4.0, [3.0, -4.0 / 65536.0]);
    let kept = [first, second].concat();
    mesh.indices = [&kept[..], &first_sliver, &second_sliver].concat();
    mesh.restored_needles = vec![2, 5];
    let slivers = [6, 7];
    let stay: Vec<bool> = (0..8).map(|k| k < 6).collect();

    let run = |limit| {
        let mut m = mesh.clone();
        let mut edges = Edges::new(&m, &slivers);
        split_across_dropped_slivers(
            &mut m,
            &mut edges,
            &stay,
            &slivers,
            SNAP_GRID,
            Repair::Watertight,
            limit,
        )
        .restored
    };
    assert_eq!(run(0), vec![2, 5], "rollback at limit 0 keeps original markers");
    assert_eq!(run(1), vec![2, 3, 6], "split at limit 1 fans 2 -> [2, 3] and shifts 5 -> 6");
}

// #15102. M lies on AB. Dropping both AMB and DMA exposes AM after
// splitting ABP. Putting DMA back lets AMP pair with it instead of AMB.
fn mixed_fan() -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = [
        [0., 0., 0.],                    // A
        [2. * SNAP_GRID as f32, 0., 0.], // M
        [5., 0., 0.],                    // B
        [-4., 0.3, 0.],                  // D
        [0., 0., 1.],                    // P
    ]
    .into_iter()
    .flatten()
    .collect();
    mesh.normals = [0., 0., 1.].repeat(5);
    mesh.indices = vec![0, 1, 2, 0, 2, 4, 3, 2, 1, 3, 1, 0, 2, 3, 4, 3, 0, 4];
    mesh
}

#[test]
fn mixed_fan_transfers_the_collinear_corner_to_the_neighbour() {
    let mut mesh = mixed_fan();
    mesh.clean_degenerate_watertight();
    assert!(crate::exact_topology::strict_closed_mesh(&mesh));
    let has = |tri: [u32; 3]| mesh.indices.chunks_exact(3).any(|t| t == tri);
    assert!(has([3, 1, 0]), "keep the nonzero wedge");
    assert!(has([0, 1, 4]) && has([1, 2, 4]), "split ABP at M");
}

/// The long, low triangle across the seam would give a sub-grid piece.
/// Without the original subdivision all three seam edges would be open.
#[test]
fn an_unsplittable_bridge_keeps_both_sides_paired() {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    let mut mesh = Mesh::new();
    let (kept, bridge) = add_seam(&mut mesh, 0., [3., -4. * SNAP_GRID as f32]);
    mesh.indices.extend(kept);
    mesh.indices.extend([3, 1, 6, 3, 6, 0]); // close the other side
    mesh.indices.extend(bridge);
    mesh.clean_degenerate_watertight();
    let ledger = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    assert!(!ledger.rejected());
    assert_eq!(ledger.undirected_defects(), 0);
    assert_eq!(ledger.multiplicity_defects().same_direction, 0);
    assert!(mesh.indices.chunks_exact(3).any(|t| t == bridge));
}

/// The unsplittable seam still needs its bridge after the mixed fan
/// transfers its corner. A third, splittable seam must keep just one copy
/// of its apex and normal across the retries.
#[test]
fn unrelated_seams_keep_their_own_repairs_beside_a_mixed_fan() {
    let mut mesh = mixed_fan();
    let (first, refused) = add_seam(&mut mesh, 3., [3., -4. * SNAP_GRID as f32]);
    let (second, split) = add_seam(&mut mesh, 6., [0.5, -1.]);
    mesh.indices.extend(first);
    mesh.indices.extend(refused);
    mesh.indices.extend(second);
    mesh.indices.extend(split);
    let next = mesh.vertex_count() as u32;
    mesh.clean_degenerate_watertight();

    let has = |tri: [u32; 3]| mesh.indices.chunks_exact(3).any(|t| t == tri);
    assert!(!has([0, 1, 2]) && has([0, 1, 4]) && has([1, 2, 4]));
    assert!(has(refused) && !has(split));
    assert_eq!(mesh.indices.iter().filter(|&&i| i == next).count(), 2);
    assert_eq!(mesh.vertex_count(), next as usize + 1);
    let offset = 3 * next as usize;
    assert_eq!(&mesh.positions[offset..], &[0.5, 0., 6.]);
    assert_eq!(&mesh.normals[offset..], &[0., 0., 1.]);
}

/// Sliver walls are restored one row from each cap per round. One short
/// edge of the first seam touches the middle ring, so its bridge belongs
/// to that patch. Only the whole-patch rule at the limit keeps it.
#[test]
fn round_limit_keeps_the_whole_affected_patch_only() {
    let limit = super::MAX_REPEAT_PASSES as u32;
    for layers in [limit, limit + 2] {
        let mut mesh = Mesh::new();
        let top = 4 * layers;
        mesh.indices.extend([
            0,
            2,
            1,
            0,
            3,
            2,
            top,
            top + 1,
            top + 2,
            top,
            top + 2,
            top + 3,
        ]);
        for r in 0..=layers {
            let z = (r as f32 - (layers / 2) as f32) * 1e-6;
            for [x, y] in [[0., 0.], [0.5, 0.], [0.5, 0.5], [0., 0.5]] {
                mesh.positions.extend([x, y, z]);
                mesh.normals.extend([0., 0., 1.]);
            }
        }
        for r in 0..layers {
            for k in 0..4 {
                let (a, b) = (4 * r + k, 4 * r + (k + 1) % 4);
                mesh.indices.extend([a, b, b + 4, a, b + 4, a + 4]);
            }
        }
        let (first, touching) = add_seam(&mut mesh, 0., [0.5, -1.]);
        let (second, separate) = add_seam(&mut mesh, 3., [0.5, -1.]);
        mesh.indices.extend(first);
        mesh.indices.extend(touching);
        mesh.indices.extend(second);
        mesh.indices.extend(separate);
        mesh.clean_degenerate_watertight();
        let has = |tri: [u32; 3]| mesh.indices.chunks_exact(3).any(|t| t == tri);
        assert_eq!(has(touching), layers > limit, "{layers} layers");
        assert!(!has(separate), "the other seam still splits");
    }
}
