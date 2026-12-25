// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::router::voids::geom::mesh_signed_volume;
use nalgebra::{Point3, Vector3};

fn push_triangle(mesh: &mut Mesh, points: [[f64; 3]; 3]) {
    let base = mesh.vertex_count() as u32;
    for p in points {
        mesh.add_vertex(Point3::new(p[0], p[1], p[2]), Vector3::zeros());
    }
    mesh.add_triangle(base, base + 1, base + 2);
}

fn tetrahedron(offset: f64) -> Mesh {
    let mut mesh = Mesh::new();
    let p = |x, y, z| [offset + x, y, z];
    for tri in [
        [p(0.0, 0.0, 0.0), p(1.0, 0.0, 0.0), p(0.0, 1.0, 0.0)],
        [p(0.0, 0.0, 0.0), p(0.0, 0.0, 1.0), p(1.0, 0.0, 0.0)],
        [p(0.0, 0.0, 0.0), p(0.0, 1.0, 0.0), p(0.0, 0.0, 1.0)],
        [p(1.0, 0.0, 0.0), p(0.0, 0.0, 1.0), p(0.0, 1.0, 0.0)],
    ] {
        push_triangle(&mut mesh, tri);
    }
    mesh
}

#[test]
fn issue_7633_refinement_rejects_grid_collapse_only_for_certified_repairs() {
    let probe = tetrahedron(0.0);
    assert!(can_adopt_refinement(ConsolidationBoundary::CertifiedRemote, &probe));
    let mut refined = probe.clone();
    // A nonzero-area face whose three vertices collapse into one grid cell
    // is invisible to the coarse closure walk, but invalidates the certificate.
    push_triangle(&mut refined, [
        [2.0, 0.0, 0.0], [2.000_001, 0.0, 0.0], [2.0, 0.000_001, 0.0],
    ]);
    assert!(super::super::directed_closed(&refined));
    assert!(closed_enough_to_emit(&refined));
    assert!(!kernel_grid::is_closed(&refined));
    assert!(can_adopt_refinement(ConsolidationBoundary::Established, &refined));
    assert!(!can_adopt_refinement(ConsolidationBoundary::CertifiedRemote, &refined));
}

#[test]
fn issue_7633_seam_adoption_preserves_certified_kernel_boundary() {
    let original = tetrahedron(0.0);
    let mut damaged = original.clone();
    push_triangle(&mut damaged, [
        [2.0, 0.0, 0.0], [2.000_001, 0.0, 0.0], [2.0, 0.000_001, 0.0],
    ]);
    assert!(super::super::directed_closed(&damaged));
    assert!(!kernel_grid::is_closed(&damaged));
    let retained = adopt_seam_closure(original.clone(), Some(damaged.clone()), ConsolidationBoundary::CertifiedRemote);
    assert!(kernel_grid::is_closed(&retained));
    assert_eq!(retained.positions, original.positions);
    assert_eq!(retained.indices, original.indices);
    let established = adopt_seam_closure(original.clone(), Some(damaged.clone()), ConsolidationBoundary::Established);
    assert_eq!(established.indices, damaged.indices);
    let healthy = tetrahedron(2.0);
    let adopted = adopt_seam_closure(original, Some(healthy.clone()), ConsolidationBoundary::CertifiedRemote);
    assert_eq!(adopted.positions, healthy.positions);
    assert!(kernel_grid::is_closed(&adopted));
}

#[test]
fn issue_7633_finalizer_preserves_kernel_grid_closure_across_hygiene() {
    let (a, b, c, d, apex) = (
        [0.0, 0.000_049, 0.0], [1.0, 0.000_049, 0.0],
        [0.0, 1.0, 0.0], [0.5, 0.000_061, 0.0], [0.0, 0.0, 1.0],
    );
    let mut candidate = Mesh::new();
    for face in [[a, b, d], [a, d, c], [d, b, c], [a, apex, b],
        [a, c, apex], [b, apex, c]] {
        push_triangle(&mut candidate, face);
    }
    // One f32 seam copy differs within the SAME kernel cell. Exact-bit
    // closure cannot stand in for the source's kernel-grid certificate.
    candidate.positions[0] = f32::EPSILON;
    assert!(!crate::exact_topology::strict_closed_mesh(&candidate));
    assert!(kernel_grid::is_closed(&candidate));
    let mut cleaned = candidate.clone();
    cleaned.clean_degenerate();
    assert!(!kernel_grid::is_closed(&cleaned),
        "dropping the 12 micrometre face opens a real grid boundary");
    let (finished, _) = finish_cut_verdict(
        candidate.clone(), &candidate, ConsolidationBoundary::CertifiedRemote,
    ).expect("normalization must preserve the certified candidate");
    assert!(kernel_grid::is_closed(&finished));
    assert!(closed_enough_to_emit(&finished));
    assert_eq!(finished.triangle_count(), candidate.triangle_count());
}

