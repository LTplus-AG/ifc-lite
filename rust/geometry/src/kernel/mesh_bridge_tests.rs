// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for `mesh_bridge` — split out of the module to keep it under its
//! size ratchet budget (`_tests.rs` siblings are ratchet-exempt).

use super::super::arrangement::cube_mesh;
use super::*;

fn mesh_volume(m: &Mesh) -> f64 {
    let vertex = |i: u32| {
        let b = (i as usize) * 3;
        [
            m.positions[b] as f64,
            m.positions[b + 1] as f64,
            m.positions[b + 2] as f64,
        ]
    };
    m.indices
        .chunks_exact(3)
        .map(|c| {
            let (a, bb, cc) = (vertex(c[0]), vertex(c[1]), vertex(c[2]));
            let cr = [
                bb[1] * cc[2] - bb[2] * cc[1],
                bb[2] * cc[0] - bb[0] * cc[2],
                bb[0] * cc[1] - bb[1] * cc[0],
            ];
            a[0] * cr[0] + a[1] * cr[1] + a[2] * cr[2]
        })
        .sum::<f64>()
        / 6.0
}

fn expect_cut(outcome: BatchSubtract, what: &str) -> Mesh {
    match outcome {
        BatchSubtract::Cut(m) => m,
        other => panic!("{what}: expected BatchSubtract::Cut, got {other:?}"),
    }
}

#[test]
fn snap_reconciles_near_coplanar_and_is_deterministic() {
    // coords closer than the grid snap to the SAME value (f32-flush → exact)
    assert_eq!(super::snap(1.0), super::snap(1.0 + 1e-6));
    assert_eq!(super::snap(2.5), super::snap(2.5 - 5e-6));
    // grid multiples (incl. integers) are exact fixed points
    assert_eq!(super::snap(3.0), 3.0);
    assert_eq!(super::snap(0.0), 0.0);
    assert_eq!(super::snap(7.0 / 65536.0), 7.0 / 65536.0);
    // distinct grid cells stay distinct
    assert_ne!(super::snap(1.0), super::snap(1.0 + 1e-3));
}

/// `mesh_to_tris` is documented panic-free against a triangle whose vertex
/// index runs past the end of `positions` (a truncated/corrupt buffer):
/// the offending triangle is silently dropped rather than indexing OOB.
#[test]
fn mesh_to_tris_drops_out_of_range_index_without_panicking() {
    let mut m = Mesh::new();
    // one real triangle (verts 0,1,2)...
    m.positions.extend_from_slice(&[0.0, 0.0, 0.0]);
    m.positions.extend_from_slice(&[1.0, 0.0, 0.0]);
    m.positions.extend_from_slice(&[0.0, 1.0, 0.0]);
    // ...then a second face referencing vertex index 5, which is past the
    // end of a 3-vertex positions buffer (truncated/corrupt data).
    m.indices.extend_from_slice(&[0, 1, 2, 0, 1, 5]);

    let tris = mesh_to_tris(&m);

    assert_eq!(tris.len(), 1, "malformed triangle (OOB index) must be dropped, not panic");
    assert_eq!(tris[0], [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]);
}

/// `mesh_to_tris` is documented panic-free against a non-finite (NaN/Inf)
/// position coordinate: the offending triangle is silently dropped rather
/// than propagating NaN into the exact-predicate kernel.
#[test]
fn mesh_to_tris_drops_non_finite_coordinate_without_panicking() {
    let mut m = Mesh::new();
    // valid triangle (verts 0,1,2)
    m.positions.extend_from_slice(&[0.0, 0.0, 0.0]);
    m.positions.extend_from_slice(&[1.0, 0.0, 0.0]);
    m.positions.extend_from_slice(&[0.0, 1.0, 0.0]);
    // NaN-poisoned vertex 3, referenced by a second face
    m.positions.extend_from_slice(&[f32::NAN, 0.0, 0.0]);
    // Inf-poisoned vertex 4, referenced by a third face
    m.positions.extend_from_slice(&[f32::INFINITY, 0.0, 0.0]);
    m.indices
        .extend_from_slice(&[0, 1, 2, 0, 1, 3, 0, 1, 4]);

    let tris = mesh_to_tris(&m);

    assert_eq!(
        tris.len(),
        1,
        "triangles touching a NaN or Inf coordinate must be dropped, not panic"
    );
    assert_eq!(tris[0], [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]);
}

#[test]
fn kernel_cuts_a_real_mesh() {
    // Round-trip through ifc-lite's Mesh: two cube meshes, subtract via the
    // kernel, and the result Mesh has the exact box−box volume.
    let host = tris_to_mesh(&cube_mesh(0.0, 2.0)); // vol 8
    let cutter = tris_to_mesh(&cube_mesh(1.0, 3.0)); // overlap [1,2]³ = 1
    let result = subtract(&host, &cutter);
    assert!(!result.indices.is_empty(), "subtract produced an empty mesh");
    let v = mesh_volume(&result);
    assert!((v - 7.0).abs() < 1e-3, "Mesh host−cutter volume = {v}, expected 7");
    // sanity: the round-tripped host mesh has volume 8
    assert!((mesh_volume(&host) - 8.0).abs() < 1e-4, "host round-trip volume wrong");
}

/// #5012: precise plane tags repair a union-only consolidation seam (#3914),
/// but applying that merge to an intermediate difference/intersection changes
/// the operands of later booleans and tore real fixture host #53374.
#[test]
fn boolean_outputs_scope_plane_tags_to_unions_5012() {
    let a = tris_to_mesh(&cube_mesh(0.0, 2.0));
    let b = tris_to_mesh(&cube_mesh(1.0, 3.0));

    let united = union(&a, &b);
    let union_tags = united
        .plane_tags
        .as_ref()
        .expect("union output must carry plane tags");
    assert_eq!(union_tags.len(), united.triangle_count());

    assert!(
        subtract(&a, &b).plane_tags.is_none(),
        "difference output must not carry plane tags"
    );
    assert!(
        expect_cut(subtract_many(&a, &[&b]), "batch difference")
            .plane_tags
            .is_none(),
        "batch-difference output must not carry plane tags"
    );
    assert!(
        intersection(&a, &b).plane_tags.is_none(),
        "intersection output must not carry plane tags"
    );
}

#[test]
fn kernel_cuts_a_through_wall_opening() {
    use super::super::arrangement::box_mesh;
    // a thin wall slab with a box opening poking all the way through (z)
    let wall = tris_to_mesh(&box_mesh([0., 0., 0.], [4., 3., 0.2])); // vol 2.4
    let opening = tris_to_mesh(&box_mesh([1., 1., -0.5], [2., 2., 0.7])); // hole vol 0.2
    let result = subtract(&wall, &opening);
    let v = mesh_volume(&result);
    assert!((v - 2.2).abs() < 1e-3, "through-opening wall volume = {v}, expected 2.2");
}

