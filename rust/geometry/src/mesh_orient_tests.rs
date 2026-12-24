// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for [`super`] — the outward-orienting pass and the topology verdict it
//! now reports. Split out of `mesh_orient.rs` so that file stays under the
//! module-size rule.

use super::*;
use std::cell::Cell;

thread_local! {
    /// Test-only probe: coordinates the orienter's weld grid quantised with the
    /// inline rounding (bumped from the key closure under `cfg(test)` only).
    static INLINE_ROUNDS: Cell<u64> = const { Cell::new(0) };
    /// Test-only probe: edge comparisons performed inside Stage-2 pairing and
    /// non-manifold checks (verifies linear scaling on coplanar-x slabs and
    /// many-cube meshes without wall-clock timing).
    static STAGE2_EDGE_CMPS: Cell<u64> = const { Cell::new(0) };
}

pub(super) fn note_inline_round() {
    INLINE_ROUNDS.with(|rounds| rounds.set(rounds.get() + 1));
}

pub(super) fn note_stage2_edge_cmp() {
    STAGE2_EDGE_CMPS.with(|cmps| cmps.set(cmps.get() + 1));
}

/// Build a unit cube as a flat-shaded mesh (positions not index-shared), with
/// `bad` triangle indices given as flipped (inward) so the winding is mixed.
fn cube(flipped: &[usize]) -> Mesh {
    cube_at(0.0, 1.0, flipped)
}

