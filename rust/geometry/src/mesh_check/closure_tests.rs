// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for [`super`]'s mesh-topology predicates. Split into a
//! `*_tests.rs` file (module-size-ratchet exempt) and attached via `#[path]`,
//! the shape `csg_tests.rs` / `prism_cut_tests.rs` already use.
//!
//! Each test below pairs the new multiplicity reading with the OLD signed
//! predicates on the SAME mesh. That pairing is the point: a test that only
//! asserted `over_used == 1` would still pass if `directed_closed` had been
//! quietly strengthened to catch the same thing, and the reader could not tell
//! which predicate was load-bearing. Asserting that the signed tally says
//! "closed" on a mesh the multiplicity sweep rejects pins the gap this module
//! exists to close.

use super::{closed_or_hairline, directed_closed, edge_multiplicity_defects, ClosureVerdict};
use crate::mesh::Mesh;

/// Build a mesh from raw vertex positions and triangle indices. Flat list, no
/// welding: `edge_multiplicity_defects` keys on the coordinates themselves, so
/// a vertex spelled twice with identical numbers is one point to it (which is
/// the production situation — the kernel's output is flat-shaded, and its
/// interner makes a shared corner bit-identical at every use).
fn mesh_of(positions: &[[f64; 3]], tris: &[[u32; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    for p in positions {
        mesh.positions.push(p[0] as f32);
        mesh.positions.push(p[1] as f32);
        mesh.positions.push(p[2] as f32);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    for t in tris {
        mesh.indices.extend_from_slice(t);
    }
    mesh
}

/// A closed, correctly wound unit tetrahedron: the control. Every predicate
/// must accept it, so a later failure elsewhere cannot be blamed on the
/// fixture builder.
fn tetrahedron() -> Mesh {
    mesh_of(
        &[
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
        ],
        &[[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]],
    )
}

/// A closed, correctly wound square bipyramid (octahedron) whose equator sits
/// at `z_base`, so two of them can be stacked a chosen distance apart.
fn bipyramid(z_base: f64) -> Mesh {
    let z = z_base;
    mesh_of(
        &[
            [1.0, 0.0, z],
            [0.0, 1.0, z],
            [-1.0, 0.0, z],
            [0.0, -1.0, z],
            [0.0, 0.0, z + 1.0],
            [0.0, 0.0, z - 1.0],
        ],
        &[
            [0, 1, 4],
            [1, 2, 4],
            [2, 3, 4],
            [3, 0, 4],
            [1, 0, 5],
            [2, 1, 5],
            [3, 2, 5],
            [0, 3, 5],
        ],
    )
}

/// A closed, correctly wound unit-square slab of thickness `t`.
fn slab(t: f64) -> Mesh {
    mesh_of(
        &[
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [1.0, 1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, t],
            [1.0, 0.0, t],
            [1.0, 1.0, t],
            [0.0, 1.0, t],
        ],
        &[
            [0, 2, 1],
            [0, 3, 2], // bottom
            [4, 5, 6],
            [4, 6, 7], // top
            [0, 1, 5],
            [0, 5, 4], // -Y
            [1, 2, 6],
            [1, 6, 5], // +X
            [2, 3, 7],
            [2, 7, 6], // +Y
            [3, 0, 4],
            [3, 4, 7], // -X
        ],
    )
}

#[test]
fn a_closed_tetrahedron_has_no_multiplicity_defect() {
    let m = tetrahedron();
    assert!(directed_closed(&m), "control fixture must be directed-closed");
    assert_eq!(
        edge_multiplicity_defects(&m),
        super::EdgeMultiplicityDefects::default(),
        "a closed, consistently wound solid must carry no multiplicity defect"
    );
}

/// #4796: both public meanings come from one cached directed-edge walk.
/// This pins the two verdicts; source review and the recorded performance audit
/// pin the structural sharing, which has no intentionally changed output.
#[test]
fn closure_verdict_preserves_strict_and_emit_semantics_4796() {
    let closed = tetrahedron();
    let verdict = ClosureVerdict::for_mesh(&closed);
    assert!(verdict.is_directed_closed());
    assert!(verdict.closed_enough_to_emit());

    let open = mesh_of(
        &[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
        &[[0, 1, 2]],
    );
    let verdict = ClosureVerdict::for_mesh(&open);
    assert!(!verdict.is_directed_closed());
    assert!(!verdict.closed_enough_to_emit());

    let empty = Mesh::new();
    let verdict = ClosureVerdict::for_mesh(&empty);
    assert!(!verdict.is_directed_closed());
    assert!(!verdict.closed_enough_to_emit());
}

/// A closed 1000-unit tetrahedron whose apex is spelled 0.04 units apart in
/// ONE of its three triangles: a sub-0.1 mm seam when the unit is the
/// millimetre, a 4 cm hole when it is the metre (#7982).
pub(crate) fn split_apex_tetrahedron() -> Mesh {
    mesh_of(
        &[
            [0.0, 0.0, 0.0],
            [1000.0, 0.0, 0.0],
            [0.0, 1000.0, 0.0],
            [0.0, 0.0, 1000.0],
            [0.0, 0.04, 1000.0],
        ],
        &[[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 4]],
    )
}

/// #7982: the closure verdict's 0.1 mm grid is a physical length, so it has to
/// follow the mesh's unit. Read as millimetres the split apex is one grid
/// point and the tetrahedron is closed; read as metres it is a real hole the
/// hairline slack (0.2 mm) does not cover. Scale 1.0 is the metre verdict.
#[test]
fn closure_verdict_grid_follows_the_length_unit_7982() {
    let mesh = split_apex_tetrahedron();
    let mm = ClosureVerdict::for_mesh_in_units(&mesh, 0.001);
    assert!(mm.is_directed_closed(), "a 0.04 mm seam is inside the 0.1 mm grid");
    let metres = ClosureVerdict::for_mesh_in_units(&mesh, 1.0);
    assert!(!metres.closed_enough_to_emit(), "a 4 cm hole is not a hairline");
    assert!(!ClosureVerdict::for_mesh(&mesh).closed_enough_to_emit());
    for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert!(
            !ClosureVerdict::for_mesh_in_units(&mesh, bad).closed_enough_to_emit(),
            "an unusable scale ({bad}) falls back to the metre grid"
        );
    }
}

/// THREE triangles on one shared edge: the fin. The signed tally nets to zero
/// on that edge (two uses one way, one the other, plus the fin's own boundary
/// is what actually fails there), so the interesting assertion is the doubled
/// case below; this one pins the count itself.
#[test]
fn an_edge_used_by_three_triangles_is_over_used() {
    let m = mesh_of(
        &[
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, 1.0],
        ],
        &[[0, 1, 2], [1, 0, 3], [0, 1, 4]],
    );
    let d = edge_multiplicity_defects(&m);
    assert_eq!(d.over_used, 1, "edge 0-1 is used by three triangles");
    assert_eq!(d.same_direction, 0);
}

/// The case that motivates the whole predicate: a DOUBLED coincident surface.
/// Every edge is used four times, two each way, so the signed tally cancels
/// exactly and BOTH existing predicates call this closed. Only the unsigned
/// multiplicity sweep sees it. The two shells are bit-identical here, which is
/// what makes them one surface twice rather than two surfaces near each other
/// — see `two_solids_a_hair_apart_are_not_one_non_manifold_solid` below for
/// the case this must NOT be confused with.
///
/// If this test ever goes green on the `directed_closed` assertion below, the
/// signed predicate changed meaning and this module's justification needs
/// re-reading — that is deliberate, not an over-tight assertion.
#[test]
fn a_doubled_coincident_shell_reads_as_closed_to_the_signed_tally() {
    let mut m = tetrahedron();
    let dup = m.clone();
    m.merge(&dup);

    assert!(
        directed_closed(&m),
        "the signed tally cancels a doubled shell to zero — this is the blind spot"
    );
    assert!(
        closed_or_hairline(&m),
        "the hairline predicate inherits the same signed cancellation"
    );

    let d = edge_multiplicity_defects(&m);
    assert_eq!(
        d.over_used, 6,
        "all six tetrahedron edges are used four times by the doubled shell"
    );
    assert_eq!(d.same_direction, 0);
}

/// Two triangles sharing an edge in the SAME direction: one of them is wound
/// backwards. Distinct from `over_used` (only two uses), and distinct from an
/// open edge (two uses, not one).
#[test]
fn two_same_direction_uses_of_one_edge_are_a_winding_defect() {
    let m = mesh_of(
        &[
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
        ],
        // Both triangles traverse 0 -> 1; a consistent pair would run 1 -> 0
        // in the second.
        &[[0, 1, 2], [0, 1, 3]],
    );
    let d = edge_multiplicity_defects(&m);
    assert_eq!(d.same_direction, 1, "edge 0-1 is traversed twice the same way");
    assert_eq!(d.over_used, 0);
}

/// An OPEN shell is deliberately NOT a multiplicity defect. This is the
/// separation the gate depends on: T-junction tessellation produces
/// singly-used edges constantly, and a predicate that flagged them would
/// inherit that false-positive rate. The open reading stays with
/// `directed_closed` / `closed_or_hairline`.
#[test]
fn an_open_boundary_is_not_a_multiplicity_defect() {
    let m = mesh_of(
        &[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
        &[[0, 1, 2]],
    );
    assert!(!directed_closed(&m), "a lone triangle is open");
    assert!(
        edge_multiplicity_defects(&m).is_clean(),
        "singly-used edges are the OPEN reading, not the multiplicity reading"
    );
}

/// A triangle with two corners at the SAME point bounds nothing; its uses must
/// not be counted. (Its neighbours here are the tetrahedron's, so if the skip
/// were missing they would show up as extra uses on a real edge.)
#[test]
fn a_triangle_with_two_coincident_corners_is_skipped() {
    let mut m = tetrahedron();
    let base = (m.positions.len() / 3) as u32;
    for p in [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 0.0, 0.0]] {
        m.positions.push(p[0]);
        m.positions.push(p[1]);
        m.positions.push(p[2]);
        m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    m.indices.extend_from_slice(&[base, base + 1, base + 2]);

    assert!(
        edge_multiplicity_defects(&m).is_clean(),
        "a zero-area triangle must contribute no edge uses"
    );
}

/// The regression this predicate's EXACT keying exists for. Two closed,
/// perfectly manifold bipyramids sitting 0.03 mm apart — closer than the
/// 0.1 mm cell the sibling predicates snap to. Under a snapped key their
/// vertices collide, their edges fuse, and the fused entries report four uses
/// apiece: `over_used = 12` (measured by re-instating the snapped key), every
/// one of it invented. Under exact keys they are what they are, two separate
/// solids.
///
/// 0.03 mm is not arbitrary: it has to be under the sibling predicates' cell
/// so the assertion below distinguishes the two keyings rather than agreeing
/// with both.
#[test]
fn two_solids_a_hair_apart_are_not_one_non_manifold_solid() {
    let mut m = bipyramid(0.0);
    let offset = bipyramid(0.000_03);
    m.merge(&offset);

    let d = edge_multiplicity_defects(&m);
    assert!(
        d.is_clean(),
        "two manifold solids 0.03 mm apart are still two manifold solids, got {d:?}"
    );
}

/// The same failure in the other geometry that trips it: a single slab thinner
/// than the sibling predicates' cell. Snap it and the two faces land on one
/// plane, the diagonal is used by four triangles (`over_used = 1`, measured the
/// same way), and a perfectly good thin layer reads as non-manifold. Real
/// models are full of these — a finish layer, a gasket, a sheet-metal fold.
#[test]
fn a_slab_thinner_than_the_snap_cell_carries_no_defect() {
    let m = slab(0.000_05);
    let d = edge_multiplicity_defects(&m);
    assert!(
        d.is_clean(),
        "a 0.05 mm-thick closed slab is manifold, got {d:?}"
    );
}

#[test]
fn is_watertight_is_the_strict_grid_definition() {
    let tet = tetrahedron();
    assert!(super::is_watertight(&tet));
    // One face short: open.
    let mut open = tet.clone();
    open.indices.truncate(9);
    assert!(!super::is_watertight(&open));
    // One face flipped: two edges run the same way, so not strictly paired.
    let mut flipped = tet;
    flipped.indices.swap(1, 2);
    assert!(!super::is_watertight(&flipped));
    assert!(!super::is_watertight(&Mesh::new()), "empty is not watertight");
}

// ---------------------------------------------------------------------------
// #14048 packet A023: the ledger, closure and measure fixes.
// ---------------------------------------------------------------------------

/// A rejected walk stops at the degenerate triangle, so the closed tetrahedron
/// before it is all the ledger saw. Its defect counts must not read that
/// prefix as a clean mesh.
#[test]
fn a_rejected_ledger_reports_no_clean_counts_14048() {
    use super::{Degenerate, EdgeLedger, VertexKey};
    let mut mesh = tetrahedron();
    mesh.indices.extend_from_slice(&[0, 0, 1]);
    let ledger = EdgeLedger::build(&mesh, VertexKey::Bits, Degenerate::Reject);
    assert!(ledger.rejected());
    assert!(!ledger.directed_closed(), "control: the all-edges predicates already refuse");
    assert_eq!(ledger.undirected_defects(), usize::MAX);
    assert!(!ledger.multiplicity_defects().is_clean());
    // The same mesh walked without rejection still counts normally.
    let skip = EdgeLedger::build(&mesh, VertexKey::Bits, Degenerate::SkipTriangle);
    assert_eq!(skip.undirected_defects(), 0);
    assert!(skip.multiplicity_defects().is_clean());
}

/// A subnormal metres-per-unit scale divides the 0.1 mm pitch past
/// `f64::MAX`. The verdict falls back to the metre grid instead of keying every
/// vertex to 0 and calling a closed tetrahedron open.
#[test]
fn a_subnormal_unit_scale_keeps_the_metre_grid_14048() {
    let mesh = tetrahedron();
    let subnormal = f64::from_bits(1);
    assert!(ClosureVerdict::for_mesh(&mesh).is_directed_closed());
    let verdict = ClosureVerdict::for_mesh_in_units(&mesh, subnormal);
    assert!(verdict.is_directed_closed());
    assert!(verdict.closed_enough_to_emit());
}

/// `directed_closed_exact` keys on raw bits, so a NaN or infinite corner pairs
/// with itself; a partial trailing triangle and a lone partial triangle have no
/// edges. None of them is a closed shell.
#[test]
fn directed_closed_exact_refuses_partial_and_non_finite_shells_14048() {
    use super::directed_closed_exact;
    assert!(directed_closed_exact(&tetrahedron()), "control");

    let mut trailing = tetrahedron();
    trailing.indices.push(0);
    assert!(!directed_closed_exact(&trailing), "a trailing partial triangle");

    let mut lone = tetrahedron();
    lone.indices = vec![0, 1];
    assert!(!directed_closed_exact(&lone), "only a partial triangle");

    for bad in [f32::NAN, f32::INFINITY] {
        let mut apex = tetrahedron();
        apex.positions[11] = bad;
        assert!(!directed_closed_exact(&apex), "apex z = {bad}");
    }
}

/// An unreferenced position far from the surface (left behind by a triangle
/// cleanup) is not part of the operand's extent. Counted, it moved the volume
/// reference half a kilometre away and the closed sum lost its precision.
#[test]
fn volume_reference_ignores_unreferenced_positions_14048() {
    use super::{signed_volume, volume_reference};
    let clean = tetrahedron();
    let mut orphaned = tetrahedron();
    orphaned.positions.extend_from_slice(&[1.0e6, 1.0e6, 1.0e6]);
    orphaned.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    assert_eq!(volume_reference(&orphaned), volume_reference(&clean));
    assert_eq!(signed_volume(&orphaned).to_bits(), signed_volume(&clean).to_bits());
    assert!((signed_volume(&clean) - 1.0 / 6.0).abs() < 1.0e-12);

    // No triangle references anything: the whole buffer is the extent.
    let mut bare = tetrahedron();
    bare.indices.clear();
    assert_eq!(volume_reference(&bare), [0.5, 0.5, 0.5]);
}

/// `surface_area` reads whole triangles; a trailing index it cannot check is
/// invalid geometry, which has no measurement.
#[test]
fn surface_area_refuses_a_trailing_partial_triangle_14048() {
    use super::surface_area;
    let mesh = tetrahedron();
    assert!(surface_area(&mesh).is_some_and(|a| a > 0.0), "control");
    let mut trailing = tetrahedron();
    trailing.indices.extend_from_slice(&[0, 99]);
    assert_eq!(surface_area(&trailing), None);
}

/// The census measure leaves out triangles with no positive finite area,
/// NaN included, and still reads the finite ones.
#[test]
fn triangle_shape_leaves_out_nan_triangles_14048() {
    use super::triangle_shape;
    let mut mesh = tetrahedron();
    let base = triangle_shape(&mesh);
    assert_eq!(base.slivers, 0);
    mesh.positions.extend_from_slice(&[f32::NAN, 0.0, 0.0]);
    mesh.indices.extend_from_slice(&[0, 1, 4]);
    assert_eq!(triangle_shape(&mesh), base);
}