/// Extended-cutter-graze regression (a rotated tunnel-wall fixture): a
/// rotated 12-tri host box minus the cutter box that
/// `extend_opening_mesh_through_host` pushed through it. The push slid a
/// bit-exactly-shared corner ALONG the host end-face plane; the f32 round
/// left it ~8 µm off (a tilt the per-axis snap can't flatten), so a host
/// edge GRAZED the cutter jamb face and the subtract emitted 27 tris /
/// 13 open edges / signed volume −4.268 (vs Manifold's +3.182871 on the
/// SAME operands). The cross-operand promotion welds the slid corner back
/// onto the host plane; the cut must be watertight with the oracle volume.
#[test]
fn extended_cutter_graze_subtracts_exactly() {
    fn mesh_of(vs: &[[f32; 3]], fs: &[[u32; 3]]) -> Mesh {
        let mut m = Mesh::new();
        for v in vs {
            m.positions.extend_from_slice(v);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        for f in fs {
            m.indices.extend_from_slice(f);
        }
        m
    }
    // exact f32 coords as dumped from the failing host/cutter pair;
    // 8 unique verts each, both watertight.
    let host = mesh_of(
        &[
            [274.05923, 400.96225, 34.600006],
            [276.68744, 404.85873, 34.600006],
            [276.52164, 404.97058, 34.600006],
            [274.00525, 401.2399, 34.600006],
            [274.05923, 400.96225, 38.600006],
            [276.68744, 404.85873, 38.600006],
            [276.52164, 404.97058, 38.600006],
            [274.00525, 401.2399, 38.600006],
        ],
        &[
            [3, 1, 0], [1, 3, 2], [7, 4, 5], [5, 6, 7], [0, 1, 5], [0, 5, 4],
            [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
        ],
    );
    let cutter = mesh_of(
        &[
            [277.01904, 404.63507, 34.6],
            [276.39276, 403.70654, 34.6],
            [276.39276, 403.70654, 36.82],
            [277.01904, 404.63507, 36.82],
            [276.3724, 405.07123, 34.6],
            [275.7461, 404.1427, 34.6],
            [275.7461, 404.1427, 36.82],
            [276.3724, 405.07123, 36.82],
        ],
        &[
            [2, 0, 3], [0, 2, 1], [6, 7, 4], [4, 5, 6], [0, 1, 5], [0, 5, 4],
            [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
        ],
    );
    assert!((mesh_volume(&host) - 3.680154).abs() < 1e-4, "host operand changed");
    assert!((mesh_volume(&cutter) - 1.939390).abs() < 1e-4, "cutter operand changed");
    let result = subtract(&host, &cutter);
    let v = mesh_volume(&result);
    // Manifold oracle on the same operands: +3.182871 (pure on the
    // UNextended cutter: +3.18291). f32 round-trip noise stays ≪ 1e-3.
    assert!((v - 3.182871).abs() < 1e-3, "subtract volume = {v}, expected ≈3.182871");
    // watertight: every directed edge must be paired (the broken cut had 13 bad)
    let s = 1e5_f32;
    let key = |i: u32| {
        let b = i as usize * 3;
        (
            (result.positions[b] * s).round() as i64,
            (result.positions[b + 1] * s).round() as i64,
            (result.positions[b + 2] * s).round() as i64,
        )
    };
    let mut edges = std::collections::HashMap::new();
    for t in result.indices.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *edges.entry((key(a), key(b))).or_insert(0i32) += 1;
            *edges.entry((key(b), key(a))).or_insert(0i32) -= 1;
        }
    }
    let bad = edges.values().filter(|&&c| c != 0).count();
    assert_eq!(bad, 0, "result has {bad} unpaired directed edges");
}

/// Directed-edge pairing audit at EXACT f32-bit coordinates — the crack
/// detector. A watertight oriented surface has every directed edge matched
/// by its reverse; any imbalance is an exact-coordinate boundary crack
/// (the crack family). No rounding: two seam vertices that differ by
/// even one ULP count as a crack, which is precisely the defect.
fn exact_open_edges(m: &Mesh) -> usize {
    use std::collections::HashMap;
    let key = |i: u32| {
        let b = i as usize * 3;
        (
            m.positions[b].to_bits(),
            m.positions[b + 1].to_bits(),
            m.positions[b + 2].to_bits(),
        )
    };
    let mut edges: HashMap<_, i64> = HashMap::new();
    for t in m.indices.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *edges.entry((key(a), key(b))).or_insert(0) += 1;
            *edges.entry((key(b), key(a))).or_insert(0) -= 1;
        }
    }
    edges.values().filter(|&&c| c != 0).count()
}