/// [`cube`] generalised: side `s`, min corner at `(o, o, o)`.
fn cube_at(o: f64, s: f64, flipped: &[usize]) -> Mesh {
    // 12 triangles, outward-wound.
    let p = |a: f64, b: f64, c: f64| [a as f32, b as f32, c as f32];
    let (l, h) = (o, o + s);
    let c = [
        p(l, l, l), p(h, l, l), p(h, h, l), p(l, h, l),
        p(l, l, h), p(h, l, h), p(h, h, h), p(l, h, h),
    ];
    let faces: [[usize; 3]; 12] = [
        [0, 2, 1], [0, 3, 2], // bottom z=0 (outward -z)
        [4, 5, 6], [4, 6, 7], // top z=1 (outward +z)
        [0, 1, 5], [0, 5, 4], // front y=0
        [2, 3, 7], [2, 7, 6], // back y=1
        [1, 2, 6], [1, 6, 5], // right x=1
        [0, 4, 7], [0, 7, 3], // left x=0
    ];
    let mut m = Mesh::new();
    for (t, f) in faces.iter().enumerate() {
        let mut tri = *f;
        if flipped.contains(&t) {
            tri.swap(1, 2);
        }
        for &vi in &tri {
            m.positions.extend_from_slice(&c[vi]);
            m.normals.extend_from_slice(&[0.0, 0.0, 0.0]);
        }
        let base = (m.indices.len()) as u32;
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    m
}

fn bad_edges(m: &Mesh) -> usize {
    let q = |v: f32| (v as f64 * WELD_SCALE).round() as i64;
    let key = |i: u32| {
        let b = i as usize * 3;
        (q(m.positions[b]), q(m.positions[b + 1]), q(m.positions[b + 2]))
    };
    let mut dir: FxHashMap<((i64, i64, i64), (i64, i64, i64)), u32> = FxHashMap::default();
    for t in m.indices.chunks_exact(3) {
        let (a, b, c) = (key(t[0]), key(t[1]), key(t[2]));
        for e in [(a, b), (b, c), (c, a)] {
            *dir.entry(e).or_insert(0) += 1;
        }
    }
    dir.values().filter(|&&c| c >= 2).count()
}

#[test]
fn fixes_mixed_winding_to_consistent_outward() {
    let mut m = cube(&[3, 7, 10]); // three inward-flipped faces
    assert!(bad_edges(&m) > 0, "fixture must start winding-inconsistent");
    let flipped = orient_mesh_outward(&mut m);
    assert!(flipped, "the mixed-winding cube must be re-oriented");
    assert_eq!(bad_edges(&m), 0, "winding must be consistent after orient");
}

#[test]
fn already_outward_is_untouched() {
    let mut m = cube(&[]);
    let before = m.indices.clone();
    let flipped = orient_mesh_outward(&mut m);
    assert!(!flipped, "a clean outward cube must not be touched");
    assert_eq!(m.indices, before, "index buffer must be byte-identical");
}

#[test]
fn fully_inward_cube_is_flipped_outward() {
    // Every face inward: globally consistent but negative volume → flip all.
    let all: Vec<usize> = (0..12).collect();
    let mut m = cube(&all);
    assert_eq!(bad_edges(&m), 0, "a fully-inward cube is still consistent");
    let flipped = orient_mesh_outward(&mut m);
    assert!(flipped, "an inward-wound cube must be flipped outward");
    assert_eq!(bad_edges(&m), 0);
}

/// An OPEN sheet (a flat quad = two tris, with boundary edges) has no
/// meaningful enclosed volume. Even with one tri authored backwards, the
/// orienter must leave it byte-identical rather than flip it by a bogus
/// signed volume (which would reverse a TIN / SurfaceModel's authored normals).
#[test]
fn open_sheet_is_left_untouched() {
    let p = [
        [0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
    ];
    let faces: [[usize; 3]; 2] = [[0, 1, 2], [0, 3, 2]]; // tri 1 deliberately reversed
    let mut m = Mesh::new();
    for f in &faces {
        for &vi in f {
            m.positions.extend_from_slice(&p[vi]);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        let base = m.indices.len() as u32;
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    let before = m.indices.clone();
    let flipped = orient_mesh_outward(&mut m);
    assert!(!flipped, "an open sheet must not be re-oriented");
    assert_eq!(m.indices, before, "open-sheet index buffer must be untouched");
}

/// Malformed buffers (an index past the vertex array) must bail cleanly, not
/// panic.
#[test]
fn malformed_indices_bail_without_panic() {
    let mut m = cube(&[]);
    m.indices[0] = 9999; // out of range
    let flipped = orient_mesh_outward(&mut m);
    assert!(!flipped, "malformed input must be a no-op");
}

// ---------------------------------------------------------------------------
// The verdict (#1891). `orient_mesh_outward` already computed `closed` and
// `orientable` per component and discarded them; these pin what it now reports.
// ---------------------------------------------------------------------------

/// A translate-by-`d` copy of `m`, appended — two disjoint bodies in one mesh.
fn plus_translated(m: &Mesh, d: [f32; 3]) -> Mesh {
    let mut out = m.clone();
    let base = (out.positions.len() / 3) as u32;
    for v in m.positions.chunks_exact(3) {
        out.positions
            .extend_from_slice(&[v[0] + d[0], v[1] + d[1], v[2] + d[2]]);
    }
    out.normals.extend_from_slice(&m.normals);
    out.indices.extend(m.indices.iter().map(|i| i + base));
    out
}

/// A closed cube is exactly what the volume gate is looking for: one closed,
/// orientable component.
#[test]
fn closed_cube_reports_one_closed_orientable_component() {
    let mut m = cube(&[]);
    let v = orient_mesh_outward_verdict(&mut m);
    assert_eq!(
        v,
        OrientVerdict {
            flipped: false,
            all_closed: true,
            all_orientable: true,
            components: 1,
        }
    );
    assert!(v.is_single_closed_solid());
}

/// The verdict must survive a re-orientation: a mixed-winding cube is still ONE
/// closed component after the pass fixes it, and reporting otherwise would deny
/// a volume to every faceted brep the orienter successfully repaired.
#[test]
fn a_repaired_cube_is_still_a_single_closed_solid() {
    let mut m = cube(&[3, 7, 10]);
    let v = orient_mesh_outward_verdict(&mut m);
    assert!(v.flipped, "the fixture must actually have been re-wound");
    assert!(
        v.is_single_closed_solid(),
        "repairing the winding does not make the surface less closed: {v:?}"
    );
}

/// An OPEN sheet must be reported open. This is the clause that keeps a
/// divergence-theorem volume off material-layer wall slices and TINs, where the
/// sum is arbitrary rather than merely inaccurate.
#[test]
fn open_sheet_reports_not_closed() {
    let p = [
        [0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
    ];
    let faces: [[usize; 3]; 2] = [[0, 1, 2], [0, 3, 2]];
    let mut m = Mesh::new();
    for f in &faces {
        for &vi in f {
            m.positions.extend_from_slice(&p[vi]);
            m.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
        let base = m.indices.len() as u32;
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    let v = orient_mesh_outward_verdict(&mut m);
    assert!(!v.all_closed, "a quad with boundary edges is not closed");
    assert!(!v.is_single_closed_solid());
}

/// Two disjoint closed cubes are TWO components. The count is load-bearing:
/// this pass flips each closed component to positive volume, so it cannot tell
/// two solids apart from a solid plus the shell of its own cavity — and the
/// second sums to `outer + cavity` where the truth is `outer − cavity`.
#[test]
fn two_disjoint_cubes_report_two_components_and_no_single_solid() {
    let mut m = plus_translated(&cube(&[]), [10.0, 0.0, 0.0]);
    let v = orient_mesh_outward_verdict(&mut m);
    assert_eq!(v.components, 2, "two disjoint bodies are two components");
    assert!(v.all_closed && v.all_orientable, "both bodies are closed: {v:?}");
    assert!(
        !v.is_single_closed_solid(),
        "closed-but-two-pieces must NOT license a volume"
    );
}

/// A shell nested INSIDE another is the case the component count exists to
/// refuse: both are closed, both get flipped outward, and summing them reports
/// `outer + inner` for what is physically `outer − inner`.
#[test]
fn a_shell_inside_a_shell_is_refused_not_summed() {
    // Inner cube fully inside the outer one (0.25..0.75 inside 0..1).
    let inner = {
        let mut m = cube(&[]);
        for v in m.positions.chunks_exact_mut(3) {
            v[0] = v[0] * 0.5 + 0.25;
            v[1] = v[1] * 0.5 + 0.25;
            v[2] = v[2] * 0.5 + 0.25;
        }
        m
    };
    let mut m = cube(&[]);
    let base = (m.positions.len() / 3) as u32;
    m.positions.extend_from_slice(&inner.positions);
    m.normals.extend_from_slice(&inner.normals);
    m.indices.extend(inner.indices.iter().map(|i| i + base));

    let v = orient_mesh_outward_verdict(&mut m);
    assert_eq!(v.components, 2);
    assert!(
        !v.is_single_closed_solid(),
        "a cavity shell is indistinguishable from a second solid here, so neither may pass"
    );
}

/// Buffers the pass refuses to analyse claim NOTHING. `all_closed` false rather
/// than vacuously true, so a consumer gating a volume on it emits nothing.
#[test]
fn unanalysable_meshes_report_indeterminate() {
    let mut malformed = cube(&[]);
    malformed.indices[0] = 9999;
    assert_eq!(
        orient_mesh_outward_verdict(&mut malformed),
        OrientVerdict::INDETERMINATE
    );

    let mut tiny = Mesh::new();
    tiny.positions.extend_from_slice(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    tiny.normals.extend_from_slice(&[0.0; 9]);
    tiny.indices.extend_from_slice(&[0, 1, 2]);
    assert_eq!(
        orient_mesh_outward_verdict(&mut tiny),
        OrientVerdict::INDETERMINATE,
        "one triangle cannot enclose a volume, so it must not claim to be closed"
    );
    const { assert!(!OrientVerdict::INDETERMINATE.all_closed) };
    assert!(!OrientVerdict::INDETERMINATE.is_single_closed_solid());
}

/// THE NO-GEOMETRY-CHANGE PIN. Reporting the verdict must not move one index or
/// one vertex: the legacy entry point and the verdict entry point have to
/// mutate byte-identically, and the legacy `bool` has to stay `verdict.flipped`.
/// Every mesh shape the pass distinguishes is checked, because the flip
/// decision differs per shape.
#[test]
fn reporting_the_verdict_does_not_change_a_single_index() {
    let fixtures = [
        cube(&[]),
        cube(&[3, 7, 10]),
        cube(&(0..12).collect::<Vec<_>>()),
        plus_translated(&cube(&[]), [10.0, 0.0, 0.0]),
        plus_translated(&cube(&[1, 4]), [0.0, 10.0, 0.0]),
    ];
    for (i, base) in fixtures.iter().enumerate() {
        let mut legacy = base.clone();
        let mut with_verdict = base.clone();
        let flipped = orient_mesh_outward(&mut legacy);
        let verdict = orient_mesh_outward_verdict(&mut with_verdict);
        assert_eq!(
            legacy.indices, with_verdict.indices,
            "fixture {i}: the two entry points must produce the SAME index buffer"
        );
        assert_eq!(
            legacy.positions, with_verdict.positions,
            "fixture {i}: neither may touch positions at all"
        );
        assert_eq!(
            flipped, verdict.flipped,
            "fixture {i}: the legacy bool must remain exactly `verdict.flipped`"
        );
    }
}

/// Flat-shaded triangle soup from a vertex table and a face list — one vertex
/// per corner, exactly like [`cube`], so welding (not index sharing) is what
/// builds the edge graph.
fn soup(verts: &[[f32; 3]], faces: &[[usize; 3]]) -> Mesh {
    let mut m = Mesh::new();
    for f in faces {
        for &vi in f {
            m.positions.extend_from_slice(&verts[vi]);
            m.normals.extend_from_slice(&[0.0, 0.0, 0.0]);
        }
        let base = m.indices.len() as u32;
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    m
}

/// `all_closed` must reject a NON-MANIFOLD edge, not just a boundary one.
///
/// Two tetrahedra glued at a shared face, with that face emitted by BOTH — the
/// doubled coincident sheet `router::layers` names as the "ghost face", and what
/// exporters produce whenever two bodies are stacked at a common interface.
/// Every edge here has TWO or FOUR incident triangles, never one, so a gate
/// that asks "is any edge under-shared" (`count < 2`) sees a perfectly closed
/// shell and licenses a divergence-theorem volume over a surface with no
/// well-defined inside. The pass asks `count != 2`; this pins that.
///
/// The existing open-sheet fixtures cannot see the difference: their bad edges
/// are BOUNDARY edges, degree 1, which both readings reject. Only a
/// degree-FOUR edge separates the two.
#[test]
fn a_doubled_interface_face_is_not_closed_even_though_no_edge_is_under_shared() {
    // P, Q, R = the shared base; A above it, B below it.
    let verts = [
        [0.0f32, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [0.0, 0.0, -1.0],
    ];
    let faces = [
        [0, 1, 2], [3, 1, 0], [3, 2, 1], [3, 0, 2], // tetra A, base included
        [0, 2, 1], [4, 0, 1], [4, 1, 2], [4, 2, 0], // tetra B, base included again
    ];
    let mut m = soup(&verts, &faces);

    // The fixture's defining property: no edge is under-shared, three are
    // OVER-shared. Asserted, not assumed — it is the whole point of the case.
    let q = |v: f32| (v as f64 * WELD_SCALE).round() as i64;
    let mut counts: FxHashMap<((i64, i64, i64), (i64, i64, i64)), u32> = FxHashMap::default();
    for t in m.indices.chunks_exact(3) {
        let key = |i: u32| {
            let b = i as usize * 3;
            (q(m.positions[b]), q(m.positions[b + 1]), q(m.positions[b + 2]))
        };
        let (a, b, c) = (key(t[0]), key(t[1]), key(t[2]));
        for (x, y) in [(a, b), (b, c), (c, a)] {
            let e = if x < y { (x, y) } else { (y, x) };
            *counts.entry(e).or_insert(0) += 1;
        }
    }
    assert!(
        counts.values().all(|&c| c >= 2),
        "fixture must have NO boundary edge, else it cannot distinguish the two readings"
    );
    assert_eq!(
        counts.values().filter(|&&c| c > 2).count(),
        3,
        "the doubled base contributes exactly three non-manifold edges"
    );

    let before = m.indices.clone();
    let v = orient_mesh_outward_verdict(&mut m);
    assert!(
        !v.all_closed,
        "a shell with a degree-4 edge is NOT closed — it has no well-defined inside: {v:?}"
    );
    assert!(
        !v.is_single_closed_solid(),
        "and therefore must not license a volume: {v:?}"
    );
    assert_eq!(
        m.indices, before,
        "an unclosed component is left wound exactly as authored"
    );
}

/// `all_orientable` must be able to come out FALSE. Nothing else in the suite
/// ever observes it: every other fixture is orientable, so the contradiction
/// branch could be deleted outright and the whole package still passed.
///
/// The 6-vertex hemi-icosahedron is the minimal triangulation of the real
/// projective plane: 6 vertices, 15 edges, 10 faces, χ = 1. Every edge is
/// shared by EXACTLY two triangles — so it is closed and manifold — yet
/// orientation propagated around it comes back reversed. That combination
/// (closed AND non-orientable) is the only one that isolates the branch; an
/// open Möbius band would be rejected by `all_closed` first and prove nothing.
///
/// The positions are the octahedron's, which makes the surface self-intersect
/// in R³. That is unavoidable — no closed non-orientable surface embeds in R³ —
/// and irrelevant here: the pass reads welded positions for vertex identity and
/// the edge graph for topology, and never reaches the signed-volume sum on a
/// component it has already refused.
#[test]
fn a_closed_but_non_orientable_shell_is_refused_rather_than_wound_outward() {
    let verts = [
        [1.0f32, 0.0, 0.0],
        [-1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, -1.0, 0.0],
        [0.0, 0.0, 1.0],
        [0.0, 0.0, -1.0],
    ];
    let faces = [
        [0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5], [0, 5, 1],
        [1, 2, 4], [2, 3, 5], [3, 4, 1], [4, 5, 2], [5, 1, 3],
    ];
    let mut m = soup(&verts, &faces);
    let before = m.indices.clone();
    let v = orient_mesh_outward_verdict(&mut m);

    assert_eq!(v.components, 1, "the hemi-icosahedron is connected: {v:?}");
    assert!(
        v.all_closed,
        "every one of its 15 edges is shared by exactly two triangles: {v:?}"
    );
    assert!(
        !v.all_orientable,
        "a projective plane has no consistent orientation, so the pass must say so: {v:?}"
    );
    assert!(
        !v.is_single_closed_solid(),
        "closed is not enough — without an orientation the sign of each \
         triangle's contribution is arbitrary: {v:?}"
    );
    assert!(!v.flipped, "nothing may be re-wound: {v:?}");
    assert_eq!(
        m.indices, before,
        "a non-orientable component keeps the winding it was authored with"
    );
}

// #3988: index sharing is storage only. The orienter must produce the same
// ordered, directed triangles and topology for shared, soup and sparse storage.
#[test]
fn issue_3988_orientation_is_independent_of_vertex_index_sharing() {
    for flipped in [&[][..], &[0][..], &[2, 4, 7][..], &[0, 1, 2, 3, 4, 5][..]] {
        let mut expanded = cube(flipped);
        let mut indexed = Mesh::new();
        let mut ids = FxHashMap::default();
        for p in expanded.positions.chunks_exact(3) {
            let key = (p[0].to_bits(), p[1].to_bits(), p[2].to_bits());
            let id = *ids.entry(key).or_insert_with(|| {
                let id = indexed.positions.len() as u32 / 3;
                indexed.positions.extend_from_slice(p);
                id
            });
            indexed.indices.push(id);
        }
        let mut sparse = indexed.clone();
        // Unreferenced positions must not influence welding IDs or topology.
        sparse.positions.extend(std::iter::repeat_n(37.0, 300));
        let expected = orient_mesh_outward_verdict(&mut expanded);
        for m in [&mut indexed, &mut sparse] {
            assert_eq!(orient_mesh_outward_verdict(m), expected);
            assert_eq!(directed_positions(m), directed_positions(&expanded));
        }
        assert!(expected.is_single_closed_solid());
    }
}

// #3988: compact edge bookkeeping must preserve the actual incidence stream,
// including repeated triangle IDs. Only count<=2 exposes triangle slots.
#[test]
fn compact_incidence_preserves_incident_prefixes_3988() {
    for sequence in [
        (0..16).collect::<Vec<usize>>(),
        vec![7; 16],
        vec![usize::MAX / 3, usize::MAX / 3 - 1, 0, 1, 1, 0],
    ] {
        let mut edge = EdgeInc::default();
        let mut oracle = Vec::new();
        assert_eq!(edge.count(), 0);
        assert!(edge.incident().is_empty());
        for triangle in sequence {
            oracle.push(triangle);
            edge.push(triangle);
            assert_eq!(edge.count() as usize, oracle.len());
            if oracle.len() <= 2 {
                assert_eq!(edge.incident(), oracle);
            }
        }
    }
}

// #3988: the old record's u32 arithmetic is observable at overflow. Starting
// near the boundary avoids allocating billions of triangles while checking the
// same state transitions, including usize::MAX collision on wasm32.
#[test]
fn compact_incidence_preserves_counter_overflow_3988() {
    #[derive(Clone)]
    struct Original { tris: [usize; 2], count: u32 }
    impl Original {
        fn push(&mut self, triangle: usize) {
            if self.count < 2 { self.tris[self.count as usize] = triangle; }
            self.count += 1;
        }
    }
    let mut original = Original { tris: [42, 73], count: u32::MAX - 1 };
    let mut compact = EdgeInc {
        tris: [(u32::MAX - 1) as usize, EdgeInc::NONMANIFOLD],
    };
    original.push(9);
    compact.push(9);
    assert_eq!(compact.count(), original.count);
    let original_overflow = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        original.push(10);
    }));
    let compact_overflow = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        compact.push(10);
    }));
    assert_eq!(compact_overflow.is_err(), original_overflow.is_err());
    assert_eq!(compact.count(), original.count);
    if original_overflow.is_ok() {
        assert!(compact.incident().is_empty());
        for triangle in [19, 23] {
            original.push(triangle);
            compact.push(triangle);
            assert_eq!(compact.count(), original.count);
            assert_eq!(compact.incident(), &original.tris[..original.count as usize]);
        }
    }
}

/// #3988: compare dense links with the original map incidence representation
/// through the SAME canonical orientation pass, including exact winding order.
fn assert_dense_matches_map_3988(input: &Mesh) {
    let mut dense = input.clone();
    let mut wide = input.clone();
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
    let dense_verdict = orient_mesh_outward_verdict(&mut dense);
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch {
        edge_tris: EdgeAdjacency::wide_for_test(), ..OrientScratch::default()
    }));
    let wide_verdict = orient_mesh_outward_verdict(&mut wide);
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
    assert_eq!(dense_verdict, wide_verdict);
    assert_eq!(dense.indices, wide.indices);
    assert_eq!(dense.positions.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        wide.positions.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
    assert_eq!(dense.normals.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        wide.normals.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
}

#[test]
fn dense_adjacency_preserves_orientation_and_degenerate_incidence_3988() {
    for mask in 0..256u32 {
        let flips: Vec<usize> = (0..12).filter(|bit| mask & (1 << bit) != 0).collect();
        assert_dense_matches_map_3988(&cube(&flips));
    }
    let vertices = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    // Repeated non-zero edges within one degenerate triangle are two distinct
    // incidences; a later third incidence must revoke BOTH earlier links.
    for faces in [
        vec![[0, 1, 0], [0, 2, 3]],
        vec![[0, 1, 0], [0, 1, 2]],
        vec![[0, 1, 2], [1, 0, 3], [0, 1, 3]],
        vec![[0, 0, 0], [1, 1, 1]],
        vec![[0, 1, 2], [0, 2, 1]],
    ] { assert_dense_matches_map_3988(&soup(&vertices, &faces)); }
    // File-like arbitrary topology, deterministic and including repeated refs.
    let mut state = 0x3988u32;
    for _ in 0..128 {
        let faces: Vec<[usize; 3]> = (0..17).map(|_| std::array::from_fn(|_| {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            ((state >> 16) & 3) as usize
        })).collect();
        assert_dense_matches_map_3988(&soup(&vertices, &faces));
    }
    let mut malformed = cube(&[]);
    malformed.indices.push(u32::MAX);
    assert_dense_matches_map_3988(&malformed);
    let mut partial = cube(&[3]);
    partial.indices.push(0);
    assert_dense_matches_map_3988(&partial);
}

#[test]
fn dense_adjacency_reuses_links_across_width_transitions_3988() {
    let mut retained_dense = OrientScratch::default();
    for triangles in [2, 21845, 21846, 7, 24000, 2] {
        // Disjoint closed tetrahedra exercise volume order and orientation;
        // trailing open triangles cover counts not divisible by four.
        let mut input = Mesh::new();
        for t in 0..triangles {
            let group = t / 4;
            let x = group as f32 * 4.0;
            let vertices = [[x, 0.0, 0.0], [x + 1.0, 0.0, 0.0],
                [x, 1.0, 0.0], [x, 0.0, 1.0]];
            let faces = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
            let part = soup(&vertices, &[faces[t % 4]]);
            let offset = input.positions.len() as u32 / 3;
            input.positions.extend(part.positions);
            input.normals.extend(part.normals);
            input.indices.extend(part.indices.into_iter().map(|i| i + offset));
        }
        let mut expected = input.clone();
        ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch {
            edge_tris: EdgeAdjacency::wide_for_test(), ..OrientScratch::default()
        }));
        let expected_verdict = orient_mesh_outward_verdict(&mut expected);
        ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(retained_dense));
        let actual_verdict = orient_mesh_outward_verdict(&mut input);
        retained_dense = ORIENT_SCRATCH.with(|slot| slot.borrow_mut().take().unwrap());
        assert_eq!(actual_verdict, expected_verdict, "{triangles} triangles");
        assert_eq!(input.indices, expected.indices, "{triangles} triangles");
    }
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
}

/// The outward flip is decided by the SIGN of a divergence-theorem sum. Summed
/// about the world origin each term is O(|v|^3), so for a small solid far from
/// the origin the sum cancels catastrophically and the sign is rounding noise.
///
/// Concrete numbers for this fixture, a correctly OUTWARD-wound 1 cm cube with
/// its min corner at 9900.123 m on every axis (true 6V = 6.0e-6): the
/// world-origin sum came out -2.678e-4, the WRONG sign at 45x the true
/// magnitude, and this pass flipped the entire shell inside-out while the
/// inward-wound copy was left alone. Referenced to the component's own AABB
/// centre the same cube sums to +5.578e-6 (the ~7% shortfall is the f32
/// storage of a 1 cm cube at 9.9 km, 1e-3 m granularity, and is why only the
/// sign is consumed). The identical cube at the origin decides correctly under
/// either reference, so the offset is the only variable.
///
/// Reachability is narrow on purpose: on the viewer positions are stored
/// element-relative (`Mesh.origin`), and native subtracts the IfcSite
/// translation and rebases anything past 10 km. What remains is native, a
/// large offset carried somewhere other than IfcSite, under the RTC threshold,
/// on a closed solid of a few centimetres. This pins the pass as robust to it
/// rather than claiming the canonical path was broken.
/// Regression for #4579.
#[test]
fn a_small_solid_far_from_the_origin_is_oriented_by_its_shape_not_its_position() {
    const ALL: [usize; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for &off in &[0.0, 9900.123] {
        let mut outward = cube_at(off, 0.01, &[]);
        let authored = outward.indices.clone();
        let v = orient_mesh_outward_verdict(&mut outward);
        assert!(v.is_single_closed_solid(), "fixture precondition at {off}: {v:?}");
        assert!(
            !v.flipped,
            "an outward-wound cube at {off} must NOT be flipped inside-out"
        );
        assert_eq!(outward.indices, authored, "at {off}: winding left as authored");

        let mut inward = cube_at(off, 0.01, &ALL);
        let v = orient_mesh_outward_verdict(&mut inward);
        assert!(v.flipped, "an inward-wound cube at {off} must be flipped outward");
        assert_eq!(
            directed_positions(&inward),
            directed_positions(&outward),
            "at {off}: the repaired winding is the outward one, corner for corner"
        );
    }
}

/// The mesh's directed position stream: every corner of every triangle, in
/// index order, as bit patterns. Two meshes agree here only if they wind every
/// triangle the same way corner for corner, which is stricter than comparing
/// rotated faces.
fn directed_positions(m: &Mesh) -> Vec<u32> {
    m.indices
        .iter()
        .flat_map(|&i| m.positions[i as usize * 3..i as usize * 3 + 3].iter().map(|p| p.to_bits()))
        .collect()
}

// ── #7755: a shell nested an odd number of levels deep is a cavity ───────────

/// Signed volume (divergence theorem) of the whole mesh, as a volume consumer
/// sums it.
fn mesh_volume(m: &Mesh) -> f64 {
    let p = |i: u32| {
        let k = i as usize * 3;
        [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
    };
    m.indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
            (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0
        })
        .sum()
}

/// `shells` concatenated into one mesh.
fn merged(shells: &[Mesh]) -> Mesh {
    let mut m = Mesh::new();
    for s in shells {
        let base = (m.positions.len() / 3) as u32;
        m.positions.extend_from_slice(&s.positions);
        m.normals.extend_from_slice(&s.normals);
        m.indices.extend(s.indices.iter().map(|i| i + base));
    }
    m
}

/// A solid with a cavity shell authored opposite to it (as a full revolution
/// writes its bore): the volume is `outer - cavity`, also when the whole body
/// arrives inside-out (a mirrored placement), and the cavity is the only
/// negative shell.
#[test]
fn a_cavity_shell_is_wound_into_its_cavity_7755() {
    let all: Vec<usize> = (0..12).collect();
    for (outer_flips, cavity_flips) in [(&[][..], &all[..]), (&all[..], &[][..])] {
        let mut m = merged(&[cube_at(0.0, 10.0, outer_flips), cube_at(2.0, 6.0, cavity_flips)]);
        let v = orient_mesh_outward_verdict(&mut m);
        assert_eq!(v.components, 2, "{v:?}");
        assert!(v.all_closed && v.all_orientable, "{v:?}");
        let volume = mesh_volume(&m);
        assert!(
            (volume - (1000.0 - 216.0)).abs() < 1e-3,
            "outer flipped={}: volume {volume}, expected outer - cavity = 784",
            !outer_flips.is_empty()
        );
    }
}

/// Nesting alone is not a cavity: a solid authored the SAME way as the solid
/// around it (window frames inside a window's envelope box in
/// FM_ARC_DigitalHub, a pipe inside a sleeve, an embedded duplicate) is a
/// separate solid and stays positive, as before #7755. So does a nested shell
/// whose authored winding is inconsistent (no signal to read).
#[test]
fn a_same_wound_or_inconsistent_nested_solid_stays_positive_7755() {
    for inner_flips in [&[][..], &[0, 1, 2][..]] {
        let mut m = merged(&[cube_at(0.0, 10.0, &[]), cube_at(2.0, 6.0, inner_flips)]);
        orient_mesh_outward_verdict(&mut m);
        let volume = mesh_volume(&m);
        assert!(
            (volume - (1000.0 + 216.0)).abs() < 1e-3,
            "inner flips {inner_flips:?}: volume {volume}, expected two positive solids = 1216"
        );
    }
}

/// An island inside the cavity (depth 2) is solid again; a second cube far
/// away (depth 0) stays positive; a duplicate COINCIDENT shell is not
/// "inside" its twin and stays positive too.
#[test]
fn nesting_parity_alternates_and_disjoint_or_coincident_shells_stay_positive_7755() {
    let all: Vec<usize> = (0..12).collect();
    let mut m = merged(&[
        cube_at(0.0, 10.0, &[]),    // +1000
        cube_at(1.0, 8.0, &all),    // cavity, authored inward: -512
        cube_at(3.0, 4.0, &[]),     // island in the cavity: +64
        cube_at(100.0, 2.0, &all),  // disjoint, inside-out: +8
    ]);
    orient_mesh_outward_verdict(&mut m);
    let volume = mesh_volume(&m);
    assert!((volume - (1000.0 - 512.0 + 64.0 + 8.0)).abs() < 1e-3, "volume {volume}");

    let mut twins = merged(&[cube_at(0.0, 1.0, &[]), cube_at(0.0, 1.0, &[])]);
    orient_mesh_outward_verdict(&mut twins);
    assert!((mesh_volume(&twins) - 2.0).abs() < 1e-9, "coincident twins: {}", mesh_volume(&twins));
}

/// One closed component keeps the old behaviour exactly (no nesting to read):
/// an inside-out cube is flipped positive.
#[test]
fn a_lone_inside_out_shell_is_still_made_positive_7755() {
    let all: Vec<usize> = (0..12).collect();
    let mut m = cube(&all);
    assert!(mesh_volume(&m) < 0.0);
    assert!(orient_mesh_outward_verdict(&mut m).flipped);
    assert!((mesh_volume(&m) - 1.0).abs() < 1e-9);
}

/// The pooled scratch must cost what the CURRENT mesh needs. After one large
/// mesh, orienting a small one used to clear (rewrite every control byte of)
/// the large vertex table again, on every later mesh of the worker. The table a
/// small mesh leaves in the scratch is now sized for that small mesh.
#[test]
fn a_small_mesh_after_a_large_one_resets_a_small_vertex_table() {
    let quad = |x: f32, mesh: &mut Mesh| {
        let part = soup(&[[x, 0.0, 0.0], [x + 1.0, 0.0, 0.0], [x + 1.0, 1.0, 0.0], [x, 1.0, 0.0]], &[[0, 1, 2], [0, 2, 3]]);
        let offset = mesh.positions.len() as u32 / 3;
        mesh.positions.extend(part.positions);
        mesh.normals.extend(part.normals);
        mesh.indices.extend(part.indices.into_iter().map(|i| i + offset));
    };
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
    let mut large = Mesh::new();
    for i in 0..20_000 {
        quad(i as f32 * 2.0, &mut large);
    }
    orient_mesh_outward_verdict(&mut large);
    let large_capacity = ORIENT_SCRATCH.with(|slot| slot.borrow().as_ref().unwrap().vid_of.capacity());
    assert!(large_capacity >= 80_000, "the large mesh grew the table: {large_capacity}");
    let mut small = Mesh::new();
    quad(0.0, &mut small);
    orient_mesh_outward_verdict(&mut small);
    let small_capacity = ORIENT_SCRATCH.with(|slot| slot.borrow().as_ref().unwrap().vid_of.capacity());
    assert!(small_capacity <= 1_024, "a 4-vertex mesh kept a {small_capacity}-entry table");
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
}

/// The work, not the verdict: the orienter's weld-grid key quantises every
/// coordinate with the inline half-away rounding, not a libm `round` call. A
/// tetrahedron given as an indexed mesh of 4 vertices keys each vertex once,
/// three coordinates each, and still orients to a single closed solid.
#[test]
fn orient_grid_keys_are_quantised_without_libm_round() {
    let mut mesh = Mesh::new();
    mesh.positions = vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    mesh.normals = vec![0.0; 12];
    mesh.indices = vec![0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
    let before = INLINE_ROUNDS.with(Cell::get);
    let verdict = orient_mesh_outward_verdict(&mut mesh);
    assert_eq!(INLINE_ROUNDS.with(Cell::get) - before, 12, "three inline roundings per vertex");
    assert!(verdict.is_single_closed_solid());
}

/// #13373. One copy of a corner on an inward face has drifted away from the
/// origin. Either side of half a 10 µm cell must give a different topology.
#[test]
fn weld_grid_distinguishes_roundoff_from_an_open_seam_13373() {
    for sign in [-1.0, 1.0] {
        let mut rounded = cube(&[0]);
        rounded.positions[0] = sign * 4e-6;
        let mut open = rounded.clone();
        open.positions[0] = sign * 6e-6;
        let authored = open.indices.clone();

        let solid = orient_mesh_outward_verdict(&mut rounded);
        assert!(solid.is_single_closed_solid());
        assert!(solid.flipped);
        assert_eq!(bad_edges(&rounded), 0);
        assert!((mesh_volume(&rounded) - 1.0).abs() < 1e-12);

        let sheet = orient_mesh_outward_verdict(&mut open);
        assert_eq!(sheet.components, 1);
        assert!(!sheet.all_closed);
        assert!(!sheet.flipped);
        assert_eq!(open.indices, authored);
    }
}

// ---------------------------------------------------------------------------
// #14048 packet A023: vacuous verdicts and the weld scratch sizing.
// ---------------------------------------------------------------------------

/// A needle pairs its two non-zero edges with each other and a collapsed
/// triangle has no edge at all, so each is a component "closed" only
/// vacuously. Neither bounds anything, so the verdict must not call the mesh
/// closed. Nothing is flipped either way.
#[test]
fn collapsed_and_needle_components_are_not_closed_14048() {
    let mut m = Mesh::new();
    m.positions.extend_from_slice(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 5.0, 5.0, 5.0]);
    m.indices.extend_from_slice(&[0, 0, 1, 2, 2, 2]);
    let before = m.indices.clone();
    let v = orient_mesh_outward_verdict(&mut m);
    assert_eq!(v.components, 2);
    assert!(!v.all_closed, "{v:?}");
    assert!(v.all_orientable, "orientability is not vacuous here: {v:?}");
    assert!(!v.flipped);
    assert_eq!(m.indices, before);

    // A real closed body is still closed.
    let mut cube = cube(&[]);
    let v = orient_mesh_outward_verdict(&mut cube);
    assert!(v.is_single_closed_solid(), "{v:?}");
}

/// A NaN corner keys to 0 on the weld grid, so the welded topology is not the
/// mesh's. Here the copies of one cube corner are all NaN and still weld to one
/// vertex, so the adjacency closes; the verdict must not certify a solid.
#[test]
fn a_non_finite_corner_proves_nothing_14048() {
    let mut control = cube_at(2.0, 1.0, &[]);
    assert!(orient_mesh_outward_verdict(&mut control).is_single_closed_solid());
    let cases = [f32::NAN, f32::INFINITY].map(|bad| [0, 1, 2].map(|axis| (bad, axis)));
    for (bad, axis) in cases.into_iter().flatten() {
        let mut m = cube_at(2.0, 1.0, &[]);
        for p in m.positions.chunks_exact_mut(3) {
            if p == [3.0, 3.0, 3.0] {
                p[axis] = bad;
            }
        }
        let v = orient_mesh_outward_verdict(&mut m);
        assert_eq!(v.components, 1);
        assert!(
            !v.all_closed && !v.all_orientable,
            "corner[{axis}] = {bad}: {v:?}"
        );
        assert!(!v.is_single_closed_solid());
    }
}

/// An indexed mesh needs one corner slot per source vertex. Reserving one per
/// corner first (~6x on a closed indexed body) grew the pooled buffer for good.
/// And a soup with many unreferenced positions keys only its corners.
#[test]
fn weld_scratch_is_sized_to_what_the_mesh_fills_14048() {
    // A unit cube, indexed: 8 vertices, 36 corners.
    let mut m = Mesh::new();
    for i in 0..8u32 {
        m.positions.extend_from_slice(&[(i & 1) as f32, ((i >> 1) & 1) as f32, ((i >> 2) & 1) as f32]);
    }
    m.indices.extend_from_slice(&[
        0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4,
        2, 6, 7, 2, 7, 3, 1, 3, 7, 1, 7, 5, 0, 4, 6, 0, 6, 2,
    ]);
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
    assert!(orient_mesh_outward_verdict(&mut m).is_single_closed_solid());
    let corner = ORIENT_SCRATCH.with(|slot| slot.borrow().as_ref().map(|s| s.corner.capacity()));
    assert!(corner.is_some_and(|c| (8..36).contains(&c)), "corner capacity {corner:?}");

    // Two triangles among 100k unreferenced positions.
    let mut soup = Mesh::new();
    soup.positions.resize(300_000, 7.0);
    soup.positions[..18].copy_from_slice(&[
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 1.0, 0.0, 1.0,
    ]);
    soup.indices.extend_from_slice(&[0, 1, 2, 3, 4, 5]);
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
    orient_mesh_outward_verdict(&mut soup);
    let keys = ORIENT_SCRATCH.with(|slot| slot.borrow().as_ref().map(|s| s.vid_of.capacity()));
    assert!(keys.is_some_and(|c| c < 1_000), "vid_of capacity {keys:?}");
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch::default()));
}

