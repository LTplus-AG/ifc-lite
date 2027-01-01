// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A shell with a seam narrower than the cut rule's 0.1 mm grid still holds
//! the void pieces inside it (#14136).
//!
//! A batched cut left a slab part as an outer shell with a seam of 0.014 to
//! 0.066 mm plus eight closed void pieces wound inward. The cut counts that
//! as closed. This pass welds ten times finer, found the outer shell open,
//! and turned the eight pieces outward: 2.9344 m3 instead of 2.0865 m3.

use super::*;

const OUTER: f64 = 1000.0;

/// The seam on the outer 10 m cube.
#[derive(Clone, Copy, Debug)]
enum Seam {
    /// One corner of one triangle sits 40 um off: apart for this pass's
    /// 10 um weld and its 5 um join, one point on the 0.1 mm grid.
    Offset,
    /// One triangle is split at the middle of an edge its neighbour keeps
    /// whole: a T-junction, which the cut rule passes as a hairline.
    TJunction,
    /// One triangle is missing: open by every rule.
    Hole,
}

/// The 10 m cube at the origin with `seam`, wound outward, or inward if `inward`.
fn seamed_cube(seam: Seam, inward: bool) -> Mesh {
    let cube = cube_at(0.0, 10.0, &[]);
    let corner = |i: usize| [cube.positions[3 * i], cube.positions[3 * i + 1], cube.positions[3 * i + 2]];
    let mut tris: Vec<[[f32; 3]; 3]> = (0..12).map(|t| [corner(3 * t), corner(3 * t + 1), corner(3 * t + 2)]).collect();
    match seam {
        Seam::Offset => tris[0][0][0] += 4.0e-5,
        Seam::TJunction => {
            // Triangle 4 is (0,0,0) (10,0,0) (10,0,10); the bottom shares its first edge.
            let [a, b, c] = tris[4];
            let mid = [5.0, 0.0, 0.0];
            tris[4] = [a, mid, c];
            tris.push([mid, b, c]);
        }
        Seam::Hole => {
            tris.remove(0);
        }
    }
    let mut mesh = Mesh::new();
    for mut tri in tris {
        if inward {
            tri.swap(1, 2);
        }
        let base = (mesh.positions.len() / 3) as u32;
        for p in tri {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&[0.0; 3]);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    mesh
}

fn inward_cube(o: f64, s: f64) -> Mesh {
    cube_at(o, s, &(0..12).collect::<Vec<_>>())
}

/// Oriented volume of `outer` with `inner` shells, and whether the outer
/// shell's triangles were left exactly as given.
fn oriented(outer: Mesh, inner: &[Mesh]) -> (f64, bool) {
    let outer_corners = outer.indices.len();
    let mut shells = vec![outer];
    shells.extend_from_slice(inner);
    let mut mesh = merged(&shells);
    let before = directed_positions(&mesh);
    let verdict = orient_mesh_outward_verdict(&mut mesh);
    assert!(!verdict.all_closed, "the seam is still reported: {verdict:?}");
    let after = directed_positions(&mesh);
    (mesh_volume(&mesh), before[..outer_corners * 3] == after[..outer_corners * 3])
}

/// The slab part: void pieces wound inward stay inward, and the shell with
/// the seam is left as it is.
#[test]
fn inward_shells_inside_a_shell_with_a_hairline_stay_inward_14136() {
    for seam in [Seam::Offset, Seam::TJunction] {
        let (volume, untouched) = oriented(seamed_cube(seam, false), &[inward_cube(1.0, 2.0), inward_cube(5.0, 3.0)]);
        assert!(untouched, "{seam:?}");
        assert!((volume - (OUTER - 8.0 - 27.0)).abs() < 1e-2, "{seam:?}: volume {volume}, expected 965");
    }
}

/// Depth counts as between closed shells: an island inside the void piece is
/// solid again, and a shell beside the cube is not inside it.
#[test]
fn nesting_depth_counts_the_shell_with_a_hairline_14136() {
    for seam in [Seam::Offset, Seam::TJunction] {
        let island = cube_at(3.0, 4.0, &[]);
        let beside = inward_cube(100.0, 2.0);
        let (volume, untouched) = oriented(seamed_cube(seam, false), &[inward_cube(1.0, 8.0), island, beside]);
        assert!(untouched, "{seam:?}");
        assert!((volume - (OUTER - 512.0 + 64.0 + 8.0)).abs() < 1e-2, "{seam:?}: volume {volume}, expected 560");
    }
}

/// Nothing else changes. A shell with a real hole is no container, a solid
/// wound like the shell around it is a separate solid, and an inward shell
/// with a hairline is never turned, nor is what it holds.
#[test]
fn only_a_hairline_shell_wound_outward_holds_inward_shells_14136() {
    let (volume, untouched) = oriented(seamed_cube(Seam::Hole, false), &[inward_cube(1.0, 2.0)]);
    assert!(untouched);
    // The cube lost half a face (its origin corner, so that tetrahedron is 0).
    assert!((volume - (OUTER + 8.0)).abs() < 1e-2, "hole: volume {volume}, expected 1008");

    for seam in [Seam::Offset, Seam::TJunction] {
        let (volume, untouched) = oriented(seamed_cube(seam, false), &[cube_at(1.0, 2.0, &[])]);
        assert!(untouched, "{seam:?}");
        assert!((volume - (OUTER + 8.0)).abs() < 1e-2, "{seam:?} same winding: volume {volume}, expected 1008");

        let (volume, untouched) = oriented(seamed_cube(seam, true), &[cube_at(1.0, 2.0, &[])]);
        assert!(untouched, "{seam:?}");
        assert!((volume - (8.0 - OUTER)).abs() < 1e-2, "{seam:?} inward shell: volume {volume}, expected -992");
    }
}