fn mesh_of(vs: &[[f32; 3]], fs: &[[u32; 3]]) -> Mesh {
    let mut m = Mesh::new();
    for v in vs {
        m.positions.extend_from_slice(v);
        m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    for f in fs {
        m.indices.extend_from_slice(f);
    }
    m
}

/// Standard 8-vert box/prism face table (bottom quad 0-3, top quad 4-7).
const PRISM_FACES: [[u32; 3]; 12] = [
    [3, 1, 0], [1, 3, 2], [7, 4, 5], [5, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
];
const BOX_FACES: [[u32; 3]; 12] = [
    [2, 0, 3], [0, 2, 1], [6, 7, 4], [4, 5, 6], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
];

/// Crack-family regression (a far-from-origin tunnel wall, step 0 of the
/// minimal repro): a clean 12-tri plan-rotated wall prism minus ONE small
/// recess box whose jamb face is intended-flush with the TILTED host end
/// plane (they share the host corner (300.84857, 362.50748) bit-exactly;
/// the other jamb verts sit ~24 µm off-plane after the per-axis 2^-16
/// snap). Pre-fix the near-coplanar carve ran on the still-off-plane
/// coordinates, the A/B seam vertices never interned identically, and the
/// cut emitted 16 exact-coordinate open edges with volume 0.107 instead of
/// the analytic 0.306705. The exact-plane lift welds the jamb verts EXACTLY
/// onto the host plane so the coplanar carve conforms: watertight + exact.
#[test]
fn tilted_flush_recess_cut_is_watertight_198779() {
    let host = mesh_of(
        &[
            [301.04767, 363.11743, 47.6],
            [300.70264, 362.6059, 47.6],
            [300.84857, 362.50748, 47.6],
            [301.24, 363.08783, 47.6],
            [301.04767, 363.11743, 50.25],
            [300.70264, 362.6059, 50.25],
            [300.84857, 362.50748, 50.25],
            [301.24, 363.08783, 50.25],
        ],
        &PRISM_FACES,
    );
    let cutter = mesh_of(
        &[
            [300.85583, 362.51828, 47.6],
            [300.84506, 362.52554, 47.6],
            [300.8378, 362.51477, 47.6],
            [300.84857, 362.50748, 47.6],
            [300.85583, 362.51828, 50.25],
            [300.84506, 362.52554, 50.25],
            [300.8378, 362.51477, 50.25],
            [300.84857, 362.50748, 50.25],
        ],
        &BOX_FACES,
    );
    let result = subtract(&host, &cutter);
    let open = exact_open_edges(&result);
    assert_eq!(open, 0, "tilted-flush recess cut left {open} exact-coordinate open edges");
    let v = mesh_volume(&result);
    assert!(
        (v - 0.306705).abs() < 1e-3,
        "recess cut volume = {v}, expected ≈0.306705 (analytic; pre-fix 0.107)"
    );
}

/// Crack-family regression (the +10.3% max-error row of the far-from-origin
/// sweep): an 8×8-tri body `IfcBooleanClippingResult` DIFF in
/// native units (|y|≈6699 ⇒ one f32 ULP = 4.88e-4 ≈ 32 snap cells, so the
/// per-axis 2^-16 snap is structurally unable to reconcile the flush slant
/// plane). The cutter's bottom face is intended-flush with the host's slant
/// plane but 1 ULP off; pre-fix the cut emitted a 13-tri open result (16
/// exact open edges) at +10.3% vs IfcOpenShell. Post-fix the kernel output
/// is exactly closed at f32 with volume at IOS parity: 5868311718 mm³ =
/// 5.8683117 m³ vs IfcOpenShell 0.8.2's 5.868313 m³ (2.6e-7 relative).
#[test]
fn native_unit_flush_slant_diff_is_watertight_387738() {
    let host = mesh_of(
        &[
            [478.50012207031250, -0.0000457763671875, 0.0],
            [3580.001708984375, -6699.17578125, 167.4681396484375],
            [-1764.322265625, -6699.17578125, 167.4681396484375],
            [478.50012207031250, -0.0000457763671875, 499.907318115234375],
            [-1764.322265625, -6699.17578125, 667.37548828125],
            [3580.001708984375, -6699.17578125, 667.37548828125],
        ],
        &[
            [0, 1, 2], [3, 4, 5], [2, 1, 5], [2, 5, 4],
            [1, 0, 3], [1, 3, 5], [0, 2, 4], [0, 4, 3],
        ],
    );
    let cutter = mesh_of(
        &[
            [-1764.322113037109375, -6699.175338745117188, 283.737548828125],
            [478.50012207031250, -0.0000457763671875, 283.737548828125],
            [478.50012207031250, -0.0000457763671875, 0.0],
            [-1764.322265625, -6699.17529296875, 167.468124389648438],
            [3580.0015258789062, -6699.175384521484375, 283.737548828125],
            [3580.001708984375, -6699.17529296875, 167.468124389648438],
        ],
        &[
            [0, 1, 2], [0, 2, 3], [4, 1, 0], [1, 4, 5],
            [1, 5, 2], [5, 3, 2], [4, 0, 3], [4, 3, 5],
        ],
    );
    let host_vol = mesh_volume(&host);
    let result = subtract(&host, &cutter);
    let open = exact_open_edges(&result);
    assert_eq!(open, 0, "flush-slant DIFF left {open} exact-coordinate open edges");
    let v = mesh_volume(&result);
    // The kept part is the host above the flush z≈283.74 cut plane
    // (pre-fix: open 13-tri garbage at +10.3% vs the oracle).
    assert!(
        v > 0.0 && v < host_vol,
        "DIFF volume {v} not inside (0, host {host_vol})"
    );
    let expected = 5.868313e9_f64; // IfcOpenShell 0.8.2, mm³
    assert!(
        (v - expected).abs() / expected < 1e-5,
        "DIFF volume = {v}, expected ≈{expected} (IfcOpenShell oracle)"
    );
}

#[test]
fn kernel_cuts_two_sequential_openings() {
    use super::super::arrangement::box_mesh;
    // The void-router pattern: a host cut by several openings in sequence,
    // each subtract's OUTPUT fed back in as the next host.
    let wall = tris_to_mesh(&box_mesh([0., 0., 0.], [6., 3., 0.2])); // vol 3.6
    let op1 = tris_to_mesh(&box_mesh([1., 1., -0.5], [2., 2., 0.7])); // hole 0.2
    let op2 = tris_to_mesh(&box_mesh([4., 1., -0.5], [5., 2., 0.7])); // hole 0.2
    let after2 = subtract(&subtract(&wall, &op1), &op2);
    let v = mesh_volume(&after2);
    assert!((v - 3.2).abs() < 1e-3, "two-opening wall volume = {v}, expected 3.2");
}

/// Tangential-touch conformity regression (the `TriTri::Point` fix): a
/// window box whose top-left corner lands EXACTLY on the host face
/// triangle's diagonal (z = x/2 at x=4). The lower face triangle sees the
/// window-top intersection as a SEGMENT ending on the diagonal and splits
/// it there; the upper triangle's intersection with the window top is just
/// that single POINT — pre-fix it was discarded, the upper triangle never
/// split its edge, and the resulting T-junction opened 12 exact-coordinate
/// edges on a plain binary subtract. The touch point is now interned as a
/// conformity vertex in BOTH triangles (`RetriInput::points`).
#[test]
fn tangential_touch_on_host_diagonal_is_watertight() {
    use super::super::arrangement::box_mesh;
    let wall = tris_to_mesh(&box_mesh([0., 0., 0.], [6., 0.2, 3.])); // vol 3.6
    let window = tris_to_mesh(&box_mesh([4., -0.3, 0.5], [5., 0.5, 2.0])); // corner on diag
    let result = subtract(&wall, &window);
    let open = exact_open_edges(&result);
    assert_eq!(open, 0, "tangential-touch cut left {open} exact open edges");
    let v = mesh_volume(&result);
    assert!((v - 3.3).abs() < 1e-3, "window cut volume = {v}, expected 3.3");
}

/// Batching: a two-pocket batched group (flush-bottom door + a window whose
/// corner touches the face diagonal) must equal the sequential chain and
/// stay watertight — the configuration that exposed both the tangential-
/// touch defect and the swallowed-endpoint constraint-recovery bail.
#[test]
fn subtract_many_two_pocket_group_matches_sequential() {
    use super::super::arrangement::box_mesh;
    let wall = tris_to_mesh(&box_mesh([0., 0., 0.], [6., 0.2, 3.])); // vol 3.6
    let door = tris_to_mesh(&box_mesh([1., -1.0, 0.0], [2., 1.2, 2.5])); // flush bottom
    let window = tris_to_mesh(&box_mesh([4., -0.3, 0.5], [5., 0.5, 2.0]));
    let seq = subtract(&subtract(&wall, &door), &window);
    let many = expect_cut(subtract_many(&wall, &[&door, &window]), "group must conform");
    let (vs, vm) = (mesh_volume(&seq), mesh_volume(&many));
    let om = exact_open_edges(&many);
    assert_eq!(om, 0, "batched two-pocket cut left {om} exact open edges");
    assert!(
        (vs - vm).abs() < 1e-6,
        "batched volume {vm} != sequential volume {vs} on disjoint cutters"
    );
}

/// Disjoint-cutter batching: `subtract_many` of three pairwise-
/// disjoint through-openings in ONE arrangement equals the sequential
/// per-cutter chain (analytic volume), is watertight, and is robust to a
/// component arriving INWARD-wound — the per-component orientation inside
/// `subtract_many` must fix it (a global signed-volume orientation of the
/// concatenated soup cannot; the #2176 lesson).
#[test]
fn subtract_many_disjoint_openings_matches_sequential() {
    use super::super::arrangement::box_mesh;
    let wall = tris_to_mesh(&box_mesh([0., 0., 0.], [9., 3., 0.2])); // vol 5.4
    let op1 = tris_to_mesh(&box_mesh([1., 1., -0.5], [2., 2., 0.7])); // hole 0.2
    let mut op2 = tris_to_mesh(&box_mesh([4., 1., -0.5], [5., 2., 0.7])); // hole 0.2
    let op3 = tris_to_mesh(&box_mesh([7., 1., -0.5], [8., 2., 0.7])); // hole 0.2
    // flip op2's winding inward — per-component orientation must recover it
    for t in op2.indices.chunks_exact_mut(3) {
        t.swap(1, 2);
    }
    let batched = expect_cut(
        subtract_many(&wall, &[&op1, &op2, &op3]),
        "disjoint box group must conform",
    );
    let v = mesh_volume(&batched);
    assert!((v - 4.8).abs() < 1e-3, "batched 3-opening wall volume = {v}, expected 4.8");
    let open = exact_open_edges(&batched);
    assert_eq!(open, 0, "batched cut left {open} exact-coordinate open edges");
    // parity with the sequential chain
    let seq = subtract(&subtract(&subtract(&wall, &op1), &op2), &op3);
    let vs = mesh_volume(&seq);
    assert!(
        (v - vs).abs() < 1e-6,
        "batched volume {v} != sequential volume {vs} on disjoint cutters"
    );
}

/// A cutter whose AABB overlaps the host but whose solid never reaches it used
/// to come back as `Some(host re-tessellated)`, the same shape as a real cut,
/// and the router re-derived "did it cut" from a triangle count and a 0.1 %
/// volume gate (`voids/sweep.rs`, repaired twice under #1788). The classifier
/// now says it itself: every host sub-triangle kept and no cutter face kept is
/// [`BatchSubtract::Unchanged`]. Mutation: force `changed = true` in
/// `boolean_vids_components` and the first assertion reads `Cut`; force it
/// `false` and the second reads `Unchanged`.
#[test]
fn subtract_many_reports_unchanged_when_no_cutter_reaches_the_host() {
    let host = tris_to_mesh(&cube_mesh(0.0, 1.0));
    // Tetrahedron in the x + y > 2.2 corner of the host's AABB: its own AABB
    // [0.1, 2.1]^2 x [0.5, 1.5] overlaps the cube, its solid does not.
    let tetra = |dx: f32| {
        mesh_of(
            &[
                [2.1 + dx, 0.1 + dx, 0.5],
                [0.1 + dx, 2.1 + dx, 0.5],
                [2.1 + dx, 2.1 + dx, 0.5],
                [2.1 + dx, 2.1 + dx, 1.5],
            ],
            &[[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]],
        )
    };
    let disjoint = tetra(0.0);
    let (miss, conforming, _) = subtract_many_with_conformity(&host, &[&disjoint], false, false);
    assert!(conforming, "#6516: only a conforming miss can suppress sequential fallback");
    assert!(
        matches!(miss, BatchSubtract::Unchanged),
        "a cutter that misses the host solid must read Unchanged, not Cut"
    );
    assert!(matches!(subtract_many(&host, &[&disjoint]), BatchSubtract::Unchanged),
        "the existing public entry keeps its unchanged-result contract");
    let clipper = crate::csg::ClippingProcessor::new();
    assert!(matches!(clipper.subtract_mesh_many(&host, &[&disjoint]),
        crate::csg::GroupCut::Rejected(crate::csg::GroupReject::Unchanged)));
    // The same tetrahedron slid into the cube is a real cut: volume drops.
    let reaching = tetra(-0.6);
    let cut = expect_cut(subtract_many(&host, &[&reaching]), "reaching tetra");
    let v = mesh_volume(&cut).abs();
    assert!(v < 0.99 && v > 0.5, "reaching tetra must remove volume: {v}");
    assert!(matches!(clipper.subtract_mesh_many(&host, &[&reaching]),
        crate::csg::GroupCut::Cut(_)), "#6516: reaching cutters must still cut");
}

/// Issue #3353, the N-ary half.
///
/// `union_many` reaches the same broadphase, `near_coplanar` guard and
/// classifier as the binary union, so the per-axis snap that leaves two flush
/// faces a few µm apart tears it the same way — and `union_many` is the
/// PRIMARY union in the pipeline (`processors/boolean` builds the cutter union
/// with it, `coaxial_union` behind that), not a side path.
///
/// # Why the binary fix did not simply extend here, and what was actually wrong
///
/// Applying `promote_operands_mutually` in `union_many` DOES help this family:
/// a three-box near-coplanar sweep (49 corner placements x 3 snap offsets)
/// tears 105 of 147 without it and 36 of 147 with it, and this fixture goes
/// from 20 unmatched directed edges to 0.
///
/// Naively applying it also broke `tests/issue_960_segmented_roof_clip.rs`:
/// wall #4148 came back 9850 mm tall against an expected ~8984 mm — the
/// sequential fallback's full-height seam sliver, the exact defect #960
/// removed. The mechanism (confirmed by instrumenting a debug build against
/// the #960 fixture, not inferred): the roof-segment cutter prisms are
/// authored analytically and already share BIT-IDENTICAL vertices at their
/// true adjacency seams — no reconciliation needed there. But
/// `promote_cutter_verts_onto_host_faces`'s per-vertex plane search
/// deliberately EXCLUDES a vertex's own exact-match plane from candidacy
/// (`d == 0.0 { continue }`, load-bearing for the tunnel-wall jamb-corner
/// case elsewhere in this module) and then searches every OTHER host face
/// within band for a nearer one. With `host` pooling many roof segments that
/// share the same pitch (hence near-parallel planes), that search finds a
/// spurious near-match on an unrelated, non-adjacent operand's plane and
/// nudges the vertex a few µm off its true neighbour — measured on the #960
/// fixture's four `union_many` calls: the count of bit-identical vertex pairs
/// shared between operand pairs drops from (148, 4, 12, 248) pre-weld to
/// (88, 4, 5, 159) post-weld. The weld was actively DESTROYING pre-existing
/// exact seams, not merely reconciling noisy ones. The fix
/// (`promote_cutter_verts_onto_host_faces` in `plane_weld.rs`) skips any
/// cutter vertex that is already bit-identical to some host vertex — safe
/// everywhere, since a genuinely-imprecise cutter vertex (the tunnel-wall
/// case this guard was designed around) is by construction never in that
/// set.
///
/// These live in-crate rather than beside
/// `tests/issue_3353_near_coplanar_rotated_overlap.rs` because the production
/// combination is `consolidate_coplanar(union_many(..))` and
/// `consolidate_coplanar` is `pub(crate)`. Asserting the RAW `union_many`
/// output instead would assert the wrong thing: raw N-ary output carries
/// T-junctions that consolidation is expected to close (at `dz = 0` this same
/// three-box fixture is 26 open edges raw and 0 consolidated), so a raw
/// assertion would fail on geometry that is fine.
mod issue_3353_nary_near_coplanar {
    use super::*;
    use crate::csg::ClippingProcessor;
    use nalgebra::{Point3, Rotation3, Unit, Vector3};
    use std::collections::HashMap;

    /// `SNAP_GRID`, spelled out so the fixture is visibly scaled to the grid.
    const SG: f64 = 1.0 / 65536.0;

    fn boxed(min: [f64; 3], size: [f64; 3], rot: Option<(Vector3<f64>, f64, [f64; 3])>) -> Mesh {
        let mx = [min[0] + size[0], min[1] + size[1], min[2] + size[2]];
        let c = |i: usize| -> [f64; 2] { [min[i], mx[i]] };
        let mut corners: Vec<Point3<f64>> = [
            (0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
            (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1),
        ]
        .iter()
        .map(|&(i, j, k)| Point3::new(c(0)[i], c(1)[j], c(2)[k]))
        .collect();
        if let Some((axis, angle, about)) = rot {
            let r = Rotation3::from_axis_angle(&Unit::new_normalize(axis), angle);
            let o = Point3::new(about[0], about[1], about[2]);
            for p in corners.iter_mut() {
                *p = o + r * (*p - o);
            }
        }
        let faces: [[usize; 4]; 6] = [
            [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
            [2, 3, 7, 6], [0, 4, 7, 3], [1, 2, 6, 5],
        ];
        let mut m = Mesh::with_capacity(24, 36);
        for f in &faces {
            let e1 = corners[f[1]] - corners[f[0]];
            let e2 = corners[f[2]] - corners[f[0]];
            let n = e1.cross(&e2).try_normalize(1e-12).unwrap_or(Vector3::z());
            let b = m.vertex_count() as u32;
            for &i in f {
                m.add_vertex(corners[i], n);
            }
            m.add_triangle(b, b + 1, b + 2);
            m.add_triangle(b, b + 2, b + 3);
        }
        m
    }

    /// Unmatched directed edges after welding by position at 0.1 mm — the same
    /// census check the `issue_3353_*` integration tests use.
    fn open_edges(m: &Mesh) -> Result<usize, String> {
        if m.is_empty() {
            return Err("union produced nothing".to_string());
        }
        let w = m.welded_by_position(1e-4);
        let mut edges: HashMap<(u32, u32), (u32, u32)> = HashMap::new();
        for t in w.indices.chunks_exact(3) {
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                if a == b {
                    return Err(format!("degenerate edge: triangle repeats welded vertex {a}"));
                }
                let e = edges.entry((a.min(b), a.max(b))).or_insert((0, 0));
                if a < b {
                    e.0 += 1;
                } else {
                    e.1 += 1;
                }
            }
        }
        Ok(edges.values().filter(|&&(f, r)| f != 1 || r != 1).count())
    }

    /// A axis-aligned at the origin; B rotated +30 degrees about Z overlapping
    /// its +X+Y corner; C rotated -20 degrees overlapping its -X+Y corner. Both
    /// rotated boxes sit `dz` above A, so TWO of the three horizontal face
    /// pairs are near-coplanar rather than flush.
    fn three_boxes(dz: f64) -> [Mesh; 3] {
        let a = boxed([0.0, 0.0, 0.0], [1.0, 1.0, 1.0], None);
        let b = boxed(
            [0.4, 0.4, dz],
            [1.0, 1.0, 1.0],
            Some((Vector3::z(), 30.0f64.to_radians(), [0.9, 0.9, 0.5 + dz])),
        );
        let c = boxed(
            [-0.4, 0.4, dz],
            [1.0, 1.0, 1.0],
            Some((Vector3::z(), -20.0f64.to_radians(), [0.1, 0.9, 0.5 + dz])),
        );
        [a, b, c]
    }

    /// One snap step of offset: 20 unmatched directed edges before the weld
    /// reached `union_many`, closed after. `dz = 0` is the control — exactly
    /// flush was always clean, which is what names the near-coplanar regime.
    #[test]
    fn a_three_operand_near_coplanar_union_stays_closed() {
        for dz in [SG, 0.0] {
            let [a, b, c] = three_boxes(dz);
            for (name, m) in [("A", &a), ("B", &b), ("C", &c)] {
                assert_eq!(open_edges(m), Ok(0), "operand {name} must be closed going in");
            }
            // Every ordering: `union_many` has no privileged first operand, and
            // the mutual weld walks the operands in index order, so the result
            // must not depend on which one the caller lists first.
            for order in [
                [&a, &b, &c], [&a, &c, &b], [&b, &a, &c],
                [&b, &c, &a], [&c, &a, &b], [&c, &b, &a],
            ] {
                let out = ClippingProcessor::consolidate_coplanar(union_many(&order));
                assert_eq!(
                    open_edges(&out),
                    Ok(0),
                    "a three-operand near-coplanar union must come back closed (dz={dz})"
                );
            }
        }
    }
}

/// A captured two-cutter group used to exercise the lenient batch volume oracle.
/// Strict recovery can also conform for this fixture (#7292). Exact f32 coords
/// from the public `ara3d/dental_clinic.ifc` fixture: a gable wall already
/// holding three windows, a stepped cutter trimming its sloped end, and a
/// window cutter sharing the `z = 7.21` plane with it.
fn lenient_gable_group() -> (Mesh, Mesh, Mesh) {
    let wall = mesh_of(
        &[
            [0.11300659, 35.7639, 9.707001], [0.11300659, 50.47, 9.707001],
            [0.11300659, 50.47, 4.5700073], [0.11300659, 33.630005, 4.5700073],
            [0.11300659, 33.630005, 7.2100067], [0.11300659, 35.322647, 9.190659],
            [0.11300659, 49.10556, 7.2100067], [0.11300659, 48.10556, 7.2100067],
            [0.11300659, 48.10556, 5.475006], [0.11300659, 49.10556, 5.475006],
            [0.11300659, 44.085556, 7.2100067], [0.11300659, 43.085556, 7.2100067],
            [0.11300659, 43.085556, 5.475006], [0.11300659, 44.085556, 5.475006],
            [0.11300659, 42.164444, 7.2100067], [0.11300659, 41.164444, 7.2100067],
            [0.11300659, 41.164444, 5.475006], [0.11300659, 42.164444, 5.475006],
            [0.38000488, 49.10556, 5.475006], [0.38000488, 49.10556, 7.2100067],
            [0.38000488, 44.085556, 5.475006], [0.38000488, 44.085556, 7.2100067],
            [0.38000488, 42.164444, 5.475006], [0.38000488, 42.164444, 7.2100067],
            [0.38000488, 33.630005, 4.5700073], [0.38000488, 33.630005, 7.2100067],
            [0.38000488, 35.7639, 9.707001], [0.38000488, 48.10556, 7.2100067],
            [0.38000488, 43.085556, 7.2100067], [0.38000488, 41.164444, 7.2100067],
            [0.38000488, 50.47, 4.5700073], [0.38000488, 41.164444, 5.475006],
            [0.38000488, 43.085556, 5.475006], [0.38000488, 48.10556, 5.475006],
            [0.38000488, 50.47, 9.707001],
        ],
        &[
            [3, 4, 5], [1, 2, 6], [1, 6, 7], [2, 8, 9], [6, 2, 9], [1, 7, 10], [7, 8, 10],
            [0, 1, 11], [1, 10, 11], [2, 12, 13], [8, 2, 13], [10, 8, 13], [0, 11, 14],
            [11, 12, 14], [0, 14, 15], [5, 0, 15], [3, 5, 16], [5, 15, 16], [2, 3, 17],
            [3, 16, 17], [12, 2, 17], [14, 12, 17], [9, 18, 19], [9, 19, 6], [13, 20, 21],
            [13, 21, 10], [17, 22, 23], [17, 23, 14], [3, 24, 25], [3, 25, 4], [25, 5, 4],
            [5, 25, 26], [0, 5, 26], [6, 19, 27], [6, 27, 7], [10, 21, 28], [10, 28, 11],
            [14, 23, 29], [14, 29, 15], [2, 30, 24], [2, 24, 3], [16, 31, 22], [16, 22, 17],
            [12, 32, 20], [12, 20, 13], [8, 33, 18], [8, 18, 9], [26, 34, 1], [26, 1, 0],
            [15, 29, 31], [15, 31, 16], [11, 28, 32], [11, 32, 12], [7, 27, 33], [7, 33, 8],
            [1, 34, 30], [1, 30, 2], [30, 18, 33], [30, 34, 19], [34, 27, 19], [18, 30, 19],
            [30, 33, 20], [33, 27, 20], [30, 20, 32], [34, 26, 28], [34, 28, 21], [27, 34, 21],
            [20, 27, 21], [24, 30, 22], [30, 32, 22], [32, 28, 22], [24, 22, 31], [26, 25, 31],
            [25, 24, 31], [26, 31, 29], [26, 29, 23], [28, 26, 23], [22, 28, 23],
        ],
    );
    let notch = mesh_of(
        &[
            [0.032899998, 35.763905, 8.4585], [0.032899998, 35.763905, 9.707],
            [0.032899998, 33.63, 7.21], [0.032899998, 34.7635, 7.21],
            [0.032899998, 34.7635, 8.4585], [0.46010488, 35.763905, 8.4585],
            [0.46010488, 35.763905, 9.707], [0.46010488, 33.63, 7.21],
            [0.46010488, 34.7635, 7.21], [0.46010488, 34.7635, 8.4585],
        ],
        &[
            [0, 4, 1], [1, 4, 2], [2, 4, 3], [5, 6, 9], [6, 7, 9], [7, 8, 9], [0, 1, 6], [0, 6, 5],
            [1, 2, 7], [1, 7, 6], [2, 3, 8], [2, 8, 7], [3, 4, 9], [3, 9, 8], [4, 0, 5], [4, 5, 9],
        ],
    );
    let window = mesh_of(
        &[
            [0.032899998, 36.66444, 7.21], [0.032899998, 35.66444, 7.21],
            [0.032899998, 35.66444, 5.475], [0.032899998, 36.66444, 5.475],
            [0.46010488, 36.66444, 7.21], [0.46010488, 35.66444, 7.21],
            [0.46010488, 35.66444, 5.475], [0.46010488, 36.66444, 5.475],
        ],
        &[
            [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
            [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
        ],
    );
    (wall, notch, window)
}

// Exercise the production fallback with actual kernel output even when improved
// constraint recovery makes this captured fixture conform on the strict path.
fn volume_checked_lenient_batch(host: &Mesh, cutters: &[&Mesh]) -> (BatchSubtract, bool, Option<Mesh>) {
    let h = orient_outward(mesh_to_tris(host));
    let components: Vec<Vec<Tri>> = cutters.iter().map(|m| {
        let mut c = mesh_to_tris(m);
        promote_cutter_verts_onto_host_faces(&mut c, &h);
        orient_outward(c)
    }).collect();
    let refs: Vec<&[Tri]> = components.iter().map(Vec::as_slice).collect();
    let (batch, changed) = difference_all_lenient(&h, &refs);
    validate_lenient_batch(&h, &components, &batch, changed)
}

#[test]
fn lenient_volume_oracle_accepts_real_cut_and_rejects_uncertain_recut_6516() {
    let (wall, notch, window) = lenient_gable_group();
    // Exercise real lenient output and its volume oracle directly. This fixture
    // can now recover strictly, so it does not prove public lenient routing.
    let (outcome, _, _) = volume_checked_lenient_batch(&wall, &[&notch, &window]);
    let cut = expect_cut(outcome, "the validated lenient group remains a real cut");
    // Having no intended volume left to remove does not validate the recut.
    let (retry, _, _) = volume_checked_lenient_batch(&cut, &[&notch]);
    assert!(matches!(retry, BatchSubtract::Nonconforming));
    let retry = crate::csg::ClippingProcessor::new().subtract_mesh_many(&cut, &[&notch]);
    assert!(!retry.found_no_overlap(), "uncertain recut must keep its sequential fallback");
}

/// `subtract_many`'s volume oracle on an OPEN host (#4693).
///
/// The oracle accepted a lenient batch when `host − batch` matched Σ|host ∩
/// cutter| within 1 %, with the host summed about its own AABB centre and the
/// batch about ITS own. An open surface's sum moves with the reference point,
/// so when the cut trims the host's bounding box, the flux of a crack the cut
/// never touched lands in the removed volume.
///
/// Fixture: the captured gable group above, plus a closed 0.1 m rod
/// standing 0.13 m off the wall's +Y end (1.87 m long) and a third cutter that
/// takes its outer metre. That moves the AABB centre 0.5 m in −Y. The open host
/// adds one unpaired triangle inside the wall at `y = 45` (normal ±Y, 0.47 m²),
/// away from every cutter. Both hosts remove the same solid. On origin/main the
/// closed host is cut and the open one reads 5.577 against the oracle's 5.107
/// (6× m³) and falls back as `Nonconforming`. Mutation: read `batch` about
/// `volume_reference(&batch)` again and the open-host assertion fails.
#[test]
fn lenient_batch_on_an_open_host_reads_both_volumes_about_one_point_4693() {
    use super::super::arrangement::box_mesh;
    use crate::router::voids::geom::mesh_signed_volume_about;
    let (wall, notch, window) = lenient_gable_group();
    let rod = tris_to_mesh(&box_mesh([0.2, 50.6, 6.0], [0.3, 52.47, 6.1]));
    let tip = tris_to_mesh(&box_mesh([0.1, 51.47, 5.9], [0.4, 53.0, 6.2]));
    let mut closed = wall.clone();
    closed.merge(&rod);
    let mut open = closed.clone();
    open.merge(&mesh_of(&[[0.15, 45.0, 4.8], [0.35, 45.0, 4.8], [0.25, 45.0, 9.5]], &[[0, 1, 2]]));
    let cutters = [&notch, &window, &tip];

    // Host and cut read about one point on the unpaired triangle's plane, so
    // the triangle adds nothing to either reading, snapped or not.
    let removed = |host: &Mesh, what: &str| {
        let cut = expect_cut(volume_checked_lenient_batch(host, &cutters).0, what);
        let o = [0.25, 45.0, 7.0];
        mesh_signed_volume_about(host, &o) - mesh_signed_volume_about(&cut, &o)
    };
    let closed_removed = removed(&closed, "closed host");
    let open_removed = removed(&open, "open host: the oracle read the crack as removed volume");
    assert!(
        (open_removed - closed_removed).abs() < 1e-4,
        "open host removed {open_removed} m³, closed host {closed_removed} m³"
    );
}

/// The upper cutter cap is one grid step above the host. The opening guard
/// must examine a real promotion proposal; ordinary operands must not spend
/// that opening-only allowance. Both inputs are closed boxes, independently
/// of the hole-wall fixture whose policy outputs became equal after #7607.
pub(crate) fn opening_policy_witness_7024() -> (Mesh, Mesh) {
    use super::super::arrangement::box_mesh;
    (
        tris_to_mesh(&box_mesh([0., 0., 0.], [8., 8., 0.25])),
        tris_to_mesh(&box_mesh([1., 1., -0.1], [2., 2., 0.25 + SNAP_GRID])),
    )
}

#[test]
fn issue_7024_public_subtract_retains_boolean_operand_weld() {
    use crate::kernel::budget::{self, incidence_work};
    let (host, cutter) = opening_policy_witness_7024();
    incidence_work::with_limit(0, || {
        let public = subtract(&host, &cutter);
        assert!(!budget::tripped(), "public operand subtraction entered opening admission");
        // Analytic box difference: 8*8*.25 - 1*1*.25, independent of either
        // subtraction implementation or weld-policy argument.
        assert!((mesh_volume(&public) - 15.75).abs() < 1e-6);
    });
}

#[test]
fn issue_7024_public_batch_subtract_retains_boolean_operand_weld() {
    use crate::kernel::budget::{self, incidence_work};
    let (host, cutter) = opening_policy_witness_7024();
    incidence_work::with_limit(0, || {
        let public = expect_cut(subtract_many(&host, &[&cutter]), "ordinary batch operand");
        assert!(!budget::tripped(), "public batch operands entered opening admission");
        assert!((mesh_volume(&public) - 15.75).abs() < 1e-6);
    });
}

/// Equal output geometry is insufficient to detect a replay choosing the wrong
/// weld. The near-cap proposal makes opening admission observable even when
/// the normal-budget policies would ultimately return identical triangles.
#[cfg(feature = "csg_capture")]
#[test]
fn issue_6940_serialized_replay_keeps_operand_admission_and_exact_payload() {
    use crate::csg::{ClippingProcessor, GroupCut, GroupReject};
    use crate::csg_capture::{self, CapturedCsgJob};
    use crate::kernel::budget::{self, incidence_work};
    let (host, cutter) = opening_policy_witness_7024();
    let csg = ClippingProcessor::new();
    let jobs = [false, true].into_iter().flat_map(|opening| [
        CapturedCsgJob::Single { host: host.clone(), cutter: cutter.clone(), opening },
        CapturedCsgJob::Many { host: host.clone(), cutters: vec![cutter.clone()], opening, retain_miss: false },
    ]).collect::<Vec<_>>();
    let jobs = csg_capture::deserialize(&csg_capture::serialize(&jobs)).unwrap();
    let payload = |m: Mesh| (m.positions, m.normals, m.indices);
    // The expected plain batch payload comes from the public raw operand API,
    // then the same documented consolidation stage used by GroupCut replay.
    let expected_single = incidence_work::with_limit(0, || {
        let raw = subtract(&host, &cutter);
        assert!(!budget::tripped());
        assert!((mesh_volume(&raw) - 15.75).abs() < 1e-6);
        payload(csg.consolidate(raw))
    });
    let expected_batch = incidence_work::with_limit(0, || {
        let raw = expect_cut(subtract_many(&host, &[&cutter]), "plain replay reference");
        assert!(!budget::tripped());
        assert!((mesh_volume(&raw) - 15.75).abs() < 1e-6);
        payload(csg.consolidate(raw))
    });
    for (index, job) in jobs.iter().enumerate() {
        incidence_work::with_limit(0, || {
            let outcome = job.replay(&csg);
            if index < 2 {
                let mesh = outcome.into_mesh().expect("plain replay must bypass opening admission");
                assert!(!budget::tripped());
                assert!((mesh_volume(&mesh) - 15.75).abs() < 1e-6);
                let expected = if index == 0 { &expected_single } else { &expected_batch };
                assert_eq!(&payload(mesh), expected, "plain replay preserves the exact payload");
            } else {
                assert!(matches!(outcome, GroupCut::Rejected(GroupReject::BudgetTripped)),
                    "opening replay must exercise admission, got {outcome:?}");
                assert!(budget::tripped());
            }
        });
    }
}


/// #7024: incidence exhaustion is a whole-operation rejection, never a
/// successful cut of partially welded operands. Near-cap proposal fixture.
#[test]
fn incidence_work_exhaustion_rejects_single_and_batch_atomically_7024() {
    use crate::csg::{ClippingProcessor, GroupCut, GroupReject};
    use crate::kernel::budget::{self, incidence_work};
    // #7607 already refuses every movement in the old hole-wall fixture.
    // This near-cap cutter actually reaches proposal admission under both
    // guard implementations, so zero allowance exercises atomic rejection.
    let (host, cutter) = opening_policy_witness_7024();
    let original = (host.positions.clone(), host.indices.clone(), cutter.positions.clone(), cutter.indices.clone());
    incidence_work::with_limit(0, || {
        let clipper = ClippingProcessor::new();
        let outcome = clipper.subtract_mesh(&host, &cutter);
        assert!(matches!(outcome, GroupCut::Rejected(GroupReject::BudgetTripped)), "expected atomic budget rejection, got {outcome:?}; host triangles {}, cutter triangles {}", host.triangle_count(), cutter.triangle_count());
        assert!(budget::tripped());
        assert!(matches!(clipper.subtract_mesh_many(&host, &[&cutter]), GroupCut::Rejected(GroupReject::BudgetTripped)));
        assert_eq!((host.positions.clone(), host.indices.clone(), cutter.positions.clone(), cutter.indices.clone()), original);
    });
    // #6940: this near-cap proposal consumes opening incidence work, but an
    // ordinary Boolean operand must not enter that policy. A separate scope
    // avoids inheriting the preceding opening operation's sticky exhaustion.
    incidence_work::with_limit(0, || {
        let clipper = ClippingProcessor::new();
        assert!(clipper.subtract_operand(&host, &cutter).into_mesh().is_some());
        assert!(!budget::tripped(), "ordinary operand entered opening-only admission");
    });
    incidence_work::with_limit(incidence_work::OP_LIMIT, || {
        let clipper = ClippingProcessor::new();
        assert!(!matches!(clipper.subtract_mesh(&host, &cutter), GroupCut::Rejected(GroupReject::BudgetTripped)),
            "the actual fixture must complete under normal allowance");
    });
}

#[test]
fn budget_aborted_partition_cover_retains_failure_provenance_7607() {
    use crate::kernel::{arrangement::box_mesh, budget};
    let _serial = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let profile = budget::TestProfile::new();
    let _element = budget::enter_element();
    profile.set_cap(None);

    // Two separated host components, each covered by its own closed cutter.
    // The cutter AABBs are disjoint even after snap-band inflation. A genuine
    // completed difference is empty, so volume agreement alone cannot identify
    // an empty result returned after exhausting the batch's work budget.
    let left = tris_to_mesh(&box_mesh([0., 0., 0.], [1., 1., 1.]));
    let right = tris_to_mesh(&box_mesh([3., 0., 0.], [4., 1., 1.]));
    let mut host = left.clone();
    host.merge(&right);
    let h = orient_outward(mesh_to_tris(&host));
    let components = [&left, &right].map(|m| orient_outward(mesh_to_tris(m)));
    let refs = components.iter().map(Vec::as_slice).collect::<Vec<_>>();
    budget::begin();
    let (complete, changed) = difference_all_lenient(&h, &refs);
    let batch_work = budget::count();
    assert!(complete.is_empty() && changed && !budget::tripped());

    let mut oracle_work = 0;
    let mut removed = 0.;
    for component in &components {
        budget::begin();
        let intersection = boolean(&h, component, BoolOp::Intersection);
        assert!(!budget::tripped());
        oracle_work = oracle_work.max(budget::count());
        removed += signed_volume6(&intersection).abs();
    }
    assert_eq!(removed, signed_volume6(&h).abs(), "the actual disjoint intersections cover the host");
    let cap = oracle_work + 1;
    assert!(batch_work >= cap, "premise: batch work {batch_work} exceeds each oracle's {oracle_work}");
    profile.set_cap(Some(cap));
    for component in &components {
        budget::begin();
        let _intersection = boolean(&h, component, BoolOp::Intersection);
        assert!(!budget::tripped(), "every independent oracle completes under the same cap");
    }

    budget::begin();
    let result = subtract_many(&host, &[&left, &right]);
    assert!(budget::tripped(), "the public batch naturally exhausts its per-boolean budget");
    assert!(matches!(result, BatchSubtract::Nonconforming),
        "a tripped batch must be rejected before fresh oracle budgets can validate it: {result:?}");
}

/// #14931. The Cartesian product has 589,824 pairs, but only the two
/// innermost cubes meet. Each of three host faces meets two cutter faces,
/// each contributing 2 × 2 triangle pairs. Both endpoints cost one visit.
#[test]
fn sparse_operand_pairs_use_the_actual_overlap_count_14931() {
    use crate::kernel::budget::{self, incidence_work};

    let cubes = |origin: f64, step: f64| {
        let mut tris = Vec::new();
        for i in 0..64 {
            let lo = origin + step * f64::from(i);
            tris.extend(cube_mesh(lo, lo + 2.0));
        }
        tris_to_mesh(&tris)
    };
    let host = cubes(0.0, 4.0);
    let cutter = cubes(1.0, -4.0);
    let _scope = budget::enter_element();
    incidence_work::with_limit(48, || {
        let result = subtract(&host, &cutter);
        assert!(!budget::tripped());
        let volume = mesh_volume(&result);
        assert!((volume - 511.0).abs() < 1e-5, "64 cubes minus one unit, got {volume}");
    });
    incidence_work::with_limit(47, || {
        let result = subtract(&host, &cutter);
        assert!(result.indices.is_empty(), "a refused cut must not return a partial mesh");
        assert!(budget::tripped());
        let refusal = incidence_work::refusal().expect("pair work exceeded the cut limit");
        assert_eq!((refusal.limit, refusal.reached), (47, 48));
        assert_eq!(budget::count(), 0);
    });
}

/// #14931. Exercise only admission. Distant cubes trigger the large-product
/// path without adding any overlapping boxes. The one nearby cutter face
/// lies in z = x and its box meets all four faces. Only three count.
#[test]
fn operand_pair_guard_keeps_touches_slab_uncertainty_and_collapsed_faces_14931() {
    use crate::kernel::budget::{self, incidence_work};

    let g = SNAP_GRID;
    let mut host = vec![
        // One vertex on the plane, the other two strictly above it.
        [[0.0, 0.0, 0.0], [0.25, 0.0, 0.75], [0.0, 0.25, 0.5]],
        // All strictly above, but within the kernel's snap-noise slab.
        [[0.0, 0.0, g], [2.0 * g, 0.0, 3.0 * g], [0.0, 2.0 * g, 3.0 * g]],
        // No supporting plane. Separation in the other direction is insufficient.
        [[0.0, 0.0, 0.5], [0.0, 0.25, 0.5], [0.0, 0.5, 0.5]],
        // Coplanar and inside the cutter's box, but beyond its slanted edge.
        [[1.0, 0.0, 1.0], [1.0, 0.5, 1.0], [0.75, 1.0, 0.75]],
    ];
    let mut cutter = vec![[[-1.0, -1.0, -1.0], [1.0, -1.0, 1.0], [0.0, 1.0, 0.0]]];
    for i in 1..=61 {
        let offset = 4.0 * f64::from(i);
        host.extend(cube_mesh(offset, offset + 1.0));
        cutter.extend(cube_mesh(-offset - 1.0, -offset));
    }
    let _scope = budget::enter_element();
    incidence_work::with_limit(5, || {
        let result = subtract(&tris_to_mesh(&host), &tris_to_mesh(&cutter));
        assert!(result.indices.is_empty());
        let refusal = incidence_work::refusal().expect("the three contacts must count");
        assert_eq!((refusal.limit, refusal.reached), (5, 6));
        assert_eq!(budget::count(), 0);
    });
}

/// #14980: coarse `SNAP_GRID` rounding can push a rotated sliver's middle
/// vertex across its chord and flip its normal to negative Z, creating a
/// 2D Z-fold across adjacent positive faces. `mesh_to_tris` must preserve
/// positive orientation on the sliver and keep every shared edge bit-paired.
#[test]
fn issue_14980_mesh_to_tris_prevents_snap_grid_sliver_fold() {
    use std::collections::HashMap;

    let a: [f32; 3] = [-1.5199704, -0.68898946, 0.0];
    let b: [f32; 3] = [-0.75747573, -1.8631283, 0.0];
    let mid: [f32; 3] = [-1.3157303, -1.0034907, 0.0];
    let east: [f32; 3] = [-0.9, -0.8, 0.0];
    let west: [f32; 3] = [-1.6, -1.6, 0.0];

    let cross_z = |t: &Tri| {
        (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0])
    };
    let raw_sliver: Tri = [a, b, mid].map(|p| p.map(f64::from));
    let raw_snapped: Tri = raw_sliver.map(|p| p.map(super::snap));
    assert!(cross_z(&raw_sliver) > 0.0, "precondition: input sliver must face +Z");
    assert!(
        cross_z(&raw_snapped) < 0.0,
        "precondition: coarse SNAP_GRID must invert the rotated sliver"
    );

    // Emit unshared per-triangle vertices, matching `tris_to_mesh`, so this
    // proves promotion keys vertices by canonical position rather than index.
    let mut mesh = Mesh::new();
    for tri in [[a, b, mid], [a, mid, east], [mid, b, east], [b, a, west]] {
        let base = (mesh.positions.len() / 3) as u32;
        for p in tri {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    let tris = mesh_to_tris(&mesh);
    assert_eq!(tris.len(), 4);
    for (idx, t) in tris.iter().enumerate() {
        assert!(cross_z(t) > 0.0, "triangle {idx} folded under mesh_to_tris: nz={}", cross_z(t));
        for p in t {
            for &c in p {
                assert_eq!(
                    (c * 68_719_476_736.0).fract(),
                    0.0,
                    "promoted coord {c} must lie on the 2^-36 fine exact-predicate grid"
                );
            }
        }
    }

    let key = |p: [f64; 3]| p.map(|x| if x == 0.0 { 0 } else { x.to_bits() });
    let mut uses: HashMap<([u64; 3], [u64; 3]), usize> = HashMap::new();
    for t in &tris {
        for k in 0..3 {
            *uses.entry((key(t[k]), key(t[(k + 1) % 3]))).or_insert(0) += 1;
        }
    }
    let [ka, kb, kmid] = tris[0].map(key);
    for (u, v) in [(ka, kb), (kb, kmid), (kmid, ka)] {
        assert_eq!(
            (uses.get(&(u, v)).copied().unwrap_or(0), uses.get(&(v, u)).copied().unwrap_or(0)),
            (1, 1),
            "shared sliver edge must remain bit-identically paired"
        );
    }

    // Non-folding control: an ordinary off-grid cube stays on SNAP_GRID.
    let cube = tris_to_mesh(&cube_mesh(0.1, 2.3));
    for t in mesh_to_tris(&cube) {
        for p in t {
            for c in p {
                assert_eq!(c, super::snap(c), "non-folding mesh must stay on SNAP_GRID");
            }
        }
    }
}

/// #14980: a fan cascade where promoting `P_i` flips the adjacent fan triangle
/// `(O, P_i, P_{i+1})` one wave at a time must converge in linear work with
/// every triangle keeping its original orientation and shared fan edges paired.
#[test]
fn issue_14980_mesh_to_tris_fan_cascade_resolves_all_waves() {
    use std::collections::HashMap;

    const FAN_TRIS: usize = 2048;
    let g = SNAP_GRID as f32;
    let o = [0.0_f32, 0.0, 0.0];
    let s = [2.0 * g, (7.0 / 16.0) * g, 0.0];
    let pt = |i: usize| [i as f32 * g, 0.75 * g, 0.0];

    let mut mesh = Mesh::new();
    let mut raw_signs = Vec::with_capacity(FAN_TRIS + 1);
    let mut push_tri = |tri: [[f32; 3]; 3]| {
        let base = (mesh.positions.len() / 3) as u32;
        for p in tri {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&[0.0, 0.0, -1.0]);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
        let r = tri.map(|p| p.map(f64::from));
        let nz = (r[1][0] - r[0][0]) * (r[2][1] - r[0][1])
            - (r[1][1] - r[0][1]) * (r[2][0] - r[0][0]);
        raw_signs.push(nz);
    };
    push_tri([o, s, pt(4)]);
    for i in 4..4 + FAN_TRIS {
        push_tri([o, pt(i), pt(i + 1)]);
    }

    let tris = mesh_to_tris(&mesh);
    assert_eq!(tris.len(), FAN_TRIS + 1);
    for (idx, (t, raw_nz)) in tris.iter().zip(raw_signs.iter()).enumerate() {
        let cur_nz = (t[1][0] - t[0][0]) * (t[2][1] - t[0][1])
            - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]);
        assert!(
            raw_nz * cur_nz > 0.0,
            "fan triangle {idx} folded: raw_nz={raw_nz}, cur_nz={cur_nz}"
        );
    }

    // Shared fan spokes `(O, P_i)` for `i = 4..4+FAN_TRIS` must stay bit-paired.
    let key = |p: [f64; 3]| p.map(|x| if x == 0.0 { 0 } else { x.to_bits() });
    let mut uses: HashMap<([u64; 3], [u64; 3]), usize> = HashMap::new();
    for t in &tris {
        for k in 0..3 {
            *uses.entry((key(t[k]), key(t[(k + 1) % 3]))).or_insert(0) += 1;
        }
    }
    let ko = key(tris[0][0]);
    for tri in &tris[1..] {
        let kp = key(tri[1]);
        assert_eq!(
            (uses.get(&(ko, kp)).copied().unwrap_or(0), uses.get(&(kp, ko)).copied().unwrap_or(0)),
            (1, 1),
            "shared fan spoke must remain bit-identically paired"
        );
    }
}

/// #14980: distinct raw vertices that collide onto the same coarse `SNAP_GRID`
/// cell must remain welded on that cell even when an incident sliver folds,
/// while a non-colliding folded sliver in the same mesh still promotes onto
/// the `2^-36` fine grid.
#[test]
fn issue_14980_mesh_to_tris_keeps_coarse_grid_collisions_welded() {
    let g = SNAP_GRID as f32;
    let a = [0.0_f32, 0.0, 0.0];
    let b = [1.0_f32, 2.0 * g, 0.0];
    let c = [0.125_f32, 0.3 * g, 0.0];
    let c2 = [0.125_f32, 0.2 * g, 0.0];
    let d = [0.5_f32, 1.0, 0.0];
    let e = [0.5_f32, -1.0, 0.0];

    let a2 = [-1.5199704_f32 + 5.0, -0.68898946_f32 + 5.0, 0.0];
    let b2 = [-0.75747573_f32 + 5.0, -1.8631283_f32 + 5.0, 0.0];
    let mid2 = [-1.3157303_f32 + 5.0, -1.0034907_f32 + 5.0, 0.0];

    let mut mesh = Mesh::new();
    for tri in [[a, b, c], [a, c2, d], [c2, b, d], [a, e, b], [a2, b2, mid2]] {
        let base = (mesh.positions.len() / 3) as u32;
        for p in tri {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    let tris = mesh_to_tris(&mesh);
    assert_eq!(tris.len(), 5);
    let welded = [0.125, 0.0, 0.0];
    assert_eq!(
        [tris[0][2], tris[1][1], tris[2][0]],
        [welded; 3],
        "distinct raw vertices sharing a coarse SNAP_GRID cell must stay welded"
    );

    let t = tris[4];
    let nz = (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]);
    assert!(
        nz > 0.0,
        "non-colliding folded sliver in the same mesh must still stay +Z: nz={nz}"
    );
}

/// #14980: promoting a corner `A` shared with a healthy triangle `ABC` whose
/// corner `C` is pinned on a coarse-grid weld (`C`/`C'`) can irreversibly flip
/// `ABC`. Promoting free corners `D, E` of `ADE` first resolves `ADE` while
/// holding `A` coarse, preserving the `C`/`C'` weld and all three `+Z` normals.
#[test]
fn issue_14980_mesh_to_tris_avoids_pinned_adjacent_fold() {
    let g = SNAP_GRID as f32;
    let a = [0.0_f32, 3.0 * g / 8.0, 0.0];
    let b = [1.0_f32, -g, 0.0];
    let c = [0.125_f32, 7.0 * g / 16.0, 0.0];
    let c_prime = [0.125_f32, 5.0 * g / 16.0, 0.0];
    let f = [0.0_f32, 1.0, 0.0];
    let d = [-1.0_f32, 11.0 * g / 8.0, 0.0];
    let e = [-0.5_f32, 5.0 * g / 8.0, 0.0];

    let mut mesh = Mesh::new();
    for tri in [[a, b, c], [a, c_prime, f], [a, d, e]] {
        let base = (mesh.positions.len() / 3) as u32;
        for p in tri {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    let tris = mesh_to_tris(&mesh);
    assert_eq!(tris.len(), 3);
    assert_eq!(
        [tris[0][2], tris[1][1]],
        [[0.125, 0.0, 0.0]; 2],
        "C and C' must remain welded on the coarse SNAP_GRID cell"
    );
    assert_eq!(
        [tris[0][0], tris[1][0], tris[2][0]],
        [[0.0, 0.0, 0.0]; 3],
        "shared pinned-adjacent corner A must stay coarse once D and E resolve ADE"
    );
    for (idx, t) in tris.iter().enumerate() {
        let nz =
            (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]);
        assert!(nz > 0.0, "triangle {idx} must preserve +Z orientation: nz={nz}");
    }
}

/// #14980: when corner `A` is temporarily blocked by healthy pinned-incident
/// `ABC` while `ADE` folds, promoting `B` later clears `ABC`'s block and must
/// wake `A` so all six triangles end `+Z` regardless of seed emission order.
#[test]
fn issue_14980_mesh_to_tris_wakes_blocked_corner_after_neighbor_promotes() {
    let g = SNAP_GRID as f32;
    let pt = |x: f32, yg: f32| [x, yg * g, 0.0];
    let sym = |x: f32, yg: f32| pt(1.0 - x, -1.0 - yg);

    let a = pt(0.0, 3.0 / 8.0);
    let b = pt(1.0, -11.0 / 8.0);
    let c = pt(0.25, 1.0 / 16.0);
    let c_prime = pt(0.25, 1.0 / 8.0);
    let f = pt(0.0, 65_536.0);
    let d = pt(-1.0, 5.0 / 8.0);
    let e = pt(-0.5, 7.0 / 16.0);
    let h = pt(-0.25, 0.0);
    let d2 = sym(-1.0, 5.0 / 8.0);
    let e2 = sym(-0.5, 7.0 / 16.0);
    let h2 = sym(-0.25, 0.0);

    let orders = [
        ("given", [[a, b, c], [a, c_prime, f], [a, d, e], [b, d2, e2], [e, d, h], [e2, d2, h2]]),
        ("swapped", [[a, b, c], [a, c_prime, f], [a, d, e], [b, d2, e2], [e2, d2, h2], [e, d, h]]),
    ];
    for (label, faces) in orders {
        let mut mesh = Mesh::new();
        for tri in faces {
            let base = (mesh.positions.len() / 3) as u32;
            for p in tri {
                mesh.positions.extend_from_slice(&p);
                mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
            }
            mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
        }
        let tris = mesh_to_tris(&mesh);
        assert_eq!(tris.len(), 6, "{label}: triangle count changed");
        assert_eq!(
            [tris[0][2], tris[1][1]],
            [[0.25, 0.0, 0.0]; 2],
            "{label}: C and C' must remain welded on the coarse SNAP_GRID cell"
        );
        for (idx, t) in tris.iter().enumerate() {
            let nz = (t[1][0] - t[0][0]) * (t[2][1] - t[0][1])
                - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]);
            assert!(nz > 0.0, "{label}: triangle {idx} folded: nz={nz}");
        }
    }
}