#[test]
fn representable_weld_keys_above_two_to_the_52_still_close_14122() {
    for origin in [68_719_476_736.0, -68_719_476_736.0] {
        let mut mesh = cube_at(origin, 16_384.0, &[]);
        let verdict = orient_mesh_outward_verdict(&mut mesh);
        assert!(verdict.is_single_closed_solid(), "{origin}: {verdict:?}");
    }
    // The same topology beyond the signed grid range cannot be certified.
    let mut overflow = cube_at(2.0e14, 1.0e9, &[]);
    let verdict = orient_mesh_outward_verdict(&mut overflow);
    assert!(!verdict.all_closed && !verdict.all_orientable);
}

#[test]
fn orienter_refuses_partial_triangles_before_flipping_14122() {
    for tail in [&[0][..], &[0, 1]] {
        let mut mesh = cube(&[]);
        mesh.indices.extend_from_slice(tail);
        let before = mesh.indices.clone();
        assert_eq!(orient_mesh_outward_verdict(&mut mesh), OrientVerdict::INDETERMINATE);
        assert_eq!(mesh.indices, before);
    }
}

// ---------------------------------------------------------------------------
// #15035: placement-invariant closure for sub-tolerance duplicate seams.
// ---------------------------------------------------------------------------

/// Rodrigues rotation of `p` by `angle` radians around unit-normalized `axis`.
fn rotate_3d(p: [f64; 3], axis: [f64; 3], angle: f64) -> [f64; 3] {
    let len = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
    let k = [axis[0] / len, axis[1] / len, axis[2] / len];
    let (s, c) = angle.sin_cos();
    let dot = k[0] * p[0] + k[1] * p[1] + k[2] * p[2];
    let cross = [
        k[1] * p[2] - k[2] * p[1],
        k[2] * p[0] - k[0] * p[2],
        k[0] * p[1] - k[1] * p[0],
    ];
    [
        p[0] * c + cross[0] * s + k[0] * dot * (1.0 - c),
        p[1] * c + cross[1] * s + k[1] * dot * (1.0 - c),
        p[2] * c + cross[2] * s + k[2] * dot * (1.0 - c),
    ]
}

