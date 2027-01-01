// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16045: the edge pairing may stand in for the winding propagation only
//! where it proves the answer. The hash-map store never certifies, so it runs
//! the full propagation and is the oracle for every case here.

use super::super::{orient_mesh_outward_verdict, EdgeAdjacency, OrientScratch, OrientVerdict, ORIENT_SCRATCH};
use super::links;
use crate::Mesh;

const TETRA: [[usize; 3]; 4] = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
const CORNERS: [[f32; 3]; 4] = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

fn soup(corners: &[[f32; 3]], faces: &[[usize; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    for &corner in faces.iter().flatten() {
        mesh.indices.push(mesh.positions.len() as u32 / 3);
        mesh.positions.extend(corners[corner]);
        mesh.normals.extend([0.0; 3]);
    }
    mesh
}

/// A tetrahedron of side `size` at `at`, wound outward for a positive `size`
/// and mirrored through its corner (so inward) for a negative one.
fn tetra(at: f32, size: f32) -> Mesh {
    soup(&CORNERS.map(|p| p.map(|v| v * size + at)), &TETRA)
}

fn merged(parts: &[Mesh]) -> Mesh {
    let mut out = Mesh::new();
    for part in parts {
        out.merge(part);
    }
    out
}

fn run(input: &Mesh, edges: EdgeAdjacency) -> (Vec<u32>, OrientVerdict, Vec<usize>, bool) {
    let mut mesh = input.clone();
    let fresh = OrientScratch { edge_tris: edges, ..OrientScratch::default() };
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(fresh));
    let verdict = orient_mesh_outward_verdict(&mut mesh);
    let scratch = ORIENT_SCRATCH.with(|slot| slot.borrow_mut().take()).unwrap();
    let certified = links(&scratch.edge_tris, mesh.indices.len() / 3).is_some();
    (mesh.indices, verdict, scratch.closed_tris, certified)
}

/// Same winding, verdict and visiting order as the full propagation; returns
/// the verdict and whether the pairing certified the mesh.
fn checked(input: &Mesh) -> (OrientVerdict, bool) {
    let (indices, verdict, order, certified) = run(input, EdgeAdjacency::default());
    let (full_indices, full_verdict, full_order, never) = run(input, EdgeAdjacency::wide_for_test());
    assert!(!never, "the hash-map store must not certify");
    assert_eq!((indices, verdict, order), (full_indices, full_verdict, full_order));
    (verdict, certified)
}

#[test]
fn an_empty_mesh_is_not_certified_16045() {
    assert!(links(&EdgeAdjacency::default(), 0).is_none());
}

#[test]
fn closed_consistent_shells_are_certified_16045() {
    let (verdict, certified) = checked(&tetra(0.0, 1.0));
    assert!(certified && verdict.is_single_closed_solid() && !verdict.flipped);
    let (verdict, certified) = checked(&merged(&[tetra(0.0, 1.0), tetra(5.0, 1.0)]));
    assert!(certified && verdict.all_closed);
    assert_eq!(verdict.components, 2);
}

/// Consistent is not outward: the facing step still runs on a certified mesh.
#[test]
fn a_mirrored_shell_is_still_turned_outward_16045() {
    let (verdict, certified) = checked(&tetra(0.0, -1.0));
    assert!(certified && verdict.flipped && verdict.is_single_closed_solid());
    // Only the mirrored one of two merged shells turns.
    let mixed = merged(&[tetra(0.0, 1.0), tetra(9.0, -1.0)]);
    let (indices, verdict, _, certified) = run(&mixed, EdgeAdjacency::default());
    assert!(certified && verdict.flipped);
    assert_eq!(indices[..12], mixed.indices[..12]);
    assert_ne!(indices[12..], mixed.indices[12..]);
    checked(&mixed);
}

/// A cavity authored into its container keeps its winding (#7755).
#[test]
fn a_certified_cavity_stays_a_cavity_16045() {
    let mut cavity = tetra(1.0, 1.0);
    cavity.indices.chunks_exact_mut(3).for_each(|t| t.swap(1, 2));
    let (verdict, certified) = checked(&merged(&[tetra(0.0, 10.0), cavity]));
    assert!(certified && verdict.all_closed && !verdict.flipped);
}

#[test]
fn anything_less_than_a_full_pairing_is_refused_16045() {
    let closed = || TETRA.to_vec();
    let mut turned = closed();
    turned[2].swap(1, 2);
    let mut doubled = closed();
    doubled.push(TETRA[0]);
    let mut fin = closed();
    fin.extend([[0, 1, 2], [0, 2, 1]]);
    let mut collapsed = closed();
    collapsed.push([0, 1, 1]);
    let mut needle = closed();
    needle.push([0, 1, 0]);
    for (name, faces) in [
        ("one triangle turned", turned),
        ("a face missing", closed()[..3].to_vec()),
        ("a face doubled", doubled),
        ("a two-sided fin on a closed shell", fin),
        ("a collapsed triangle", collapsed),
        ("a needle", needle),
    ] {
        let (_, certified) = checked(&soup(&CORNERS, &faces));
        assert!(!certified, "{name}");
    }
    // One open or turned part refuses the whole merged mesh.
    let sheet = soup(&CORNERS, &TETRA[..1]);
    assert!(!checked(&merged(&[tetra(5.0, 1.0), sheet])).1);
}

/// A placement can make distinct corners coincide, so the pairing is judged on
/// the delivered positions: two shells that land on each other are refused.
#[test]
fn shells_that_meet_after_placement_are_refused_16045() {
    let far = 8_388_608.0; // 2^23: from here on an f32 holds whole numbers only
    let apart = merged(&[tetra(0.0, 1.0), tetra(0.25, 1.0)]);
    assert!(checked(&apart).1);
    let mut placed = apart;
    placed.positions.iter_mut().for_each(|v| *v += far);
    assert!(!checked(&placed).1);
}

/// Corners split by less than the weld radius pair only after they are joined
/// (#15035), and the joined pass certifies on the joined corners.
#[test]
fn a_shell_closed_by_joining_corners_is_certified_16045() {
    let mut split = tetra(0.0, 1.0);
    split.positions[0] += 2.0e-6;
    let (verdict, certified) = checked(&split);
    assert!(certified && verdict.is_single_closed_solid());
    split.positions[0] += 1.0e-2;
    let (verdict, certified) = checked(&split);
    assert!(!certified && !verdict.all_closed);
}

#[test]
fn arbitrary_incidence_matches_the_full_propagation_16045() {
    let mut state = 0x16045u32;
    let mut next = |n: u32| {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        ((state >> 16) % n) as usize
    };
    let mut seen = [0; 2];
    for round in 0..512 {
        // Shells whose triangles are turned, doubled or dropped at random.
        let mut faces: Vec<[usize; 3]> = TETRA.to_vec();
        if round % 2 == 1 {
            for _ in 0..next(3) {
                let at = next(faces.len() as u32);
                match next(3) {
                    0 => faces[at].swap(1, 2),
                    1 => faces.push(faces[at]),
                    _ => {
                        faces.remove(at);
                    }
                }
            }
        }
        let size = if next(2) == 0 { 1.0 } else { -1.0 };
        let part = soup(&CORNERS.map(|p| p.map(|v| v * size + 7.0)), &faces);
        let (_, certified) = checked(&merged(&[tetra(0.0, 1.0), part]));
        seen[usize::from(certified)] += 1;
    }
    assert!(seen[0] > 100 && seen[1] > 100, "both routes must be exercised: {seen:?}");
}
