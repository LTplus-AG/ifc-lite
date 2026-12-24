// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which hosts skip the orienter, and which don't (#14621).
use super::reads_outward;
use crate::Mesh;

/// A box around `centre`, wound outward: triangles 0 to 3 are its caps.
fn body(centre: [f32; 3], half: [f32; 3]) -> Mesh {
    let mut mesh = Mesh::new();
    for z in [-1., 1.] {
        for (x, y) in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)] {
            mesh.positions.extend([
                centre[0] + x * half[0],
                centre[1] + y * half[1],
                centre[2] + z * half[2],
            ]);
        }
    }
    mesh.indices = vec![0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
    for a in 0..4 {
        let b = (a + 1) % 4;
        mesh.indices.extend([a, b, b + 4, a, b + 4, a + 4]);
    }
    mesh
}

fn turn(mesh: &mut Mesh, triangles: std::ops::Range<usize>) {
    for t in triangles {
        mesh.indices.swap(t * 3 + 1, t * 3 + 2);
    }
}

#[test]
fn only_a_closed_body_wound_outward_reads_outward() {
    // At the origin, and as far from it as a mesh without its own origin lies.
    for centre in [[0., 0., 1.5], [800., -650., 40.]] {
        let wall = body(centre, [2., 0.15, 1.5]);
        assert!(reads_outward(&wall), "a wall at {centre:?}");
        for (name, turned) in [
            ("the wall", 0..12),
            ("both caps", 0..4),
            ("one triangle", 7..8),
            ("two opposite sides", 4..6),
        ] {
            let mut wall = wall.clone();
            turn(&mut wall, turned);
            if name == "two opposite sides" {
                turn(&mut wall, 8..10);
            }
            assert!(!reads_outward(&wall), "{name} wound inward at {centre:?}");
        }
        let mut open = wall.clone();
        open.indices.drain(..12);
        assert!(!reads_outward(&open), "a wall without caps at {centre:?}");

        // The shell of a cavity is wound into it: nothing to turn.
        let mut hollow = wall.clone();
        let mut cavity = body(centre, [1., 0.1, 0.5]);
        turn(&mut cavity, 0..12);
        hollow.positions.extend(cavity.positions);
        hollow
            .indices
            .extend(cavity.indices.iter().map(|index| index + 8));
        assert!(reads_outward(&hollow), "a hollow wall at {centre:?}");
    }
}

#[test]
fn a_mesh_that_cannot_be_read_does_not_read_outward() {
    assert!(!reads_outward(&Mesh::new()));
    let mut broken = body([0.; 3], [1.; 3]);
    broken.indices[4] = 99;
    assert!(!reads_outward(&broken));
    let mut not_finite = body([0.; 3], [1.; 3]);
    not_finite.positions[0] = f32::NAN;
    assert!(!reads_outward(&not_finite));
}