/// Build a unit cube (flat-shaded) whose duplicate corner copies are separated
/// by `gap` metres, then rotated and translated before storing as `f32`.
fn gapped_cube(
    gap: f64,
    inward: bool,
    axis: [f64; 3],
    angle: f64,
    shift: [f64; 3],
) -> Mesh {
    let base: [[f64; 3]; 8] = [
        [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0],
    ];
    let faces: [[usize; 3]; 12] = [
        [0, 2, 1], [0, 3, 2],
        [4, 5, 6], [4, 6, 7],
        [0, 1, 5], [0, 5, 4],
        [2, 3, 7], [2, 7, 6],
        [1, 2, 6], [1, 6, 5],
        [0, 4, 7], [0, 7, 3],
    ];
    let dirs: [[f64; 3]; 8] = [
        [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0],
        [0.577_350_269, 0.577_350_269, 0.577_350_269],
        [-1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0],
        [0.707_106_781, -0.707_106_781, 0.0],
    ];
    let mut m = Mesh::new();
    for (fi, f) in faces.iter().enumerate() {
        let mut tri = *f;
        if inward {
            tri.swap(1, 2);
        }
        // Half the faces carry the +gap offset at each corner so duplicate
        // copies of every corner sit exactly `gap` apart in local space.
        let shifted_copy = fi % 2 == 1;
        for &vi in &tri {
            let mut p = base[vi];
            if shifted_copy {
                for k in 0..3 {
                    p[k] += gap * dirs[vi][k];
                }
            }
            let r = rotate_3d(p, axis, angle);
            let q = [(r[0] + shift[0]) as f32, (r[1] + shift[1]) as f32, (r[2] + shift[2]) as f32];
            m.positions.extend_from_slice(&q);
            m.normals.extend_from_slice(&[0.0, 0.0, 0.0]);
        }
        let b = m.indices.len() as u32;
        m.indices.extend_from_slice(&[b, b + 1, b + 2]);
    }
    m
}