/// A sliver whose apex the neighbouring faces end at: dropping it by
/// index leaves the opposite face spanning A-B while they stop at D.
fn tetrahedron_with_sliver_on_one_edge() -> Mesh {
    let (a, b, c, d, apex) = (
        [0.0, 0.000_049, 0.0], [1.0, 0.000_049, 0.0],
        [0.0, 1.0, 0.0], [0.5, 0.000_061, 0.0], [0.0, 0.0, 1.0],
    );
    let mut mesh = Mesh::new();
    for face in [[a, b, d], [a, d, c], [d, b, c], [a, apex, b], [a, c, apex], [b, apex, c]] {
        push_triangle(&mut mesh, face);
    }
    mesh
}

#[test]
fn a_dropped_sliver_is_repaired_instead_of_left_as_a_hairline() {
    let candidate = tetrahedron_with_sliver_on_one_edge();
    assert!(super::super::directed_closed(&candidate), "premise: the candidate is closed");
    let mut by_index = candidate.clone();
    by_index.clean_degenerate();
    assert_eq!(by_index.triangle_count(), 5, "premise: cleanup drops the 12 micrometre face");
    assert!(
        closed_enough_to_emit(&by_index) && !super::super::directed_closed(&by_index),
        "premise: index-only cleanup leaves a T-junction the hairline bar tolerates"
    );

    let (finished, directed) =
        finish_cut_verdict(candidate.clone(), &candidate, ConsolidationBoundary::Established)
            .expect("a closed candidate finishes");
    assert!(directed && super::super::directed_closed(&finished), "the finish is strictly closed");
    assert_eq!(finished.triangle_count(), 6, "the face across the sliver is split at its apex");
    assert!(!finished.needs_degenerate_cleanup());
}

#[test]
fn refinement_is_adopted_only_when_its_cleanup_stays_closed() {
    // Closed as refined, and still closed once its sliver is repaired.
    let repairable = tetrahedron_with_sliver_on_one_edge();
    assert!(can_adopt_refinement(ConsolidationBoundary::Established, &repairable));

    // A sliver strip no apex repair can close: a 12 micrometre face with
    // two long sides. Dropping it opens the solid along both.
    let (h, n) = (0.000_012, 0.000_05);
    let (a, b, c, d) = ([0.0, n, 0.0], [1.0, n, 0.0], [1.0, n + h, 0.0], [0.0, n + h, 0.0]);
    let (e, apex) = ([0.5, 1.0, 0.0], [0.5, 0.3, 1.0]);
    let mut strip = Mesh::new();
    for face in [
        [a, b, c], [a, c, d], [d, c, e],
        [a, apex, b], [b, apex, c], [c, apex, e], [e, apex, d], [d, apex, a],
    ] {
        push_triangle(&mut strip, face);
    }
    assert!(super::super::directed_closed(&strip), "premise: the refined mesh is closed");
    let mut cleaned = strip.clone();
    cleaned.clean_degenerate_by_splits();
    assert!(!super::super::directed_closed(&cleaned), "premise: its cleanup opens it");
    assert!(!can_adopt_refinement(ConsolidationBoundary::Established, &strip));
}

#[test]
fn weld_created_degenerate_is_cleaned_before_return_4754() {
    let host = tetrahedron(100.0);
    let mut candidate = host.clone();
    push_triangle(
        &mut candidate,
        [[100.0, 0.0, 0.0], [100.000_03, 0.0, 0.0], [100.0, 0.1, 0.0]],
    );
    let mut first_clean = candidate.clone();
    first_clean.clean_degenerate();
    assert_eq!(
        first_clean.triangle_count(),
        5,
        "premise: cleaning alone keeps the sliver"
    );
    let mut welded = dedup_cut_vertices(&first_clean, &host);
    welded.clean_degenerate();
    assert_eq!(
        welded.triangle_count(),
        4,
        "premise: the weld creates the removable triangle"
    );

    let finished = finish_cut(candidate, &host).expect("the hygienic tetrahedron is closed");
    assert_eq!(finished.triangle_count(), 4);
    assert!(closed_enough_to_emit(&finished));
}

#[test]
fn cleaned_orphan_cannot_seed_the_weld_pool_4754() {
    let mut candidate = Mesh::new();
    candidate.add_vertex(Point3::new(100.000_02, 0.0, 0.0), Vector3::zeros());
    candidate.merge(&tetrahedron(100.000_04));
    candidate.indices.extend_from_slice(&[0, 1, 1]);
    let referenced_x = candidate.positions[3];

    let finished = finish_cut(candidate, &Mesh::new()).expect("the tetrahedron is closed");
    assert_eq!(
        finished.positions[3], referenced_x,
        "an unreferenced earlier vertex must not displace a surviving seam vertex"
    );
    assert!(closed_enough_to_emit(&finished));
}

