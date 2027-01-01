// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for [`super`] — the outward-orienting pass and the topology verdict it
//! now reports. Split out of `mesh_orient.rs` so that file stays under the
//! module-size rule.

use super::*;
use std::cell::Cell;

#[path = "mesh_orient_hull_tests.rs"]
mod hull;

thread_local! {
    /// Test-only probe: coordinates the range check quantised with the
    /// inline rounding (bumped from the key closure under `cfg(test)` only).
    static INLINE_ROUNDS: Cell<u64> = const { Cell::new(0) };
}

pub(super) fn note_inline_round() {
    INLINE_ROUNDS.with(|rounds| rounds.set(rounds.get() + 1));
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

/// The work, not the verdict: the orienter's range check quantises every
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

/// A NaN corner is outside the supported coordinate range. Here all copies
/// of one cube corner share the same NaN bits and still weld to one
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

// #15035. Displace one complete face of a triangle soup before placement,
// then round once into Mesh storage as a placed polygonal face set would.
fn placed_cube_15035(gap_um: f64, angle: f64, shift: [f64; 3]) -> Mesh {
    let mut mesh = cube(&[]);
    let (sin, cos) = angle.sin_cos();
    for (i, point) in mesh.positions.chunks_exact_mut(3).enumerate() {
        let x = f64::from(point[0]);
        let y = f64::from(point[1]);
        let z = f64::from(point[2]) - if i < 6 { gap_um / 1_000_000.0 } else { 0.0 };
        point[0] = (shift[0] + x * cos - z * sin) as f32;
        point[1] = (shift[1] + y) as f32;
        point[2] = (shift[2] + x * sin + z * cos) as f32;
    }
    mesh
}

#[test]
fn split_corners_face_outward_across_placements_15035() {
    for step in -20..=20 {
        let phase = f64::from(step) / 2_000_000.0;
        for shift in [
            [phase, -phase, phase],
            [0.0319 + phase, 0.0, 0.0319 - phase],
            [497.321 + phase, -503.117, 489.654 - phase],
        ] {
            for angle in [0.0, 0.65, 2.41] {
                for gap in [2.0, 4.0, 5.0] {
                    let mut mesh = placed_cube_15035(gap, angle, shift);
                    let outward = mesh.indices.clone();
                    for triangle in mesh.indices.chunks_exact_mut(3) {
                        triangle.swap(1, 2);
                    }
                    let v = orient_mesh_outward_verdict(&mut mesh);
                    assert!(v.is_single_closed_solid() && v.flipped, "{shift:?} {angle} {gap} {v:?}");
                    assert_eq!(mesh.indices, outward);
                    assert!(!orient_mesh_outward(&mut mesh));
                    assert_eq!(mesh.indices, outward);
                }
            }
        }
    }
}

#[test]
fn an_open_seam_or_missing_face_keeps_authored_winding_15035() {
    for step in -10..=10 {
        let phase = f64::from(step) / 1_000_000.0;
        for mut mesh in [
            placed_cube_15035(6.0, 0.0, [0.0, 0.0, phase]),
            placed_cube_15035(100.0, 0.65, [500.0, 500.0, 500.0 + phase]),
            {
                let mut partial = placed_cube_15035(2.0, 0.65, [phase, 0.0, phase]);
                partial.indices.truncate(30);
                partial
            },
        ] {
            for triangle in mesh.indices.chunks_exact_mut(3) {
                triangle.swap(1, 2);
            }
            let authored = mesh.indices.clone();
            let v = orient_mesh_outward_verdict(&mut mesh);
            assert!(!v.all_closed && !v.flipped, "{phase} {v:?}");
            assert_eq!(mesh.indices, authored);
        }
    }
}

#[test]
fn a_short_edge_on_a_sheet_does_not_veto_an_unrelated_shell_15035() {
    for (shift, width_um) in [(0.0_f32, 3.0_f32), (0.0, 30.0), (500.0, 30.0)] {
        let mut body = placed_cube_15035(2.0, 0.0, [f64::from(shift), 0.0, 0.0]);
        let outward = body.indices.clone();
        for tri in body.indices.chunks_exact_mut(3) {
            tri.swap(1, 2);
        }
        let x = shift + 3.0;
        let sheet = soup(
            &[[x, 0.0, 0.0], [x + width_um / 1_000_000.0, 0.0, 0.0], [x, 1.0, 0.0]],
            &[[0, 1, 2]],
        );
        let mut mesh = merged(&[body, sheet]);
        let authored_sheet = mesh.indices[outward.len()..].to_vec();
        let v = orient_mesh_outward_verdict(&mut mesh);
        assert!(v.flipped && !v.all_closed, "{shift} {width_um} {v:?}");
        assert_eq!(v.components, 2);
        assert_eq!(&mesh.indices[..outward.len()], outward.as_slice());
        assert_eq!(&mesh.indices[outward.len()..], authored_sheet.as_slice());
    }
}

#[test]
fn rounding_intervals_use_the_step_toward_the_other_corner_15035() {
    for z in [300.0_f32, 500.0, 512.0] {
        // One step can be separate roundings of the same corner. A 60 µm
        // slit spans two steps below all three heights, even at 512 m.
        for (gap_um, closed) in [(32.0, true), (60.0, false)] {
            let mut mesh = placed_cube_15035(gap_um, 0.0, [0.0, 0.0, f64::from(z)]);
            let lower = z.next_down();
            assert_eq!(mesh.positions[2], if closed { lower } else { lower.next_down() });
            for tri in mesh.indices.chunks_exact_mut(3) {
                tri.swap(1, 2);
            }
            let authored = mesh.indices.clone();
            let v = orient_mesh_outward_verdict(&mut mesh);
            assert_eq!(v.is_single_closed_solid(), closed, "{z} {gap_um} {v:?}");
            assert_eq!(v.flipped, closed);
            if !closed {
                assert_eq!(mesh.indices, authored);
            }
        }
    }
}

// #15035: welding the rims of two sheets can pair every edge without
// enclosing a solid.
fn facing_sheets_15035(quads: bool, opposite: bool, levels: [f32; 2]) -> Mesh {
    let sheet = |z, upper| {
        let mut faces = if quads && upper {
            vec![[0, 1, 3], [1, 2, 3]]
        } else if quads {
            vec![[0, 1, 2], [0, 2, 3]]
        } else {
            vec![[0, 1, 3]]
        };
        if upper && opposite {
            for face in &mut faces {
                face.swap(1, 2);
            }
        }
        soup(
            &[[0.0, 0.0, z], [1.0, 0.0, z], [1.0, 1.0, z], [0.0, 1.0, z]],
            &faces,
        )
    };
    merged(&[sheet(levels[0], false), sheet(levels[1], true)])
}

fn assert_open_pair_15035(mut mesh: Mesh) {
    let authored = mesh.indices.clone();
    let v = orient_mesh_outward_verdict(&mut mesh);
    assert!(
        !v.flipped && !v.all_closed && !v.is_single_closed_solid(),
        "{v:?}"
    );
    assert!(v.all_orientable);
    assert_eq!(v.components, 2);
    assert_eq!(mesh.indices, authored);
}

#[test]
fn parallel_open_triangles_keep_both_windings_15035() {
    for opposite in [false, true] {
        assert_open_pair_15035(facing_sheets_15035(false, opposite, [4e-6, 6e-6]));
    }
}

#[test]
fn opposite_diagonal_quads_do_not_enclose_a_solid_15035() {
    for opposite in [false, true] {
        for levels in [[4e-6, 6e-6], [0.0, 2e-6]] {
            let mut pair = facing_sheets_15035(true, opposite, levels);
            assert_open_pair_15035(pair.clone());
            // Tilt the common plane so no axis of the bounding box is flat.
            for p in pair.positions.chunks_exact_mut(3) {
                p[2] = p[0] + p[1] + (p[2] - levels[0]);
            }
            assert_open_pair_15035(pair);
        }
    }
}

#[test]
fn coplanar_indexed_quads_stay_separate_15035() {
    let mut mesh = Mesh::new();
    for x in [0.0_f32, 2e-6] {
        let base = (mesh.positions.len() / 3) as u32;
        mesh.positions.extend_from_slice(&[
            x, 0.0, 0.0,
            x + 1.0, 0.0, 0.0,
            x + 1.0, 1.0, 0.0,
            x, 1.0, 0.0,
        ]);
        mesh.indices.extend_from_slice(&[
            base, base + 1, base + 2,
            base, base + 2, base + 3,
        ]);
    }
    assert_open_pair_15035(mesh);
}

fn square_fan_15035(pts: [[f32; 3]; 5]) -> Mesh {
    soup(&pts, &[[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]])
}

fn assert_touching_sheets_15035(first: &Mesh, second: &Mesh) {
    for reversed in [false, true] {
        let mut other = second.clone();
        if reversed {
            for face in other.indices.chunks_exact_mut(3) {
                face.swap(1, 2);
            }
        }
        for mut mesh in [
            merged(&[first.clone(), other.clone()]),
            merged(&[other.clone(), first.clone()]),
        ] {
            let authored = mesh.indices.clone();
            let verdict = orient_mesh_outward_verdict(&mut mesh);
            assert!(
                !verdict.all_closed && !verdict.flipped && verdict.all_orientable,
                "{verdict:?}"
            );
            assert_eq!(verdict.components, 1);
            assert_eq!(mesh.indices, authored);
        }
    }
}

#[test]
fn touching_quad_and_fan_keep_their_shared_rim_open_15035() {
    for z in [0.0_f32, 256.0] {
        let a = [0.0, 0.0, z];
        let b = [1.0, 0.0, z];
        let c = [1.0, 1.0, z];
        let d = [0.0, 1.0, z];
        let (split, centre) = if z == 0.0 {
            ([0.0, 1.0, 2e-6], 2e-6)
        } else {
            ([2e-6, 1.0, z], z.next_up())
        };
        let fan = square_fan_15035([a, b, c, split, [0.5, 0.5, centre]]);
        let quad = soup(&[a, b, c, d], &[[0, 1, 2], [0, 2, 3]]);
        assert_touching_sheets_15035(&quad, &fan);

        let divided = soup(
            &[a, b, c, d, [0.75, 0.25, z]],
            &[[0, 1, 4], [1, 2, 4], [2, 0, 4], [0, 2, 3]],
        );
        assert_touching_sheets_15035(&divided, &fan);
    }
}

#[test]
fn both_split_representatives_must_enclose_volume_15035() {
    let e = 2.0_f32.powi(-18);
    let a = [0.0, 0.0, 0.0];
    let b = [1.0, 0.0, 0.0];
    let c = [0.0, 1.0, 0.0];
    let p = [0.0, 0.0, e];
    let d = [0.25, 0.25, e / 2.0];
    let triangle = soup(&[a, b, c], &[[0, 1, 2]]);
    let fan = soup(&[p, b, c, d], &[[0, 1, 3], [1, 2, 3], [2, 0, 3]]);
    assert_touching_sheets_15035(&triangle, &fan);
}

#[test]
fn rounding_a_planar_fan_across_a_binade_keeps_it_open_15035() {
    let u = 2.0_f32.powi(-20);
    let z = 16.0 - 3.0 * u;
    let a = [0.0, 0.0, z];
    let b = [1.0, 0.0, z];
    let c = [0.0, 1.0, z];
    let p = [0.0, 0.0, z + 4.0 * u];
    let d = [0.25, 0.25, z + 2.0 * u];
    let triangle = soup(&[a, b, c], &[[0, 1, 2]]);
    let fan = soup(&[p, b, c, d], &[[0, 1, 3], [1, 2, 3], [2, 0, 3]]);
    assert_touching_sheets_15035(&triangle, &fan);
}

#[test]
fn a_loose_corner_on_a_fan_triangle_keeps_the_sheet_open_15035() {
    let u = 2.0_f32.powi(-20);
    let z = 16.0 - 3.0 * u;
    let a = [0.0, 0.0, z];
    let b = [0.25, 0.25, z + 2.0 * u];
    let c = [1.0, 0.0, z];
    let d = [0.0, 1.0, z];
    let p = [0.0, 0.0, z + 4.0 * u];
    let triangle = soup(&[p, c, d], &[[0, 1, 2]]);
    let fan = soup(&[a, b, c, p, d], &[[0, 1, 2], [3, 4, 1], [1, 4, 2]]);
    assert_touching_sheets_15035(&triangle, &fan);
}

#[test]
fn a_split_interior_fan_centre_keeps_the_sheet_open_15035() {
    for z in [0.0_f64, 16.0, 256.0, 512.0] {
        let point = |x: f64, y: f64| [x as f32, y as f32, (z + 0.3 * x + 0.2 * y) as f32];
        let b = point(0.0, 0.0);
        let c = point(1.0, 0.0);
        let d = point(0.0, 1.0);
        let p = point(0.3, 0.4);
        let a = point(0.3 + 1e-6, 0.4);
        let loose = soup(&[a, b, c], &[[0, 1, 2]]);
        let rest = soup(&[p, b, c, d], &[[0, 2, 3], [0, 3, 1], [1, 3, 2]]);
        assert_touching_sheets_15035(&loose, &rest);
    }
}

#[test]
fn two_step_thick_box_with_two_split_corners_faces_outward_15035() {
    let mut body = cube(&[]);
    for p in body.positions.chunks_exact_mut(3) {
        p[2] = 512.0 + p[2] * 2.0_f32.powi(-13);
    }
    for i in [2, 4] {
        body.positions[3 * i] += 2.0_f32.powi(-19);
    }
    let outward = body.indices.clone();
    for tri in body.indices.chunks_exact_mut(3) {
        tri.swap(1, 2);
    }
    let v = orient_mesh_outward_verdict(&mut body);
    assert!(v.is_single_closed_solid() && v.flipped, "{v:?}");
    assert_eq!(body.indices, outward);
}

#[test]
fn closed_solid_alongside_facing_sheets_still_orients_outward_15035() {
    let mut body = cube(&[]);
    for p in body.positions.chunks_exact_mut(3) {
        p[0] += 5.0;
    }
    let outward = body.indices.clone();
    for tri in body.indices.chunks_exact_mut(3) {
        tri.swap(1, 2);
    }
    let sheets = facing_sheets_15035(true, false, [0.0, 2e-6]);
    let mut mesh = merged(&[body, sheets]);
    let authored_sheets = mesh.indices[outward.len()..].to_vec();
    let v = orient_mesh_outward_verdict(&mut mesh);
    assert!(v.flipped && !v.all_closed && v.all_orientable, "{v:?}");
    assert_eq!(v.components, 3);
    assert_eq!(&mesh.indices[..outward.len()], outward.as_slice());
    assert_eq!(&mesh.indices[outward.len()..], authored_sheets.as_slice());
}

#[test]
fn a_split_corner_straddling_its_opposite_face_keeps_the_shell_open_15035() {
    let b = [0.0, 0.0, 0.0];
    let c = [1.0, 0.0, 0.0];
    let d = [0.0, 1.0, 0.0];
    let above = [0.25, 0.25, 2e-6];
    let below = [0.25, 0.25, -2e-6];
    for reversed in [false, true] {
        let mut mesh = soup(
            &[b, c, d, above, below],
            &[[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 4]],
        );
        if reversed {
            for face in mesh.indices.chunks_exact_mut(3) {
                face.swap(1, 2);
            }
        }
        let authored = mesh.indices.clone();
        let verdict = orient_mesh_outward_verdict(&mut mesh);
        assert!(
            !verdict.all_closed && !verdict.flipped && verdict.all_orientable,
            "reversed={reversed}: {verdict:?}"
        );
        assert_eq!(verdict.components, 1);
        assert_eq!(mesh.indices, authored);
    }
}

#[test]
fn boundary_discovery_order_does_not_choose_the_weld_representative_15657() {
    // The cube gives A the first source ID, but its edges are all paired.
    // The three sheets expose A, B, C as boundary vertices in different orders.
    // A-B and B-C each fit the 5 µm radius. A-C does not, so letting B go
    // first would join all three corners through a non-transitive match.
    let body = cube(&[]);
    let start = body.indices.len();
    let points = [
        [0.0, 0.0, 0.0], [-2.0, 2.0, 0.0], [-2.0, 2.0, 1.0],
        [-4e-6, 0.0, 0.0], [-2.0, 3.0, 0.0], [-2.0, 3.0, 1.0],
        [-8e-6, 0.0, 0.0], [-2.0, 4.0, 0.0], [-2.0, 4.0, 1.0],
    ];
    for order in [[0, 1, 2], [1, 2, 0], [2, 0, 1]] {
        let faces = order.map(|i| [3 * i, 3 * i + 1, 3 * i + 2]);
        let mut mesh = merged(&[body.clone(), soup(&points, &faces)]);
        let authored = mesh.indices.clone();
        let verdict = orient_mesh_outward_verdict(&mut mesh);
        assert_eq!(verdict.components, 4);
        assert!(!verdict.all_closed);
        assert_eq!(mesh.indices, authored);
        // In soup, each corner slot holds its final representative ID.
        ORIENT_SCRATCH.with(|slot| {
            let scratch = slot.borrow();
            let corner = &scratch.as_ref().unwrap().corner;
            assert_eq!(corner[0], 0);
            for (face, sheet) in order.into_iter().enumerate() {
                assert_eq!(corner[start + 3 * face] == corner[0], sheet != 2, "{order:?}");
            }
        });
    }
}

#[test]
fn boundary_marks_do_not_survive_the_previous_mesh_15657() {
    for edge_tris in [EdgeAdjacency::default(), EdgeAdjacency::wide_for_test()] {
        ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = Some(OrientScratch {
            edge_tris, ..OrientScratch::default()
        }));
        // 30 µm survives the sweep but fails the distance test. At 2 µm
        // the collapse veto marks ID 0. Neither search reaches a joined pass.
        for width in [30e-6, 2e-6] {
            let mut sheets = soup(
                &[
                    [0.0, 0.0, 0.0], [width, 0.0, 0.0], [0.0, 1.0, 0.0],
                    [4.0, 0.0, 0.0], [5.0, 0.0, 0.0], [4.0, 1.0, 0.0],
                ],
                &[[0, 1, 2], [3, 4, 5]],
            );
            let authored = sheets.indices.clone();
            let open = orient_mesh_outward_verdict(&mut sheets);
            assert!(!open.all_closed && !open.flipped);
            assert_eq!(sheets.indices, authored);

            // Same worker, different vertex count. The split face must weld
            // all four corners, including ID 0, and recover the exact winding.
            let mut body = placed_cube_15035(2.0, 0.0, [0.0; 3]);
            let outward = body.indices.clone();
            body.indices.swap(4, 5);
            let closed = orient_mesh_outward_verdict(&mut body);
            assert!(closed.is_single_closed_solid() && closed.flipped, "{width} {closed:?}");
            assert_eq!(body.indices, outward);
        }
    }
    ORIENT_SCRATCH.with(|slot| *slot.borrow_mut() = None);
}