/// #15035: a closed solid with duplicate-vertex gaps within half a 10 µm weld
/// cell (1, 2.5, 4 and 4.9 µm) must orient outward regardless of shift, 3D
/// rotation, distance from origin (0 m and 500 m), and authored winding.
#[test]
fn gapped_solid_orients_outward_across_placements_and_rotations_15035() {
    let gaps = [1.0e-6, 2.5e-6, 4.0e-6, 4.9e-6];
    let shifts = [
        [0.0, 0.0, 0.0],
        [4.8e-6, 5.1e-6, 4.9e-6],
        [0.123_456, -0.654_321, 1.333_333],
        [500.0, 0.0, 0.0],
        [500.0, 500.0, 500.0],
        [497.321, -503.117, 489.654],
    ];
    let rotations = [
        ([0.0, 0.0, 1.0], 0.0),
        ([0.0, 0.0, 1.0], 0.65),
        ([1.0, 2.0, 3.0], 1.13),
        ([-2.0, 1.0, 0.5], 2.41),
    ];

    for gap in gaps {
        for shift in shifts {
            for (axis, angle) in rotations {
                for inward in [false, true] {
                    let mut m = gapped_cube(gap, inward, axis, angle, shift);
                    let v = orient_mesh_outward_verdict(&mut m);
                    let p = |i: u32| {
                        let k = i as usize * 3;
                        [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
                    };
                    let vol = signed_volume6_of(
                        m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]),
                    ) / 6.0;
                    assert!(
                        v.is_single_closed_solid(),
                        "gap={gap:.1e} shift={shift:?} angle={angle} inward={inward}: {v:?}"
                    );
                    assert_eq!(
                        v.flipped, inward,
                        "gap={gap:.1e} shift={shift:?} angle={angle} inward={inward}: flipped={}",
                        v.flipped
                    );
                    assert!(
                        (vol - 1.0).abs() < 1e-2,
                        "gap={gap:.1e} shift={shift:?} angle={angle} inward={inward}: vol={vol}"
                    );
                }
            }
        }
    }
}