#[test]
fn closed_unclean_candidate_remains_the_compatibility_fallback_4754() {
    let mut candidate = Mesh::new();
    // Each tetrahedron has one face split through D. A-B-D is only 12 µm
    // high and hygiene removes it, but its vertices straddle the closure
    // grid's rounding boundary (49/61 µm), so the missing patch is real to
    // the audit. Twenty-two components exceed the deliberately bounded
    // hairline matcher and make the cleaned candidate unambiguously open.
    for component in 0..22 {
        let x = component as f64 * 2.0;
        let (a, b, c, d, apex) = (
            [x, 0.000_049, 0.0],
            [x + 1.0, 0.000_049, 0.0],
            [x, 1.0, 0.0],
            [x + 0.5, 0.000_061, 0.0],
            [x, 0.0, 1.0],
        );
        for tri in [
            [a, b, d],
            [a, d, c],
            [d, b, c],
            [a, apex, b],
            [a, c, apex],
            [b, apex, c],
        ] {
            push_triangle(&mut candidate, tri);
        }
    }
    assert!(
        closed_enough_to_emit(&candidate),
        "premise: the subdivided tetrahedron is closed"
    );
    let mut cleaned = candidate.clone();
    cleaned.clean_degenerate();
    assert_eq!(
        cleaned.triangle_count(),
        110,
        "premise: hygiene removes each thin face"
    );
    assert!(
        !closed_enough_to_emit(&cleaned),
        "premise: removing that face opens the tetrahedron"
    );

    let finished = finish_cut(candidate.clone(), &candidate).expect("compatibility fallback");
    assert_eq!(finished.indices, candidate.indices);
    assert_eq!(finished.positions, candidate.positions);
    assert!(closed_enough_to_emit(&finished));
}

