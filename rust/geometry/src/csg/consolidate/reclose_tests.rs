// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `reclose` on a 1000 mm box in file units (#14762).

use super::{open_edges, reclose, tears_for_good};
use crate::exact_topology::strict_closed_mesh;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::router::processing::{scale_positions, SourceHygiene};

const MM: f64 = 1.0e-3;
const L: f32 = 1000.0;
/// The point the kernel keeps on the edge from (0, 0, 0) to (L, 0, 0).
const MID: [f32; 3] = [120.0, 0.0, 0.0];

fn quad(a: [f32; 3], b: [f32; 3], c: [f32; 3], d: [f32; 3]) -> [[[f32; 3]; 3]; 2] {
    [[a, b, c], [a, c, d]]
}

fn mesh(triangles: &[[[f32; 3]; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    for p in triangles.iter().flatten() {
        mesh.indices.push(mesh.positions.len() as u32 / 3);
        mesh.positions.extend(p);
        mesh.normals.extend([0.0, 0.0, 1.0]);
    }
    mesh
}

/// The box without the front face (y = 0) and with the bottom split at `MID`.
fn without_front() -> Vec<[[f32; 3]; 3]> {
    let mut faces = vec![
        [[0.0, 0.0, 0.0], [0.0, L, 0.0], MID],
        [MID, [0.0, L, 0.0], [L, L, 0.0]],
        [MID, [L, L, 0.0], [L, 0.0, 0.0]],
    ];
    faces.extend(quad([0.0, 0.0, L], [L, 0.0, L], [L, L, L], [0.0, L, L]));
    faces.extend(quad([0.0, L, 0.0], [0.0, L, L], [L, L, L], [L, L, 0.0]));
    faces.extend(quad([0.0, 0.0, 0.0], [0.0, 0.0, L], [0.0, L, L], [0.0, L, 0.0]));
    faces.extend(quad([L, 0.0, 0.0], [L, L, 0.0], [L, L, L], [L, 0.0, L]));
    faces
}

/// The closed box: the front face keeps `MID` too.
fn kernel() -> Mesh {
    mesh(&kernel_faces())
}

fn kernel_faces() -> Vec<[[f32; 3]; 3]> {
    let mut faces = without_front();
    faces.extend([
        [[0.0, 0.0, 0.0], MID, [0.0, 0.0, L]],
        [MID, [L, 0.0, 0.0], [L, 0.0, L]],
        [MID, [L, 0.0, L], [0.0, 0.0, L]],
    ]);
    faces
}

/// `mesh` with every point at `MID` moved along its edge to `x`.
fn with_mid_at(mut mesh: Mesh, x: f32) -> Mesh {
    for p in mesh.positions.chunks_exact_mut(3) {
        if p == MID {
            p[0] = x;
        }
    }
    mesh
}

/// The kernel cut with one corner of one face a rounding step off.
fn shifted() -> Mesh {
    let mut mesh = kernel();
    let z = mesh.positions.iter().rposition(|&v| v == L).expect("the box has corners");
    mesh.positions[z] = L.next_down();
    mesh
}

/// The front face merged on its own: `MID` is gone, and `corner` is where that
/// face puts the corner (L, 0, L).
fn merged(corner: [f32; 3]) -> Mesh {
    let mut faces = without_front();
    faces.extend(quad([0.0, 0.0, 0.0], [L, 0.0, 0.0], corner, [0.0, 0.0, L]));
    mesh(&faces)
}

#[test]
fn only_boolean_steps_enter_the_operand_repair_gate() {
    let processor = crate::csg::ClippingProcessor::with_unit_scale(MM);
    let cut = kernel();
    for (opening, visits) in [(true, 0), (false, 1)] {
        super::REPAIR_GATE_VISITS.set(0);
        let merged = processor.consolidated(&cut, opening).expect("the box has mergeable faces");
        assert!(!merged.is_empty());
        assert_eq!(super::REPAIR_GATE_VISITS.get(), visits, "opening={opening}");
    }
}

#[test]
fn a_dropped_point_and_a_shifted_corner_are_put_back() {
    let kernel = kernel();
    assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
    for corner in [[L, 0.0, L], [L, 0.0, L.next_down()], [L, 0.004, L]] {
        let merged = merged(corner);
        assert!(!strict_closed_mesh(&merged), "premise: merging opened it");
        let closed = reclose(&kernel, &merged, MM).expect("the boundary is restored");
        assert!(strict_closed_mesh(&closed), "{corner:?}");
        for p in closed.positions.chunks_exact(3) {
            assert!(kernel.positions.chunks_exact(3).any(|q| p == q), "{p:?} is no point of the kernel cut");
        }
    }
}

/// A corner stored twice is left alone unless the cleanup also drops a triangle.
#[test]
fn only_a_tear_that_stays_asks_for_the_repair() {
    let kernel = kernel();
    assert!(!tears_for_good(&kernel, MM), "closed");
    for open in [shifted(), shift_rear(kernel, L - 0.002)] {
        assert!(!strict_closed_mesh(&open), "premise: the shifted corner opens it");
        assert!(!tears_for_good(&open, MM), "a rounding step is no lost point");
        // In a file in metres the same step is far beyond the grid.
        assert!(tears_for_good(&shift_rear(open, L - 1.0), 1.0));
    }
    for corner in [[L, 0.0, L], [L, 0.0, L.next_down()], [L, 0.004, L]] {
        assert!(tears_for_good(&merged(corner), MM), "{corner:?}");
    }
    // 20 µm along the edge leaves a triangle of 14 µm, which the cleanup drops.
    assert!(!tears_for_good(&far_split(0.020), MM), "a thin triangle in a closed cut is no tear");
    assert!(tears_for_good(&shift_rear(far_split(0.020), L - 0.002), MM));
    // The cleanup keeps 22 µm. The step stays in the operand, and that is accepted.
    let step = shift_rear(far_split(0.022), L - 0.002);
    assert_eq!((tears_for_good(&step, MM), operand_defects(&step)), (false, 4));
    assert!(tears_for_good(&mesh(&without_front()), MM), "a missing face is no rounding step");
}

/// The row of sums must find exactly the edges a full count finds.
#[test]
fn the_open_edges_are_those_of_a_full_count() {
    let mut negative_zero = kernel();
    negative_zero.positions.iter_mut().step_by(2).filter(|v| **v == 0.0).for_each(|v| *v = -0.0);
    let mut doubled = kernel();
    doubled.indices.extend_from_within(..3);
    let mut collapsed = shifted();
    collapsed.indices.extend([0, 1, 1, 2, 2, 2]);
    let open = [shifted(), mesh(&without_front()), merged([L, 0.0, L]), doubled, collapsed, many_points(900)[1].clone()];
    for (n, mesh) in [kernel(), negative_zero, Mesh::new()].into_iter().chain(open).enumerate() {
        let full = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
        let [mut expected, mut found] = [full.unbalanced().collect::<Vec<_>>(), open_edges(&mesh)];
        expected.sort_unstable();
        found.sort_unstable();
        assert_eq!(found, expected, "mesh {n}");
        assert_eq!(found.is_empty(), n < 3, "mesh {n}");
    }
}

/// The two copies contribute one surplus of two per edge. Each reversed
/// face lies on its own plane until the nearby endpoints are grouped (#14762).
#[test]
fn remapping_preserves_boundary_multiplicity() {
    let front = [[0.0, 0.0, 0.0], [L, 0.0, 0.0], [0.0, L, 0.0]];
    let back = |z| [[0.0, 0.0, z], [0.0, L, z], [L, 0.0, z]];
    let one = mesh(&[front, front, back(0.002)]);
    let two = mesh(&[front, front, back(0.002), back(0.004)]);
    assert!(super::lost_a_point(open_edges(&one), 0.01));
    assert!(!super::lost_a_point(open_edges(&two), 0.01));
}

/// Too many open ends to examine, but nearly all are rounding steps. Putting the
/// corners back leaves one lost point, which the repair can afford.
#[test]
fn a_lost_point_among_thousands_of_rounding_steps_is_repaired() {
    let [kernel, _] = many_points(1500);
    let mut merged = kernel.clone();
    let front = merged.indices.len() - 3 * 1501; // One triangle per edge of the ring.
    for p in merged.positions[3 * front..].chunks_exact_mut(3).filter(|p| p[2] == 0.0) {
        p[1] = 0.002;
    }
    // The first two triangles become one, without the point between them.
    let [second, far] = [front + 2, front + 5];
    merged.positions.copy_within(3 * far..3 * far + 3, 3 * second);
    merged.indices.drain(front + 3..front + 6);
    let ends: std::collections::BTreeSet<_> = open_edges(&merged).iter().flat_map(|e| [e.0, e.1]).collect();
    assert!(ends.len().pow(2) > super::MAX_WORK, "premise: {} ends are too many to examine", ends.len());
    assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
    assert!(tears_for_good(&merged, MM));
    let closed = reclose(&kernel, &merged, MM).expect("the repair stays within its limits");
    assert!(strict_closed_mesh(&closed));
}

#[test]
fn the_reach_follows_the_unit_of_the_mesh() {
    // 4 µm in a millimetre file; the same numbers in metres are 4 mm.
    let merged = merged([L, 0.004, L]);
    assert!(reclose(&kernel(), &merged, MM).is_some());
    assert!(reclose(&kernel(), &merged, 1.0).is_none());
}

#[test]
fn what_cannot_be_certified_is_left_alone() {
    let (kernel, open) = (kernel(), mesh(&without_front()));
    assert!(reclose(&kernel, &open, MM).is_none(), "a lost face is not invented");
    assert!(reclose(&open, &merged([L, 0.0, L]), MM).is_none(), "an open kernel cut certifies nothing");
    assert!(reclose(&kernel, &kernel, MM).is_none(), "a closed result is not touched");
    // Closed once its corners are restored, but of another size than the cut.
    let mut larger = kernel.clone();
    larger.positions.iter_mut().for_each(|v| *v *= 1.5);
    assert!(reclose(&larger, &merged([L, 0.0, L]), MM).is_none(), "another solid is refused");
}

/// Closed bit for bit, but `MID` lies 4 µm from a corner: the two are one point
/// on the 10 µm closure grid, and the edges to them repeat there.
#[test]
fn a_cut_that_loses_pairing_on_the_coarse_grid_is_left_alone() {
    let (kernel, merged) = (with_mid_at(kernel(), 0.004), with_mid_at(merged([L, 0.0, L]), 0.004));
    assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
    assert!(!strict_closed_mesh(&merged), "premise: merging opened it");
    assert!(reclose(&kernel, &merged, MM).is_none());
}

/// Both kernel triangles on the 20 µm edge are 20 µm high. Splitting the merged
/// front from its far corner makes one of 14 µm, which the cleanup of a body about to be cut drops.
#[test]
fn a_split_that_the_source_cleanup_would_drop_is_refused() {
    let (kernel, merged) = (with_mid_at(kernel(), 0.020), with_mid_at(merged([L, 0.0, L]), 0.020));
    let mut physical = kernel.clone();
    scale_positions(&mut physical, MM);
    assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
    assert!(!physical.needs_degenerate_cleanup(), "premise: the cleanup keeps the kernel cut");
    assert!(reclose(&kernel, &merged, MM).is_none());
}

/// Split the front from the far corner. At 20 µm the first triangle is
/// dropped by BooleanOperand, at 22 µm it survives.
fn far_split(x: f32) -> Mesh {
    let mut faces = without_front();
    let [a, b, c, d] = [[0.0, 0.0, 0.0], [L, 0.0, 0.0], [L, 0.0, L], [0.0, 0.0, L]];
    faces.extend([[a, MID, c], [MID, b, c], [a, c, d]]);
    with_mid_at(mesh(&faces), x)
}

fn shift_rear(mut mesh: Mesh, z: f32) -> Mesh {
    let corner = mesh.positions.chunks_exact_mut(3).find(|p| p[..2] == [L, L] && p[2] > L / 2.0).unwrap();
    corner[2] = z;
    mesh
}

fn operand_defects(mesh: &Mesh) -> usize {
    let mut operand = mesh.clone();
    scale_positions(&mut operand, MM);
    SourceHygiene::BooleanOperand.apply(&mut operand);
    EdgeLedger::build(&operand, VertexKey::BitsZeroFolded, Degenerate::SkipEdge).undirected_defects()
}

fn pair(mut first: Mesh, mut second: Mesh) -> Mesh {
    for p in second.positions.chunks_exact_mut(3) {
        p[1] += 2.0 * L;
    }
    first.merge(&second);
    first
}

#[test]
fn repairing_one_box_must_not_open_the_other_as_an_operand() {
    let intact = with_mid_at(kernel(), 0.020);
    let thin = far_split(0.020);
    let wide = far_split(0.022);
    let shifted = shift_rear(intact.clone(), L - 0.002);
    assert_eq!([&intact, &thin, &wide, &shifted].map(operand_defects), [0, 3, 0, 4]);
    let kernel = pair(intact.clone(), thin.clone());
    let merged = pair(wide, shifted);
    let candidate = pair(thin, intact.clone());
    // Restoring the two corners moves the hole from the second box to the first.
    assert_eq!([&kernel, &merged, &candidate].map(operand_defects), [3, 4, 3]);
    assert!(reclose(&kernel, &merged, MM).is_none());

    // Even a crack in the first merged box cannot justify losing a triangle
    // there when the kernel kept that shell intact.
    let merged = pair(shift_rear(far_split(0.022), L - 0.002), intact);
    assert_eq!(operand_defects(&merged), 4);
    assert!(reclose(&kernel, &merged, MM).is_none());
}

#[test]
fn a_repair_worse_than_the_merged_operand_is_refused() {
    let kernel = far_split(0.020);
    // This one-step mismatch vanishes on conversion to metres. Snapping the
    // split back to the kernel would cost a triangle in the now intact box.
    let merged = shift_rear(far_split(0.022), L.next_down());
    assert!(!strict_closed_mesh(&merged));
    assert_eq!([&kernel, &merged].map(operand_defects), [3, 0]);
    assert!(reclose(&kernel, &merged, MM).is_none());
    // A larger mismatch survives conversion and leaves four unmatched edges.
    let shifted = shift_rear(far_split(0.022), L - 0.002);
    assert_eq!(operand_defects(&shifted), 4);
    let repaired = reclose(&kernel, &shifted, MM).expect("the same shell improves");
    assert_eq!(operand_defects(&repaired), 3);
}

/// Even when both kernel shells lose a triangle, the repaired first shell
/// cannot borrow the second shell's four unmatched edges from the merge.
#[test]
fn each_shell_must_do_as_well_as_its_own_merged_operand() {
    let thin = far_split(0.020);
    let intact = with_mid_at(kernel(), 0.020);
    let shifted = shift_rear(intact.clone(), L - 0.002);
    let kernel = pair(thin.clone(), thin.clone());
    let merged = pair(far_split(0.022), shifted);
    assert_eq!([&kernel, &merged].map(operand_defects), [6, 4]);
    assert!(reclose(&kernel, &merged, MM).is_none());

    // Move the mismatch onto the first shell. Reversing the order of the
    // kernel faces must not change which shell the repair is judged against.
    let first = thin.indices.len();
    let mut kernel = pair(thin, intact.clone());
    let merged = pair(shift_rear(far_split(0.022), L - 0.002), intact);
    kernel.indices.rotate_left(first);
    let repaired = reclose(&kernel, &merged, MM).expect("only the damaged shell changes");
    assert_eq!([&kernel, &merged, &repaired].map(operand_defects), [3, 4, 3]);
}

/// The box with a small patch `a, b, c, d` in its top face, whose surroundings
/// always use the kernel's points.
fn with_patch(patch: impl Fn([[f32; 3]; 4]) -> [[[f32; 3]; 3]; 2], points: [[f32; 2]; 4]) -> Mesh {
    let at = |[x, y]: [f32; 2]| [10.0 + x, 10.0 + y, L];
    let [a, b, c, d] = PATCH.map(at);
    let [s0, s1, s2, s3] = [[0.0, 0.0, L], [L, 0.0, L], [L, L, L], [0.0, L, L]];
    let mut faces = kernel_faces();
    faces.retain(|face| face.iter().any(|p| p[2] != L));
    faces.extend([[s0, s1, c], [s0, c, b], [s0, b, a], [s1, d, c], [s1, s2, d], [s2, s3, d], [s3, a, d], [s3, s0, a]]);
    faces.extend(patch(points.map(at)));
    mesh(&faces)
}

const PATCH: [[f32; 2]; 4] = [[0.0, 0.0], [0.1, 0.020], [0.2, 0.0], [0.1, 0.1]];

/// Every corner is within reach, but putting them back folds one triangle over
/// its neighbour. Closure, pairing and volume do not see that, and the area
/// changes by far less than its limit.
#[test]
fn corners_that_would_turn_a_triangle_over_are_not_put_back() {
    let kernel = with_patch(|[a, b, c, d]| [[a, b, d], [b, c, d]], PATCH);
    let merged = with_patch(|[a, b, c, d]| [[a, b, c], [a, c, d]], [[0.0, 0.015], [0.1, 0.010], [0.2, 0.015], [0.1, 0.1]]);
    assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
    assert!(!strict_closed_mesh(&merged), "premise: merging opened it");
    assert!(reclose(&kernel, &merged, MM).is_none());
    // The same shifts on the kernel's own two triangles turn nothing over.
    let merged = with_patch(|[a, b, c, d]| [[a, b, d], [b, c, d]], [[0.0, 0.015], [0.1, 0.010], [0.2, 0.015], [0.1, 0.1]]);
    assert!(reclose(&kernel, &merged, MM).is_some());
}

#[test]
fn an_invalid_unit_scale_is_refused() {
    let (kernel, merged) = (kernel(), shifted());
    assert!(!strict_closed_mesh(&merged), "premise: the shifted corner opens it");
    assert!(reclose(&kernel, &merged, MM).is_some(), "control");
    for scale in [0.0, -MM, 1.0e-50, f64::MIN_POSITIVE, f64::NAN, f64::INFINITY] {
        assert!(reclose(&kernel, &merged, scale).is_none(), "scale {scale}");
    }
}

/// At 2^47 m the cell of a coordinate no longer fits an `i64`.
#[test]
fn coordinates_beyond_the_grid_are_refused() {
    let far = |mut mesh: Mesh| {
        mesh.positions.iter_mut().for_each(|v| *v *= 2.0_f32.powi(47) / L);
        mesh
    };
    for sign in [1.0, -1.0] {
        let [kernel, merged] = [kernel(), merged([L, 0.0, L])].map(|mesh| {
            let mut mesh = far(mesh);
            // Turned half round about z, so the solid keeps its orientation.
            mesh.positions.chunks_exact_mut(3).for_each(|p| (p[0], p[1]) = (sign * p[0], sign * p[1]));
            mesh
        });
        assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
        assert!(reclose(&kernel, &merged, 1.0).is_none());
    }
}

/// The box with `n` points on the edge the front face was merged along.
fn many_points(n: usize) -> [Mesh; 2] {
    let ring: Vec<[f32; 3]> = (0..=n + 1).map(|i| [L * i as f32 / (n + 1) as f32, 0.0, 0.0]).collect();
    let mut shared = without_front().split_off(3);
    shared.push([[0.0, L, 0.0], [L, L, 0.0], [L, 0.0, 0.0]]);
    shared.extend(ring.windows(2).map(|p| [[0.0, L, 0.0], p[1], p[0]]));
    let mut kernel = shared.clone();
    kernel.push([[0.0, 0.0, L], [L, 0.0, 0.0], [L, 0.0, L]]);
    kernel.extend(ring.windows(2).map(|p| [[0.0, 0.0, L], p[0], p[1]]));
    shared.extend(quad([0.0, 0.0, 0.0], [L, 0.0, 0.0], [L, 0.0, L], [0.0, 0.0, L]));
    [mesh(&kernel), mesh(&shared)]
}

/// The split tries every open edge against every open end, so its work grows
/// with the square of the points.
#[test]
fn a_repair_that_needs_too_much_work_is_skipped() {
    for (n, repaired) in [(100, true), (1500, false)] {
        let [kernel, merged] = many_points(n);
        assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
        assert!(!strict_closed_mesh(&merged), "premise: merging opened it");
        assert_eq!(reclose(&kernel, &merged, MM).is_some(), repaired, "{n} points");
    }
}

/// Thousands of kernel points in one cell are compared with every corner there.
#[test]
fn a_crowded_cell_is_not_searched_without_a_limit() {
    let mut kernel = kernel();
    // Unused points, so the cut itself stays closed.
    let dust = (0..3000).flat_map(|i| [f32::from(i as u16) * 1.0e-6, 0.001, 0.001]);
    kernel.positions.extend(dust);
    assert!(strict_closed_mesh(&kernel), "premise: the kernel cut is closed");
    assert!(reclose(&kernel, &shifted(), MM).is_none());
}