/// #15035: a real 0.1 mm (100 µm) gap in a folded sheet must NEVER be closed,
/// neither near the origin nor 500 m out, keeping its authored winding.
#[test]
fn folded_sheet_with_100um_gap_stays_open_15035() {
    // A 1 m × 1 m sheet folded 180° back on itself with a 0.1 mm gap between
    // the two layers: bottom (z=0), hinge (x=0), top (z=0.1 mm), consistently
    // wound inward. Every one of the 6 open boundary edges has an exact
    // opposite-direction partner 0.1 mm away, so only the tolerance rejects it.
    let shifts = [[0.0, 0.0, 0.0], [500.0, 500.0, 500.0]];
    let rotations = [([0.0, 0.0, 1.0], 0.0), ([1.0, 2.0, 3.0], 0.91)];
    let gap = 1.0e-4; // 0.1 mm
    let pts: [[f64; 3]; 8] = [
        [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
        [0.0, 0.0, gap], [1.0, 0.0, gap], [1.0, 1.0, gap], [0.0, 1.0, gap],
    ];
    let faces: [[usize; 3]; 6] = [
        [0, 1, 2], [0, 2, 3], // bottom z=0 (normal +z, into the pocket)
        [0, 3, 7], [0, 7, 4], // hinge x=0  (normal +x, into the pocket)
        [4, 7, 6], [4, 6, 5], // top z=gap  (normal -z, into the pocket)
    ];
    for shift in shifts {
        for (axis, angle) in rotations {
            let mut m = Mesh::new();
            for f in faces {
                for vi in f {
                    let r = rotate_3d(pts[vi], axis, angle);
                    m.positions.extend_from_slice(&[
                        (r[0] + shift[0]) as f32,
                        (r[1] + shift[1]) as f32,
                        (r[2] + shift[2]) as f32,
                    ]);
                    m.normals.extend_from_slice(&[0.0, 0.0, 0.0]);
                }
                let b = m.indices.len() as u32;
                m.indices.extend_from_slice(&[b, b + 1, b + 2]);
            }
            let authored = m.indices.clone();
            let v = orient_mesh_outward_verdict(&mut m);
            assert!(!v.all_closed, "0.1 mm folded sheet closed at shift={shift:?} angle={angle}: {v:?}");
            assert!(!v.flipped, "0.1 mm folded sheet flipped at shift={shift:?} angle={angle}");
            assert_eq!(m.indices, authored);
        }
    }
}

/// #15035: Stage 2 only accepts a merged group when EVERY open edge closes
/// uniquely. A missing face or an ambiguous third edge keeps the group open.
#[test]
fn partial_or_ambiguous_gapped_shell_stays_open_15035() {
    // Missing one triangle on a 4.5 µm-gapped inward cube shifted across a cell edge.
    let mut holed = gapped_cube(4.5e-6, true, [0.0, 0.0, 1.0], 0.0, [4.0e-6, 4.0e-6, 4.0e-6]);
    holed.indices.truncate(33);
    let authored = holed.indices.clone();
    let v = orient_mesh_outward_verdict(&mut holed);
    assert!(!v.all_closed, "holed shell must stay open: {v:?}");
    assert!(!v.flipped);
    assert_eq!(holed.indices, authored);

    // Extra fin triangle creating an ambiguous 3rd open edge within 4.5 µm.
    let mut finned = gapped_cube(4.5e-6, true, [0.0, 0.0, 1.0], 0.0, [4.0e-6, 4.0e-6, 4.0e-6]);
    let base = (finned.positions.len() / 3) as u32;
    finned.positions.extend_from_slice(&[
        1.0 + 4.0e-6, 4.0e-6, 4.0e-6,
        4.0e-6, 4.0e-6, 4.0e-6,
        0.5, -1.0, 0.0,
    ]);
    finned.normals.extend_from_slice(&[0.0; 9]);
    finned.indices.extend_from_slice(&[base, base + 1, base + 2]);
    let authored = finned.indices.clone();
    let v = orient_mesh_outward_verdict(&mut finned);
    assert!(!v.all_closed, "ambiguous finned shell must stay open: {v:?}");
    assert!(!v.flipped);
    assert_eq!(finned.indices, authored);
}

/// Reorder a flat-shaded mesh's triangles and cyclically rotate each
/// triangle's 3 corners (preserving authored winding while permuting edge
/// slots and vertex encounter order).
fn permute_triangles_and_corners(src: &Mesh, order: &[usize], rot_seed: usize) -> Mesh {
    let mut out = Mesh::new();
    for (pos, &ti) in order.iter().enumerate() {
        let rot = (pos + rot_seed) % 3;
        let base_idx = [
            src.indices[3 * ti] as usize,
            src.indices[3 * ti + 1] as usize,
            src.indices[3 * ti + 2] as usize,
        ];
        let b = (out.positions.len() / 3) as u32;
        for k in 0..3 {
            let vi = base_idx[(k + rot) % 3];
            out.positions.extend_from_slice(&src.positions[3 * vi..3 * vi + 3]);
            out.normals.extend_from_slice(&src.normals[3 * vi..3 * vi + 3]);
        }
        out.indices.extend_from_slice(&[b, b + 1, b + 2]);
    }
    out
}

/// #15035: Stage 2 pairing must not depend on triangle order or cyclic vertex
/// rotation, for both a closed gapped solid and an open gapped shell.
#[test]
fn stage2_pairing_is_invariant_to_triangle_order_and_vertex_rotation_15035() {
    let closed_base = gapped_cube(4.5e-6, true, [1.0, 2.0, 3.0], 0.77, [500.0, -497.0, 489.0]);
    let mut open_base = gapped_cube(4.5e-6, true, [1.0, 2.0, 3.0], 0.77, [500.0, -497.0, 489.0]);
    open_base.indices.truncate(33); // 11 triangles, one real missing face

    let closed_orders: [[usize; 12]; 4] = [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
        [5, 0, 11, 2, 9, 4, 7, 1, 8, 3, 10, 6],
        [7, 3, 11, 6, 0, 9, 2, 10, 5, 1, 8, 4],
    ];
    for (seed, order) in closed_orders.iter().enumerate() {
        let mut m = permute_triangles_and_corners(&closed_base, order, seed);
        let v = orient_mesh_outward_verdict(&mut m);
        let p = |i: u32| {
            let k = i as usize * 3;
            [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
        };
        let vol = signed_volume6_of(
            m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]),
        ) / 6.0;
        assert!(v.is_single_closed_solid(), "closed seed={seed}: {v:?}");
        assert!(v.flipped, "closed seed={seed} must flip outward");
        assert!((vol - 1.0).abs() < 1e-2, "closed seed={seed}: vol={vol}");
    }

    let open_orders: [[usize; 11]; 4] = [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
        [4, 0, 10, 2, 8, 5, 7, 1, 9, 3, 6],
        [6, 3, 9, 1, 10, 5, 0, 8, 2, 7, 4],
    ];
    for (seed, order) in open_orders.iter().enumerate() {
        let mut m = permute_triangles_and_corners(&open_base, order, seed);
        let authored = m.indices.clone();
        let v = orient_mesh_outward_verdict(&mut m);
        assert!(!v.all_closed, "open seed={seed} must stay open: {v:?}");
        assert!(!v.flipped, "open seed={seed} must stay untouched");
        assert_eq!(m.indices, authored, "open seed={seed} indices must stay authored");
    }
}