fn indexed(points: &[[f32; 3]], faces: &[[u32; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    mesh.positions = points.concat();
    mesh.normals = vec![0.0; mesh.positions.len()];
    mesh.indices = faces.concat();
    mesh
}

/// The tetrahedron of four corners given in the order of an outward one.
fn with_tetrahedron(mut mesh: Mesh, corners: [[f32; 3]; 4]) -> Mesh {
    mesh.merge(&indexed(&corners, &[[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]));
    mesh
}

fn flake() -> Mesh {
    with_tetrahedron(Mesh::new(), [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [40e-6, 0.0, 8e-6]])
}

/// A solid with a face 1 m long and 62 less `near` micrometres wide, which no
/// split replaces.
fn thin_faced(near: f32) -> Mesh {
    indexed(
        &[[0.0, near, 0.0], [1.0, near, 0.0], [1.0, 62e-6, 0.0], [0.0, 62e-6, 0.0], [0.5, 1.0, 0.0], [0.5, 0.3, 1.0]],
        &[[0, 2, 1], [0, 3, 2], [3, 4, 2], [0, 1, 5], [1, 2, 5], [2, 4, 5], [4, 3, 5], [3, 0, 5]],
    )
}

/// The volume of the triangles whose corners all lie in the box.
fn volume_in(mesh: &Mesh, lo: [f32; 3], hi: [f32; 3]) -> f64 {
    let mut part = mesh.clone();
    let inside = |&i: &u32| (0..3).all(|a| (lo[a]..=hi[a]).contains(&mesh.positions[i as usize * 3 + a]));
    part.indices = mesh.indices.chunks_exact(3).filter(|t| t.iter().all(inside)).flatten().copied().collect();
    mesh_signed_volume(&part)
}

/// Cleaned, `candidate` has a gap, and the closure grid sees it or not. As the
/// last cut it stays exactly as it was made; with openings left it is finished
/// like any other cut.
fn stays_as_made_when_last(candidate: &Mesh, host: &Mesh, grid_sees_it: bool) {
    const ANY: ConsolidationBoundary = ConsolidationBoundary::Established;
    assert!(strict_closed_mesh(candidate), "premise: closed as it was made");
    let (cleaned, directed) = finish_cut_verdict(candidate.clone(), host, ANY).expect("a hairline is finished");
    assert!(cleaned.triangle_count() < candidate.triangle_count() && !strict_closed_mesh(&cleaned), "premise: a gap");
    assert_eq!(directed, !grid_sees_it, "premise: what the grid sees");

    let (last, directed) = finish_prism_cut(candidate.clone(), host, ANY, true).expect("closed");
    assert!(directed);
    assert_eq!((last.positions, last.indices), (candidate.positions.clone(), candidate.indices.clone()));

    let (more, _) = finish_prism_cut(candidate.clone(), host, ANY, false).expect("a hairline is finished");
    assert_eq!((more.positions, more.indices), (cleaned.positions, cleaned.indices));
}

/// Splitting the face across the dropped one would fold the flake flat.
#[test]
fn a_flake_keeps_its_volume_14343() {
    stays_as_made_when_last(&flake(), &flake(), false);
    let notched = indexed(
        &[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, 1.0, 0.0], [40e-6, 0.0, 8e-6], [0.5, 0.99, 0.0]],
        &[[0, 2, 4], [2, 1, 4], [1, 0, 4], [0, 1, 3], [1, 2, 3], [2, 0, 3]],
    );
    stays_as_made_when_last(&notched, &notched, false);
}

/// The weld onto the second host moves the near side by 0.2 micrometres, onto
/// the far side's line of the grid.
#[test]
fn a_thin_face_stays_14343() {
    stays_as_made_when_last(&thin_faced(50e-6), &thin_faced(50e-6), true);
    stays_as_made_when_last(&thin_faced(50e-6), &thin_faced(50.2e-6), false);
}

/// The next part is a needle that cleaning takes away. Welded with it, the tip
/// of the last part would move by a micrometre onto the needle and that part
/// would be flat, with every edge still in order.
#[test]
fn a_needle_that_stays_moves_no_other_part_14343() {
    let step = 2.0f32.powi(-20);
    for host in [flake(), thin_faced(50e-6)] {
        let needle = [[2.0, 0.0, 1.0], [2.25, 1e-6, 1.0], [2.5, 0.0, 1.0 + step], [3.0, 0.0, 1.0]];
        let part = [[1.25, -0.5, 1.0], [1.75, -0.75, 1.0], [1.75, -0.25, 1.0], [2.0, 0.0, 1.0 + step]];
        let cut = with_tetrahedron(with_tetrahedron(host.clone(), needle), part);
        let volume = |mesh: &Mesh| volume_in(mesh, [1.2, -1.0, 0.9], [2.0, 0.1, 1.1]);
        let made = volume(&cut);
        assert!((made / (f64::from(step) / 24.0) - 1.0).abs() < 1e-3, "premise: {made}");
        assert_eq!(volume(&dedup_cut_vertices(&cut, &host)), 0.0, "premise: the weld flattens it");
        for last in [false, true] {
            let (finished, _) = finish_prism_cut(cut.clone(), &host, ConsolidationBoundary::Established, last).expect("closed");
            assert!((volume(&finished) / made - 1.0).abs() < 1e-3, "last {last}: {}", volume(&finished));
        }
    }
}

/// Slivers make the pass after the exact kernel rebuild a mesh on a grid of
/// 0.1 mm, which moves the tip of a small part here. So a cut with openings
/// left must not hand them on.
#[test]
fn a_cut_with_openings_left_sets_off_no_rebuild_14343() {
    let small = [[0.506, 0.294, 0.99999], [0.518, 0.294, 0.99999], [0.509, 0.306, 0.99999], [0.5, 0.3, 1.00004]];
    let cut = with_tetrahedron(thin_faced(50e-6), small);
    let rebuilt = |mesh: &Mesh| crate::facet_weld::canonicalize_cut_vertices(mesh, None);
    let volume = |mesh: &Mesh| volume_in(mesh, [0.49, 0.29, 0.9999], [0.52, 0.31, 1.1]);
    let after = volume(&rebuilt(&cut).expect("premise: its slivers set it off"));
    assert!(after < 0.5 * volume(&cut), "premise: {after} of {}", volume(&cut));
    let (finished, _) = finish_prism_cut(cut.clone(), &cut, ConsolidationBoundary::Established, false).expect("a hairline is finished");
    assert!(rebuilt(&finished).is_none());
}

/// The cleanup that keeps a sliver leaves this one closed. The steps of a cut take
/// the sliver, and a gap of 14 micrometres is left; only that counts here.
#[test]
fn a_sliver_that_would_stay_is_no_reason_to_adopt_14343() {
    let refined = indexed(
        &[[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [70e-6, 0.0, 14e-6], [0.0, 0.0, 1e-6]],
        &[[5, 2, 1], [0, 4, 3], [4, 1, 3], [1, 2, 3], [0, 3, 2], [0, 1, 4]],
    );
    assert!(super::super::directed_closed(&refined), "premise: closed on the grid");
    let cleaned = |clean: fn(&mut Mesh)| {
        let mut mesh = refined.clone();
        clean(&mut mesh);
        mesh
    };
    let kept = cleaned(Mesh::clean_degenerate_watertight);
    assert!(super::super::directed_closed(&kept), "premise: the other cleanup leaves it closed");
    let by_index = cleaned(Mesh::clean_degenerate);
    assert!(!super::super::directed_closed(&by_index), "premise: without the sliver it is not");
    assert!(closed_enough_to_emit(&by_index), "premise: so the cleanup with splits decides");
    assert!(!can_adopt_refinement(ConsolidationBoundary::Established, &refined));
}