/// #15035: beyond 1,024 m (where 1 f32 ULP >= 122 µm exceeds the 62 µm cap),
/// a body either closes completely and faces outward or stays completely
/// untouched as on main — never half-joined or partially flipped.
#[test]
fn beyond_1024m_gapped_body_never_half_joins_15035() {
    let shifts = [
        [1500.0, 1500.0, 1500.0],
        [1_500.000_05, -1_499.999_93, 1_500.000_11],
        [2500.0, -2500.0, 2500.0],
        [5000.0, -3000.0, 2000.0],
    ];
    let rotations = [
        ([0.0, 0.0, 1.0], 0.0),
        ([1.0, 2.0, 3.0], 0.83),
        ([-2.0, 1.0, 0.5], 2.17),
    ];

    for shift in shifts {
        for (axis, angle) in rotations {
            for inward in [false, true] {
                let mut m = gapped_cube(4.5e-6, inward, axis, angle, shift);
                let authored = m.indices.clone();
                let v = orient_mesh_outward_verdict(&mut m);
                if v.all_closed {
                    assert!(v.is_single_closed_solid(), "shift={shift:?} angle={angle}: {v:?}");
                    assert_eq!(v.flipped, inward, "shift={shift:?} angle={angle}: flipped");
                    let p = |i: u32| {
                        let k = i as usize * 3;
                        [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
                    };
                    let vol = signed_volume6_of(
                        m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]),
                    ) / 6.0;
                    assert!((vol - 1.0).abs() < 1e-2, "shift={shift:?} angle={angle}: vol={vol}");
                } else {
                    assert!(!v.flipped, "shift={shift:?} angle={angle}: open must not flip");
                    assert_eq!(m.indices, authored, "shift={shift:?} angle={angle}: must stay untouched as on main");
                }
            }
        }
    }

    // Explicit >1024 m case with one 1-ULP (~122 µm) split seam on an otherwise
    // closed 4.5 µm-gapped inward cube: Stage 2 must reject the entire group
    // rather than half-joining it.
    let mut split = gapped_cube(4.5e-6, true, [0.0, 0.0, 1.0], 0.0, [1500.0, 0.0, 0.0]);
    let ulp_1500 = 1500.0_f32.next_up() - 1500.0_f32;
    assert!(ulp_1500 > 1.0e-4, "expected f32 ULP > 100 µm at 1500 m, got {ulp_1500}");
    split.positions[0] += ulp_1500;
    let authored = split.indices.clone();
    let v = orient_mesh_outward_verdict(&mut split);
    assert!(!v.all_closed, "1-ULP split at 1500 m must stay open: {v:?}");
    assert!(!v.flipped, "1-ULP split at 1500 m must not half-join/flip");
    assert_eq!(split.indices, authored);
}

fn cube_with_corner_jitter(inward: bool, rev_faces: &[usize], origin: [f32; 3], seed: u64) -> Mesh {
    let corners: [[f32; 3]; 8] = [
        [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0],
    ];
    let faces: [[usize; 4]; 6] = [
        [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
        [2, 3, 7, 6], [0, 4, 7, 3], [1, 2, 6, 5],
    ];
    let mut state = seed.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut next_jitter = || -> f32 {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let u = ((state >> 33) as f64) / ((1u64 << 31) as f64);
        ((u * 2.0 - 1.0) * 1.4e-6) as f32
    };
    let mut positions = Vec::new();
    let mut indices = Vec::new();
    for (fi, f) in faces.iter().enumerate() {
        let flip_face = inward ^ rev_faces.contains(&fi);
        for tri in [[f[0], f[1], f[2]], [f[0], f[2], f[3]]] {
            let base = (positions.len() / 3) as u32;
            for &ci in &tri {
                let c = corners[ci];
                positions.extend_from_slice(&[
                    origin[0] + c[0] + next_jitter(),
                    origin[1] + c[1] + next_jitter(),
                    origin[2] + c[2] + next_jitter(),
                ]);
            }
            if flip_face {
                indices.extend_from_slice(&[base, base + 2, base + 1]);
            } else {
                indices.extend_from_slice(&[base, base + 1, base + 2]);
            }
        }
    }
    let normals = vec![0.0; positions.len()];
    Mesh { positions, normals, indices, ..Mesh::new() }
}

/// #15035: bodies whose file has some reversed faces AND 10 µm grid-split corners
/// (like Viadotto `IfcMember #228842..#249940`) must still close and orient outward,
/// while truly open mixed-winding shells stay untouched.
#[test]
fn mixed_winding_gapped_cube_closes_and_orients_outward_15035() {
    for rev in [&[0usize][..], &[0, 2, 4][..]] {
        for pos in 0..60u64 {
            let shift = [
                (pos as f32) * 1.7e-6,
                (pos as f32) * 2.3e-6 - 5.0e-5,
                (pos as f32) * 3.1e-6 + 1.0e-4,
            ];
            let mut m = cube_with_corner_jitter(true, rev, shift, pos * 17 + rev.len() as u64);
            let v = orient_mesh_outward_verdict(&mut m);
            let p = |i: u32| {
                let k = i as usize * 3;
                [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
            };
            let vol = signed_volume6_of(
                m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]),
            ) / 6.0;
            assert!(v.is_single_closed_solid(), "rev={rev:?} pos={pos}: {v:?}");
            assert!((vol - 1.0).abs() < 1e-2, "rev={rev:?} pos={pos}: vol={vol}");
        }
    }

    // Open box (drop 1 face) with mixed winding and split corners must remain untouched.
    let mut open = cube_with_corner_jitter(true, &[0, 2], [5.0e-6; 3], 99);
    open.indices.truncate(open.indices.len() - 6);
    let authored = open.indices.clone();
    let v = orient_mesh_outward_verdict(&mut open);
    assert!(!v.all_closed, "open mixed-winding box must stay open: {v:?}");
    assert!(!v.flipped, "open mixed-winding box must stay untouched");
    assert_eq!(open.indices, authored, "open mixed-winding box indices must stay authored");
}

/// #15035: Stage 2 x-sweep handles meshes with >1,024 split open edges (e.g. a
/// 528-triangle inward sphere with per-triangle corner gaps).
#[test]
fn large_gapped_inward_sphere_above_1024_open_edges_closes_15035() {
    let lat_bands = 13usize; // 2*22 caps + 11*2*22 quads = 528 triangles
    let lon_bands = 22usize;
    let pt = |i: usize, j: usize| -> [f64; 3] {
        let theta = std::f64::consts::PI * (i as f64) / (lat_bands as f64);
        let phi = 2.0 * std::f64::consts::PI * ((j % lon_bands) as f64) / (lon_bands as f64);
        [theta.sin() * phi.cos(), theta.sin() * phi.sin(), theta.cos()]
    };
    let mut state = 0x1234_5678_9abc_def0u64;
    let mut next_jitter = || -> f32 {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let u = ((state >> 33) as f64) / ((1u64 << 31) as f64);
        ((u * 2.0 - 1.0) * 1.4e-6) as f32
    };
    let mut positions = Vec::new();
    let mut indices = Vec::new();
    let mut push_tri = |a: [f64; 3], b: [f64; 3], c: [f64; 3]| {
        let base = (positions.len() / 3) as u32;
        // Wind inward: (a, c, b)
        for p in [a, c, b] {
            positions.extend_from_slice(&[
                p[0] as f32 + next_jitter(),
                p[1] as f32 + next_jitter(),
                p[2] as f32 + next_jitter(),
            ]);
        }
        indices.extend_from_slice(&[base, base + 1, base + 2]);
    };
    for i in 0..lat_bands {
        for j in 0..lon_bands {
            let (p00, p01, p10, p11) = (pt(i, j), pt(i, j + 1), pt(i + 1, j), pt(i + 1, j + 1));
            if i > 0 { push_tri(p00, p10, p01); }
            if i + 1 < lat_bands { push_tri(p01, p10, p11); }
        }
    }
    assert_eq!(indices.len() / 3, 528);
    let normals = vec![0.0; positions.len()];
    let mut m = Mesh { positions, normals, indices, ..Mesh::new() };
    let v = orient_mesh_outward_verdict(&mut m);
    let p = |i: u32| {
        let k = i as usize * 3;
        [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
    };
    let vol = signed_volume6_of(
        m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]),
    ) / 6.0;
    assert!(v.is_single_closed_solid(), "528-tri gapped sphere must close: {v:?}");
    assert!(v.flipped, "inward 528-tri sphere must flip outward");
    assert!(vol > 3.5, "expected sphere volume ~4.1, got {vol}");
}

/// #15035: two touching unit cubes (one outward, one inward) with 3 µm corner
/// gaps must never cancel volumes to flip the already-outward cube inward.
#[test]
fn touching_opposite_wound_gapped_cubes_never_turn_outward_cube_inward_15035() {
    for pos in 0..200u64 {
        let shift = [
            (pos as f32) * 1.13e-6,
            (pos as f32) * 1.71e-6,
            (pos as f32) * 2.29e-6,
        ];
        let a = cube_with_corner_jitter(false, &[], shift, pos * 31 + 1);
        let b = cube_with_corner_jitter(true, &[], [shift[0] + 1.0, shift[1], shift[2]], pos * 31 + 2);
        let a_tris = a.indices.len() / 3;
        let a_verts = (a.positions.len() / 3) as u32;
        let mut positions = a.positions;
        positions.extend_from_slice(&b.positions);
        let mut indices = a.indices;
        indices.extend(b.indices.into_iter().map(|i| i + a_verts));
        let normals = vec![0.0; positions.len()];
        let mut m = Mesh { positions, normals, indices, ..Mesh::new() };
        let _ = orient_mesh_outward_verdict(&mut m);
        let p = |i: u32| {
            let k = i as usize * 3;
            [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
        };
        let vol_a = signed_volume6_of(
            m.indices[..a_tris * 3].chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]),
        ) / 6.0;
        assert!(vol_a > 0.99, "pos={pos}: outward cube must stay outward, got vol_a={vol_a}");
    }
}

/// Build an inward-wound closed slab whose two large faces sit at `x = 0` and
/// `x = 0.2` (subdivided into `n × n` quads per large face, `4n^2 + 8n` tris)
/// with per-corner random jitter up to `1 µm` so duplicate edges sit across
/// Stage-1 cell boundaries while sharing identical `x`.
fn x_facing_gapped_slab(n: usize, seed: u64) -> Mesh {
    let mut state = seed.wrapping_add(0x517c_c1b7_2722_0a95);
    let mut jitter = || -> f32 {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let u = ((state >> 33) as f64) / ((1u64 << 31) as f64);
        ((u * 2.0 - 1.0) * 0.5e-6) as f32
    };
    let mut positions = Vec::new();
    let mut indices = Vec::new();
    let mut push_quad = |a: [f32; 3], b: [f32; 3], c: [f32; 3], d: [f32; 3]| {
        // Inward winding: reverse (a, b, c) -> (a, c, b) and (a, c, d) -> (a, d, c).
        for tri in [[a, c, b], [a, d, c]] {
            let base = (positions.len() / 3) as u32;
            for p in tri {
                positions.extend_from_slice(&[p[0] + jitter(), p[1] + jitter(), p[2] + jitter()]);
            }
            indices.extend_from_slice(&[base, base + 1, base + 2]);
        }
    };
    let thickness = 0.2_f32;
    let step = 10.0_f32 / (n as f32);
    // Offset by 5 µm so corners straddle Stage-1 10 µm cell boundaries.
    let ox = 5.0e-6_f32;
    for i in 0..n {
        let y0 = ox + (i as f32) * step;
        let y1 = ox + ((i + 1) as f32) * step;
        for j in 0..n {
            let z0 = ox + (j as f32) * step;
            let z1 = ox + ((j + 1) as f32) * step;
            // +x face (outward normal +x: (y0,z0),(y1,z0),(y1,z1),(y0,z1))
            push_quad([ox + thickness, y0, z0], [ox + thickness, y1, z0], [ox + thickness, y1, z1], [ox + thickness, y0, z1]);
            // -x face (outward normal -x: (y0,z0),(y0,z1),(y1,z1),(y1,z0))
            push_quad([ox, y0, z0], [ox, y0, z1], [ox, y1, z1], [ox, y1, z0]);
        }
        // Bottom z = ox and top z = ox + 10 strips
        let z_hi = ox + (n as f32) * step;
        push_quad([ox, y0, ox], [ox, y1, ox], [ox + thickness, y1, ox], [ox + thickness, y0, ox]);
        push_quad([ox, y0, z_hi], [ox + thickness, y0, z_hi], [ox + thickness, y1, z_hi], [ox, y1, z_hi]);
        // Left y = ox and right y = ox + 10 strips
        let z0 = y0;
        let z1 = y1;
        let y_hi = ox + (n as f32) * step;
        push_quad([ox, ox, z0], [ox + thickness, ox, z0], [ox + thickness, ox, z1], [ox, ox, z1]);
        push_quad([ox, y_hi, z0], [ox, y_hi, z1], [ox + thickness, y_hi, z1], [ox + thickness, y_hi, z0]);
    }
    let normals = vec![0.0; positions.len()];
    Mesh { positions, normals, indices, ..Mesh::new() }
}

/// #15035: Stage-2 edge pairing, group emission, and non-manifold checks must
/// scale linearly in edge comparisons (not quadratically) on both coplanar-x
/// slabs and many stacked cubes.
#[test]
fn stage2_work_scales_linearly_on_x_facing_slab_and_stacked_cubes_15035() {
    let run_slab = |n: usize, drop_one: bool| -> (OrientVerdict, u64, f64) {
        let mut m = x_facing_gapped_slab(n, 7);
        if drop_one {
            m.indices.truncate(m.indices.len() - 3);
        }
        let before = STAGE2_EDGE_CMPS.with(Cell::get);
        let v = orient_mesh_outward_verdict(&mut m);
        let cmps = STAGE2_EDGE_CMPS.with(Cell::get) - before;
        let p = |i: u32| {
            let k = i as usize * 3;
            [m.positions[k] as f64, m.positions[k + 1] as f64, m.positions[k + 2] as f64]
        };
        let vol = signed_volume6_of(
            m.indices.chunks_exact(3).map(|t| [p(t[0]), p(t[1]), p(t[2])]),
        ) / 6.0;
        (v, cmps, vol)
    };

    // 15x15 -> 1,020 tris; 30x30 -> 3,840 tris (~3.76x tris).
    // Quadratic x-only sweep would grow ~14x (>1.5M cmps); 3D cell grid stays linear (<6x).
    let (v_small, cmps_small, vol_small) = run_slab(15, false);
    assert!(v_small.is_single_closed_solid(), "1,020-tri x-slab must close: {v_small:?}");
    assert!((vol_small - 20.0).abs() < 0.1, "1,020-tri x-slab vol={vol_small}");
    let (v_big, cmps_big, vol_big) = run_slab(30, false);
    assert!(v_big.is_single_closed_solid(), "3,840-tri x-slab must close: {v_big:?}");
    assert!((vol_big - 20.0).abs() < 0.1, "3,840-tri x-slab vol={vol_big}");
    assert!(cmps_big <= 3_840 * 3 * 12, "x-slab edge comparisons must stay O(n): {cmps_big}");
    assert!(
        cmps_big <= cmps_small.max(1) * 6,
        "x-slab comparisons grew super-linearly: 1020-tri={cmps_small}, 3840-tri={cmps_big}",
    );

    // Same slab with one missing triangle must stay untouched and still do linear work.
    let (v_hole, cmps_hole, _) = run_slab(30, true);
    assert!(!v_hole.all_closed && !v_hole.flipped, "holed x-slab must stay untouched: {v_hole:?}");
    assert!(cmps_hole <= 3_840 * 3 * 12, "holed x-slab edge comparisons must stay O(n): {cmps_hole}");

    // Many small inward cubes stacked along z (identical x range): 100 vs 400 cubes (4x).
    let run_cubes = |count: usize| -> (OrientVerdict, u64) {
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        for ci in 0..count {
            let origin = [5.0e-6_f32, 5.0e-6_f32, 5.0e-6_f32 + (ci as f32) * 2.0];
            let c = cube_with_corner_jitter(true, &[], origin, (ci as u64) * 19 + 3);
            let vbase = (positions.len() / 3) as u32;
            positions.extend_from_slice(&c.positions);
            indices.extend(c.indices.into_iter().map(|i| i + vbase));
        }
        let normals = vec![0.0; positions.len()];
        let mut m = Mesh { positions, normals, indices, ..Mesh::new() };
        let before = STAGE2_EDGE_CMPS.with(Cell::get);
        let v = orient_mesh_outward_verdict(&mut m);
        let cmps = STAGE2_EDGE_CMPS.with(Cell::get) - before;
        (v, cmps)
    };

    let (vc_100, cmps_100) = run_cubes(100);
    assert!(vc_100.all_closed && vc_100.components == 100 && vc_100.flipped, "100 cubes: {vc_100:?}");
    let (vc_400, cmps_400) = run_cubes(400);
    assert!(vc_400.all_closed && vc_400.components == 400 && vc_400.flipped, "400 cubes: {vc_400:?}");
    assert!(cmps_400 <= 400 * 36 * 12, "400 stacked cubes comparisons must stay O(n): {cmps_400}");
    assert!(
        cmps_400 <= cmps_100.max(1) * 6,
        "stacked cubes comparisons grew super-linearly: 100={cmps_100}, 400={cmps_400}",
    );
}
